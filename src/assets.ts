import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';
import { HttpClient } from './client';
import { PortabyteError, UploadProcessingError } from './errors';
import type {
  Asset,
  AssetDeliveryURL,
  BrowserUploadSession,
  ConfirmOptions,
  CreateSession,
  CreateSessionRequest,
  ListAssetsResult,
  MultipartPart,
  MultipartUploadOptions,
  MultipartUploadState,
  ResumeFileOptions,
  ResumeUploadRequest,
  UploadRequest,
  UploadFileOptions,
} from './types';

interface ByteSource {
  size: number;
  read(start: number, end: number): Promise<Blob | Uint8Array>;
}

export interface ListOptions {
  cursor?: string;
  limit?: number;
}

const DEFAULT_CONFIRM_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_CONFIRM_DELAY_MS = 15_000;
const MAX_CONFIRM_DELAY_MS = 60_000;

export class FilesAPI {
  constructor(private readonly http: HttpClient) {}

  /** Creates a signed upload session. Prefer {@link upload}, which runs every step. */
  async create(input: CreateSessionRequest): Promise<CreateSession> {
    const body = {
      name: input.name,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      ...(input.path !== undefined && { path: input.path }),
      ...(input.visibility !== undefined && { visibility: input.visibility }),
      ...(input.corsOrigin !== undefined && { corsOrigin: input.corsOrigin }),
    };
    const session = await this.http.request<CreateSession>({
      method: 'POST',
      path: this.path('assets'),
      body,
    });
    if (
      !session ||
      !session.id ||
      !session.uploadUrl ||
      !session.uploadExpiresAt ||
      session.name !== input.name ||
      session.contentType !== input.contentType ||
      session.sizeBytes !== input.sizeBytes ||
      (session.uploadMode !== 'single' && session.uploadMode !== 'multipart') ||
      (session.uploadMode === 'multipart' &&
        (!Number.isSafeInteger(session.partSize) ||
          session.partSize! < 5 * 1024 * 1024 ||
          session.partSize! > session.sizeBytes)) ||
      (session.maxConcurrency !== undefined &&
        (!Number.isSafeInteger(session.maxConcurrency) ||
          session.maxConcurrency < 1))
    ) {
      throw new PortabyteError(
        'Portabyte returned an invalid upload session.',
        0,
        'invalid_response',
      );
    }
    return session;
  }

  /**
   * Prepares a direct browser upload. Call this only from your trusted server,
   * then return the result to the browser. The browser uploads bytes directly
   * to uploadUrl; call {@link confirm} from your server once it reports success.
   */
  async prepareBrowserUpload(
    input: CreateSessionRequest,
  ): Promise<BrowserUploadSession> {
    const session = await this.create(input);
    return {
      assetId: session.id,
      uploadUrl: session.uploadUrl,
      uploadExpiresAt: session.uploadExpiresAt,
      uploadMode: session.uploadMode,
      ...(session.partSize !== undefined && { partSize: session.partSize }),
      ...(session.maxConcurrency !== undefined && {
        maxConcurrency: session.maxConcurrency,
      }),
    };
  }

  /**
   * Confirms a completed direct upload and returns its live asset record.
   * Call this from your trusted server, never from a browser. Very large
   * uploads are processed in the background, so this waits until they are live
   * and throws {@link UploadProcessingError} if that outlasts the timeout.
   */
  async confirm(assetID: string, options: ConfirmOptions = {}): Promise<Asset> {
    const { signal, timeoutMs = DEFAULT_CONFIRM_TIMEOUT_MS } = options;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
      throw new PortabyteError(
        'Confirm timeoutMs must be a non-negative number.',
        0,
        'invalid_argument',
      );
    }
    const deadline = performance.now() + timeoutMs;
    let processing = false;
    for (;;) {
      signal?.throwIfAborted();
      let delay = DEFAULT_CONFIRM_DELAY_MS;
      try {
        const response = await this.http.requestWithMeta<Asset>({
          method: 'POST',
          path: this.path(`assets/${encodeURIComponent(assetID)}/uploaded`),
          signal,
        });
        if (response.status !== 202) return response.body;
        processing = true;
        delay = confirmDelayMs(response.retryAfter);
      } catch (error) {
        signal?.throwIfAborted();
        if (!processing || !isTransient(error)) throw error;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new UploadProcessingError(assetID);
      await wait(Math.min(delay, remaining), signal);
    }
  }

  /** Uploads a File, Blob, or bytes end to end. */
  async upload(request: UploadRequest): Promise<Asset> {
    const described = describeUpload(request);
    const { file, multipart } = request;
    const createOptions = {
      ...(request.path !== undefined && { path: request.path }),
      ...(request.visibility !== undefined && {
        visibility: request.visibility,
      }),
      ...(request.corsOrigin !== undefined && {
        corsOrigin: request.corsOrigin,
      }),
    };
    const session = await this.create({ ...described, ...createOptions });
    await this.transfer(
      session,
      byteSource(file),
      described.contentType,
      multipart,
    );
    return this.confirmNewUpload(session.id, request.confirm);
  }

  /** Uploads a local path; multipart files are read one part at a time. */
  async uploadFile(
    filePath: string,
    options: UploadFileOptions,
  ): Promise<Asset> {
    if (!options.contentType) {
      throw new PortabyteError(
        'A content type is required.',
        0,
        'invalid_argument',
      );
    }
    const handle = await open(filePath, 'r');
    try {
      const sizeBytes = (await handle.stat()).size;
      const session = await this.create({
        name: options.name ?? basename(filePath),
        contentType: options.contentType,
        sizeBytes,
        ...(options.path !== undefined && { path: options.path }),
        ...(options.visibility !== undefined && {
          visibility: options.visibility,
        }),
        ...(options.corsOrigin !== undefined && {
          corsOrigin: options.corsOrigin,
        }),
      });
      await this.transfer(
        session,
        fileSource(handle, sizeBytes),
        options.contentType,
        options.multipart,
      );
      return await this.confirmNewUpload(session.id, options.confirm);
    } finally {
      await handle.close();
    }
  }

  /**
   * Continues a previously-created session. Persist the create session and
   * MultipartUploadState after each part to resume after an interruption.
   */
  async resume(
    session: CreateSession,
    request: ResumeUploadRequest,
  ): Promise<Asset> {
    const contentType =
      request.contentType ??
      (request.file instanceof Blob ? request.file.type : '');
    if (
      fileSize(request.file) !== session.sizeBytes ||
      contentType !== session.contentType
    ) {
      throw new PortabyteError(
        'The selected file does not match this upload session.',
        0,
        'invalid_argument',
      );
    }
    await this.transfer(
      session,
      byteSource(request.file),
      contentType,
      request,
    );
    return this.confirm(session.id, request.confirm);
  }

  /** Continue a saved upload session using the same local path. */
  async resumeFile(
    session: CreateSession,
    filePath: string,
    options: ResumeFileOptions = {},
  ): Promise<Asset> {
    const handle = await open(filePath, 'r');
    try {
      const sizeBytes = (await handle.stat()).size;
      if (sizeBytes !== session.sizeBytes) {
        throw new PortabyteError(
          'The selected file does not match this upload session.',
          0,
          'invalid_argument',
        );
      }
      await this.transfer(
        session,
        fileSource(handle, sizeBytes),
        session.contentType,
        options,
      );
      return await this.confirm(session.id, options.confirm);
    } finally {
      await handle.close();
    }
  }

  async list(options: ListOptions = {}): Promise<ListAssetsResult> {
    const params = new URLSearchParams();
    if (options.cursor) params.set('cursor', options.cursor);
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    const query = params.size > 0 ? `?${params}` : '';
    return this.http.request<ListAssetsResult>({
      method: 'GET',
      path: this.path(`assets${query}`),
    });
  }

  async get(assetID: string): Promise<Asset> {
    return this.http.request<Asset>({
      method: 'GET',
      path: this.path(`assets/${encodeURIComponent(assetID)}`),
    });
  }

  async remove(assetID: string): Promise<void> {
    await this.http.request<void>({
      method: 'DELETE',
      path: this.path(`assets/${encodeURIComponent(assetID)}`),
    });
  }

  /**
   * Cancels a multipart transfer and removes its pending asset. The gateway
   * abort is best-effort: removing the pending asset guarantees the object
   * can never be confirmed or delivered, even if its signed URL has expired.
   */
  async cancel(
    session: CreateSession,
    state?: MultipartUploadState,
  ): Promise<void> {
    if (session.uploadMode === 'multipart' && state?.uploadId) {
      await this.http
        .uploadJSON(
          `${session.uploadUrl}/multipart/${encodeURIComponent(state.uploadId)}`,
          'DELETE',
          undefined,
          false,
        )
        .catch(() => undefined);
    }
    await this.remove(session.id);
  }

  /**
   * Returns the URL the asset is served from: stable and cacheable for
   * public assets, short-lived signed otherwise.
   */
  async url(assetID: string): Promise<AssetDeliveryURL> {
    return this.http.request<AssetDeliveryURL>({
      method: 'GET',
      path: this.path(`assets/${encodeURIComponent(assetID)}/url`),
    });
  }

  private path(suffix: string): string {
    return `/v1/${suffix}`;
  }

  private async confirmNewUpload(
    assetID: string,
    options?: ConfirmOptions,
  ): Promise<Asset> {
    try {
      return await this.confirm(assetID, options);
    } catch (error) {
      if (
        error instanceof PortabyteError &&
        error.status >= 400 &&
        !isTransient(error)
      ) {
        await this.remove(assetID).catch(() => undefined);
      }
      throw error;
    }
  }

  private async transfer(
    session: CreateSession,
    source: ByteSource,
    contentType: string,
    options?: MultipartUploadOptions,
  ): Promise<void> {
    if (session.uploadMode === 'single') {
      await this.http.putBytes(
        session.uploadUrl,
        contentType,
        await source.read(0, source.size),
      );
      return;
    }
    await this.uploadMultipart(session, source, contentType, options);
  }

  private async uploadMultipart(
    session: CreateSession,
    source: ByteSource,
    contentType: string,
    options: MultipartUploadOptions = {},
  ): Promise<void> {
    if (!session.partSize || session.partSize < 5 * 1024 * 1024) {
      throw new PortabyteError(
        'Multipart upload session is missing a valid part size.',
        0,
        'invalid_upload',
      );
    }
    const requestedConcurrency =
      options.concurrency ?? session.maxConcurrency ?? 3;
    if (
      !Number.isSafeInteger(requestedConcurrency) ||
      requestedConcurrency < 1
    ) {
      throw new PortabyteError(
        options.concurrency === undefined
          ? 'Multipart upload session has invalid concurrency.'
          : 'Multipart concurrency must be a positive integer.',
        0,
        options.concurrency === undefined
          ? 'invalid_response'
          : 'invalid_argument',
      );
    }
    const state: MultipartUploadState = {
      uploadId: options.state?.uploadId,
      parts: [...(options.state?.parts ?? [])],
    };
    let pendingStateChange: Promise<void> = Promise.resolve();
    const notifyStateChange = (): Promise<void> => {
      if (!options.onStateChange) return Promise.resolve();
      const snapshot = { ...state, parts: [...state.parts] };
      pendingStateChange = pendingStateChange.then(async () => {
        await options.onStateChange?.(snapshot);
      });
      return pendingStateChange;
    };
    if (!state.uploadId) {
      const started = await this.http.uploadJSON<{ uploadId: string }>(
        `${session.uploadUrl}/multipart`,
        'POST',
        {},
        false,
      );
      state.uploadId = started.uploadId;
      await notifyStateChange();
    }
    const uploadId = state.uploadId;
    if (!uploadId) {
      throw new PortabyteError(
        'Upload gateway returned an invalid upload ID.',
        0,
        'invalid_response',
      );
    }
    const partCount = Math.ceil(session.sizeBytes / session.partSize);
    const savedPartNumbers = new Set<number>();
    const invalidPart = state.parts.some((part) => {
      const duplicate = savedPartNumbers.has(part.partNumber);
      savedPartNumbers.add(part.partNumber);
      return (
        !Number.isSafeInteger(part.partNumber) ||
        part.partNumber < 1 ||
        part.partNumber > partCount ||
        typeof part.etag !== 'string' ||
        !part.etag ||
        duplicate
      );
    });
    if (invalidPart) {
      throw new PortabyteError(
        'Multipart state contains an invalid part.',
        0,
        'invalid_argument',
      );
    }
    const completed = new Map(
      state.parts.map((part) => [part.partNumber, part]),
    );
    const concurrency = Math.min(requestedConcurrency, 3);
    let nextPart = 1;
    const uploadNext = async () => {
      for (;;) {
        const partNumber = nextPart;
        nextPart += 1;
        if (partNumber > partCount) return;
        if (completed.has(partNumber)) continue;
        const start = (partNumber - 1) * session.partSize!;
        const end = Math.min(start + session.partSize!, session.sizeBytes);
        const part = await this.http.putBytesJSON<MultipartPart>(
          `${session.uploadUrl}/multipart/${encodeURIComponent(uploadId)}/parts/${partNumber}`,
          contentType,
          await source.read(start, end),
        );
        if (
          part.partNumber !== partNumber ||
          typeof part.etag !== 'string' ||
          !part.etag
        ) {
          throw new PortabyteError(
            'Upload gateway returned an invalid part.',
            0,
            'invalid_response',
          );
        }
        completed.set(part.partNumber, part);
        state.parts = [...completed.values()].sort(
          (left, right) => left.partNumber - right.partNumber,
        );
        await notifyStateChange();
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, partCount) }, uploadNext),
    );
    state.parts = [...completed.values()].sort(
      (left, right) => left.partNumber - right.partNumber,
    );
    await this.http.uploadJSON(
      `${session.uploadUrl}/multipart/${encodeURIComponent(uploadId)}/complete`,
      'POST',
      { parts: state.parts },
      true,
    );
  }
}

function confirmDelayMs(retryAfter: string | null): number {
  const seconds = /^\d+$/.test(retryAfter ?? '') ? Number(retryAfter) : 0;
  return seconds > 0
    ? Math.min(seconds * 1000, MAX_CONFIRM_DELAY_MS)
    : DEFAULT_CONFIRM_DELAY_MS;
}

function isTransient(error: unknown): boolean {
  return (
    !(error instanceof PortabyteError) ||
    error.code === 'network_error' ||
    error.status === 429 ||
    error.status >= 500
  );
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function byteSource(body: Blob | Uint8Array): ByteSource {
  return {
    size: fileSize(body),
    async read(start, end) {
      return sliceBody(body, start, end);
    },
  };
}

function fileSource(handle: FileHandle, size: number): ByteSource {
  return {
    size,
    async read(start, end) {
      const length = end - start;
      const bytes = Buffer.allocUnsafe(length);
      let offset = 0;
      while (offset < length) {
        const result = await handle.read(
          bytes,
          offset,
          length - offset,
          start + offset,
        );
        if (result.bytesRead === 0) {
          throw new PortabyteError(
            'The selected file changed during upload.',
            0,
            'invalid_upload',
          );
        }
        offset += result.bytesRead;
      }
      return bytes;
    },
  };
}

function describeUpload(request: UploadRequest): {
  name: string;
  contentType: string;
  sizeBytes: number;
} {
  const filename = request.name ?? fileName(request.file);
  const mimeType =
    request.contentType ??
    (request.file instanceof Blob ? request.file.type : '');
  if (!filename) {
    throw new PortabyteError(
      'A file name is required when uploading a Blob or bytes.',
      0,
      'invalid_argument',
    );
  }
  if (!mimeType) {
    throw new PortabyteError(
      'A content type is required when uploading bytes or a Blob without a type.',
      0,
      'invalid_argument',
    );
  }
  return {
    name: filename,
    contentType: mimeType,
    sizeBytes:
      request.file instanceof Blob
        ? request.file.size
        : request.file.byteLength,
  };
}

function fileName(file: Blob | Uint8Array): string | undefined {
  if (!(file instanceof Blob)) return undefined;
  const name = (file as Blob & { name?: unknown }).name;
  return typeof name === 'string' && name.length > 0 ? name : undefined;
}

function fileSize(file: Blob | Uint8Array): number {
  return file instanceof Blob ? file.size : file.byteLength;
}

function sliceBody(
  body: Blob | Uint8Array,
  start: number,
  end: number,
): Blob | Uint8Array {
  return body instanceof Blob ? body.slice(start, end) : body.slice(start, end);
}
