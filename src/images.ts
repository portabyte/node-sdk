import { PortabyteError } from './errors';
import { HttpClient } from './client';
import type {
  DailyImageUsage,
  ImageJob,
  ImageJobCreateRequest,
  ImageJobList,
  ImageOrigin,
  ImageOriginCreateRequest,
  ImageOriginList,
  ImageOriginUpdateRequest,
  ImageOriginValidation,
  ImagePreset,
  ImagePresetCreateRequest,
  ImagePresetList,
  ImageSource,
  ImageTransformSpec,
  ImageURL,
} from './types';

export interface ImageListOptions {
  cursor?: string;
  limit?: number;
}

export interface ImageJobOptions {
  idempotencyKey?: string;
}

export class ImagesAPI {
  constructor(private readonly http: HttpClient) {}

  async listOrigins(options: ImageListOptions = {}): Promise<ImageOriginList> {
    return this.http.request<ImageOriginList>({
      method: 'GET',
      path: this.listPath('image-origins', options),
    });
  }

  async createOrigin(input: ImageOriginCreateRequest): Promise<ImageOrigin> {
    return this.http.request<ImageOrigin>({
      method: 'POST',
      path: this.path('image-origins'),
      body: input,
    });
  }

  async getOrigin(originID: string): Promise<ImageOrigin> {
    return this.http.request<ImageOrigin>({
      method: 'GET',
      path: this.path(`image-origins/${encodeURIComponent(originID)}`),
    });
  }

  async updateOrigin(
    originID: string,
    input: ImageOriginUpdateRequest,
  ): Promise<ImageOrigin> {
    return this.http.request<ImageOrigin>({
      method: 'PATCH',
      path: this.path(`image-origins/${encodeURIComponent(originID)}`),
      body: input,
    });
  }

  async deleteOrigin(originID: string): Promise<void> {
    await this.http.request<void>({
      method: 'DELETE',
      path: this.path(`image-origins/${encodeURIComponent(originID)}`),
    });
  }

  async validateOrigin(originID: string): Promise<ImageOriginValidation> {
    return this.http.request<ImageOriginValidation>({
      method: 'POST',
      path: this.path(
        `image-origins/${encodeURIComponent(originID)}/validate`,
      ),
    });
  }

  async invalidateOrigin(originID: string, path?: string): Promise<void> {
    await this.http.request<void>({
      method: 'POST',
      path: this.path(`image-origins/${encodeURIComponent(originID)}/invalidate`),
      body: path === undefined ? {} : { path },
    });
  }

  async listJobs(options: ImageListOptions = {}): Promise<ImageJobList> {
    return this.http.request<ImageJobList>({
      method: 'GET',
      path: this.listPath('image-jobs', options),
    });
  }

  async createJob(
    input: ImageJobCreateRequest,
    options: ImageJobOptions = {},
  ): Promise<ImageJob> {
    const idempotencyKey = optionalIdempotencyKey(options.idempotencyKey);
    return this.http.request<ImageJob>({
      method: 'POST',
      path: this.path('image-jobs'),
      body: input,
      ...(idempotencyKey !== undefined && {
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
    });
  }

  async getJob(jobID: string): Promise<ImageJob> {
    return this.http.request<ImageJob>({
      method: 'GET',
      path: this.path(`image-jobs/${encodeURIComponent(jobID)}`),
    });
  }

  async cancelJob(jobID: string): Promise<ImageJob> {
    return this.http.request<ImageJob>({
      method: 'POST',
      path: this.path(`image-jobs/${encodeURIComponent(jobID)}/cancel`),
    });
  }

  async retryJob(jobID: string, idempotencyKey: string): Promise<ImageJob> {
    return this.http.request<ImageJob>({
      method: 'POST',
      path: this.path(`image-jobs/${encodeURIComponent(jobID)}/retry`),
      headers: { 'Idempotency-Key': requiredIdempotencyKey(idempotencyKey) },
    });
  }

  async listPresets(options: ImageListOptions = {}): Promise<ImagePresetList> {
    return this.http.request<ImagePresetList>({
      method: 'GET',
      path: this.listPath('image-presets', options),
    });
  }

  async createPreset(input: ImagePresetCreateRequest): Promise<ImagePreset> {
    return this.http.request<ImagePreset>({
      method: 'POST',
      path: this.path('image-presets'),
      body: input,
    });
  }

  async getPreset(name: string, version: number): Promise<ImagePreset> {
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new PortabyteError(
        'Preset version must be a positive integer.',
        0,
        'invalid_argument',
      );
    }
    return this.http.request<ImagePreset>({
      method: 'GET',
      path: this.path(
        `image-presets/${encodeURIComponent(name)}/${version}`,
      ),
    });
  }

  async usage(from: string, to: string): Promise<{ records: DailyImageUsage[] }> {
    if (!from || !to) {
      throw new PortabyteError(
        'Both inclusive UTC usage dates are required.',
        0,
        'invalid_argument',
      );
    }
    const params = new URLSearchParams({ from, to });
    return this.http.request<{ records: DailyImageUsage[] }>({
      method: 'GET',
      path: this.path(`image-usage?${params}`),
    });
  }

  /** Creates a short-lived, authorized delivery URL for an asset or origin. */
  async imageURL(
    source: ImageSource,
    transform: ImageTransformSpec,
  ): Promise<ImageURL> {
    return this.http.request<ImageURL>({
      method: 'POST',
      path: this.path('image-urls'),
      body: { source, transform },
    });
  }

  private path(suffix: string): string {
    return `/v1/${suffix}`;
  }

  private listPath(resource: string, options: ImageListOptions): string {
    const params = new URLSearchParams();
    if (options.cursor !== undefined) params.set('cursor', options.cursor);
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    const query = params.size === 0 ? '' : `?${params}`;
    return this.path(`${resource}${query}`);
  }
}

function optionalIdempotencyKey(key: string | undefined): string | undefined {
  if (key === undefined) return undefined;
  return requiredIdempotencyKey(key);
}

function requiredIdempotencyKey(key: string): string {
  if (
    typeof key !== 'string' ||
    key.length < 1 ||
    key.length > 255 ||
    /[\r\n]/.test(key)
  ) {
    throw new PortabyteError(
      'Idempotency key must contain 1 to 255 characters.',
      0,
      'invalid_argument',
    );
  }
  return key;
}
