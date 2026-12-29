import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Portabyte, UploadProcessingError } from './index';
import { makeFetch } from './test/helpers/fetch';

const PROJECT = '01KZYQV7S4PNY0JV6FHZ6M2GPX';

function client(fetchImpl: typeof fetch) {
  return new Portabyte({
    apiKey: 'pbt_sk_live_test',
    fetch: fetchImpl,
  });
}

const asset = {
  id: '01KZYT82F710WSC95QQ2A365DD',
  projectId: PROJECT,
  name: 'logo.png',
  contentType: 'image/png',
  sizeBytes: 3,
  visibility: 'private' as const,
  createdAt: '2026-08-22T00:00:00Z',
};

const session = {
  ...asset,
  uploadUrl: 'https://gateway.test/v1/tok',
  uploadExpiresAt: '2026-08-22T00:15:00Z',
  uploadMode: 'single' as const,
};

describe('upload', () => {
  it('rejects an incomplete upload session before sending file bytes', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
        status: 201,
        body: { id: asset.id, uploadMode: 'single' },
      },
    ]);
    await expect(
      client(fetchImpl).files.upload({
        file: new Uint8Array([1]),
        name: 'a.bin',
        contentType: 'application/octet-stream',
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
    expect(requests).toHaveLength(1);
  });

  it('rejects an upload session that does not match the requested file', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
        status: 201,
        body: { ...session, sizeBytes: 99 },
      },
    ]);
    await expect(
      client(fetchImpl).files.upload({
        file: new Uint8Array([1, 2, 3]),
        name: 'logo.png',
        contentType: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
    expect(requests).toHaveLength(1);
  });

  it('rejects malformed multipart configuration in an upload session', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
        status: 201,
        body: {
          ...session,
          uploadMode: 'multipart',
          partSize: 1,
          maxConcurrency: 0,
        },
      },
    ]);
    await expect(
      client(fetchImpl).files.prepareBrowserUpload({
        name: 'logo.png',
        contentType: 'image/png',
        sizeBytes: 3,
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
    expect(requests).toHaveLength(1);
  });

  it('when preparing a browser upload, then it returns only the browser-safe session fields', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
        status: 201,
        body: session,
      },
    ]);

    const result = await client(fetchImpl).files.prepareBrowserUpload({
      name: 'logo.png',
      contentType: 'image/png',
      sizeBytes: 3,
      corsOrigin: 'https://app.example.com',
    });

    expect(result).toEqual({
      assetId: asset.id,
      uploadUrl: session.uploadUrl,
      uploadExpiresAt: session.uploadExpiresAt,
      uploadMode: 'single',
    });
    expect(JSON.parse(String(requests[0]?.body))).toMatchObject({
      corsOrigin: 'https://app.example.com',
    });
  });

  it('when confirming a browser upload, then it returns the live asset', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) =>
          r.method === 'POST' && r.url.endsWith(`/${asset.id}/uploaded`),
        status: 200,
        body: asset,
      },
    ]);

    await expect(client(fetchImpl).files.confirm(asset.id)).resolves.toEqual(
      asset,
    );
    expect(requests).toHaveLength(1);
  });

  it('when given a browser file request, then one call creates, transfers, and confirms it', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
        status: 201,
        body: session,
      },
      {
        match: (r) => r.method === 'PUT' && r.url === session.uploadUrl,
        status: 201,
      },
      {
        match: (r) =>
          r.method === 'POST' && r.url.endsWith(`/${asset.id}/uploaded`),
        status: 200,
        body: asset,
      },
    ]);
    const file = Object.assign(new Blob(['png'], { type: 'image/png' }), {
      name: 'logo.png',
    });

    await client(fetchImpl).files.upload({
      file,
      path: 'brand/logo.png',
      visibility: 'public',
    });

    expect(JSON.parse(String(requests[0]?.body))).toEqual({
      name: 'logo.png',
      contentType: 'image/png',
      sizeBytes: 3,
      path: 'brand/logo.png',
      visibility: 'public',
    });
    expect(requests).toHaveLength(3);
  });

  it('when a session is multipart, then parts upload before completion and verification', async () => {
    const partSize = 5 * 1024 * 1024;
    const multipartSession = {
      ...session,
      name: 'video.mp4',
      contentType: 'video/mp4',
      sizeBytes: partSize + 1,
      uploadMode: 'multipart' as const,
      partSize,
      maxConcurrency: 2,
    };
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
        status: 201,
        body: multipartSession,
      },
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/multipart'),
        status: 201,
        body: { uploadId: 'upload-1' },
      },
      {
        match: (r) => r.method === 'PUT' && r.url.endsWith('/parts/1'),
        status: 200,
        body: { partNumber: 1, etag: 'part-1' },
      },
      {
        match: (r) => r.method === 'PUT' && r.url.endsWith('/parts/2'),
        status: 200,
        body: { partNumber: 2, etag: 'part-2' },
      },
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/complete'),
        status: 201,
        body: { etag: 'complete' },
      },
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/uploaded'),
        status: 200,
        body: asset,
      },
    ]);

    let activeStateChanges = 0;
    let maximumActiveStateChanges = 0;
    const savedPartCounts: number[] = [];
    await client(fetchImpl).files.upload({
      file: new Uint8Array(partSize + 1),
      name: 'video.mp4',
      contentType: 'video/mp4',
      multipart: {
        async onStateChange(state) {
          activeStateChanges += 1;
          maximumActiveStateChanges = Math.max(
            maximumActiveStateChanges,
            activeStateChanges,
          );
          await new Promise((resolve) => setTimeout(resolve, 0));
          savedPartCounts.push(state.parts.length);
          activeStateChanges -= 1;
        },
      },
    });

    expect(requests).toHaveLength(6);
    expect(requests[2]?.headers['Content-Type']).toBe('video/mp4');
    expect(JSON.parse(String(requests[4]?.body))).toEqual({
      parts: [
        { partNumber: 1, etag: 'part-1' },
        { partNumber: 2, etag: 'part-2' },
      ],
    });
    expect(maximumActiveStateChanges).toBe(1);
    expect(savedPartCounts).toEqual([0, 1, 2]);
  });

  it.each([0, 1.5])(
    'rejects invalid multipart concurrency %s before starting the transfer',
    async (concurrency) => {
      const partSize = 5 * 1024 * 1024;
      const multipartSession = {
        ...session,
        name: 'video.mp4',
        contentType: 'video/mp4',
        sizeBytes: partSize + 1,
        uploadMode: 'multipart' as const,
        partSize,
      };
      const { fetchImpl, requests } = makeFetch([
        {
          match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
          status: 201,
          body: multipartSession,
        },
      ]);

      await expect(
        client(fetchImpl).files.upload({
          file: new Uint8Array(partSize + 1),
          name: 'video.mp4',
          contentType: 'video/mp4',
          multipart: { concurrency },
        }),
      ).rejects.toMatchObject({ code: 'invalid_argument' });
      expect(requests).toHaveLength(1);
    },
  );

  it('rejects duplicate persisted parts before resuming a transfer', async () => {
    const partSize = 5 * 1024 * 1024;
    const multipartSession = {
      ...session,
      sizeBytes: partSize + 1,
      uploadMode: 'multipart' as const,
      partSize,
    };
    const { fetchImpl, requests } = makeFetch([]);

    await expect(
      client(fetchImpl).files.resume(multipartSession, {
        file: new Uint8Array(partSize + 1),
        contentType: 'image/png',
        state: {
          uploadId: 'upload-1',
          parts: [
            { partNumber: 1, etag: 'first' },
            { partNumber: 1, etag: 'duplicate' },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'invalid_argument' });
    expect(requests).toHaveLength(0);
  });

  it('when visibility is omitted, then the server applies its default', async () => {
    const publicSession = { ...session, visibility: 'public' as const };
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
        status: 201,
        body: publicSession,
      },
    ]);

    await client(fetchImpl).files.create({
      name: 'logo.png',
      contentType: 'image/png',
      sizeBytes: 3,
    });

    expect(JSON.parse(String(requests[0]?.body))).toEqual({
      name: 'logo.png',
      contentType: 'image/png',
      sizeBytes: 3,
    });
  });

  it('when uploading bytes, then create, PUT, and confirm run in order', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
        status: 201,
        body: session,
      },
      {
        match: (r) => r.method === 'PUT' && r.url === session.uploadUrl,
        status: 201,
      },
      {
        match: (r) =>
          r.method === 'POST' && r.url.endsWith(`/${asset.id}/uploaded`),
        status: 200,
        body: asset,
      },
    ]);

    const result = await client(fetchImpl).files.upload({
      file: new Uint8Array([1, 2, 3]),
      name: 'logo.png',
      contentType: 'image/png',
      path: 'brand/logo.png',
      visibility: 'public',
    });

    expect(result.id).toBe(asset.id);
    expect(requests[0]?.headers.Authorization).toBe('Bearer pbt_sk_live_test');
    expect(JSON.parse(String(requests[0]?.body))).toEqual({
      name: 'logo.png',
      contentType: 'image/png',
      sizeBytes: 3,
      path: 'brand/logo.png',
      visibility: 'public',
    });
    expect(requests[1]?.headers['Content-Type']).toBe('image/png');
    expect(requests[1]?.headers.Authorization).toBeUndefined();
  });

  it('when verification fails, then the pending session is removed', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
        status: 201,
        body: session,
      },
      { match: (r) => r.method === 'PUT', status: 201 },
      {
        match: (r) => r.method === 'POST' && r.url.endsWith('/uploaded'),
        status: 400,
        body: { code: 'invalid_upload', message: 'nope' },
      },
      {
        match: (r) => r.method === 'DELETE' && r.url.endsWith(`/${asset.id}`),
        status: 204,
      },
    ]);

    await expect(
      client(fetchImpl).files.upload({
        file: new Uint8Array([1, 2, 3]),
        name: 'logo.png',
        contentType: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'invalid_upload' });
    expect(requests.at(-1)?.method).toBe('DELETE');
  });

  it('when a Blob has no content type, then upload rejects before any request', async () => {
    const { fetchImpl, requests } = makeFetch([]);
    await expect(
      client(fetchImpl).files.upload({ file: new Blob(['x']), name: 'x.txt' }),
    ).rejects.toThrow(/content type/);
    expect(requests.length).toBe(0);
  });
});

describe('local file paths', () => {
  it('uploads a local path end to end', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'portabyte-'));
    try {
      const filePath = join(directory, 'sample.txt');
      await writeFile(filePath, 'hello');
      const pathSession = {
        ...session,
        name: 'sample.txt',
        contentType: 'text/plain',
        sizeBytes: 5,
      };
      const { fetchImpl, requests } = makeFetch([
        {
          match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
          status: 201,
          body: pathSession,
        },
        {
          match: (r) => r.method === 'PUT' && r.url === session.uploadUrl,
          status: 201,
        },
        {
          match: (r) =>
            r.method === 'POST' && r.url.endsWith(`/${asset.id}/uploaded`),
          status: 200,
          body: asset,
        },
      ]);
      await client(fetchImpl).files.uploadFile(filePath, {
        contentType: 'text/plain',
      });
      expect(JSON.parse(String(requests[0]?.body))).toMatchObject({
        name: 'sample.txt',
        sizeBytes: 5,
      });
      expect(Buffer.from(requests[1]?.body as Uint8Array).toString()).toBe(
        'hello',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('reads a large local upload in multipart chunks', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'portabyte-'));
    try {
      const partSize = 5 * 1024 * 1024;
      const filePath = join(directory, 'video.bin');
      await writeFile(
        filePath,
        Buffer.concat([Buffer.alloc(partSize, 1), Buffer.from('z')]),
      );
      const multipartSession = {
        ...session,
        name: 'video.bin',
        contentType: 'application/octet-stream',
        sizeBytes: partSize + 1,
        uploadMode: 'multipart' as const,
        partSize,
      };
      const { fetchImpl, requests } = makeFetch([
        {
          match: (r) => r.method === 'POST' && r.url.endsWith('/assets'),
          status: 201,
          body: multipartSession,
        },
        {
          match: (r) => r.method === 'POST' && r.url.endsWith('/multipart'),
          status: 200,
          body: { uploadId: 'upload-1' },
        },
        {
          match: (r) => r.method === 'PUT' && r.url.endsWith('/parts/1'),
          status: 200,
          body: { partNumber: 1, etag: 'part-1' },
        },
        {
          match: (r) => r.method === 'PUT' && r.url.endsWith('/parts/2'),
          status: 200,
          body: { partNumber: 2, etag: 'part-2' },
        },
        {
          match: (r) => r.method === 'POST' && r.url.endsWith('/complete'),
          status: 201,
          body: {},
        },
        {
          match: (r) =>
            r.method === 'POST' && r.url.endsWith(`/${asset.id}/uploaded`),
          status: 200,
          body: asset,
        },
      ]);
      await client(fetchImpl).files.uploadFile(filePath, {
        contentType: 'application/octet-stream',
        multipart: { concurrency: 1 },
      });
      expect((requests[2]?.body as Uint8Array).byteLength).toBe(partSize);
      expect(Buffer.from(requests[3]?.body as Uint8Array).toString()).toBe('z');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('resumes a local multipart file without re-uploading saved parts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'portabyte-'));
    try {
      const partSize = 5 * 1024 * 1024;
      const filePath = join(directory, 'sample.bin');
      await writeFile(
        filePath,
        Buffer.concat([Buffer.alloc(partSize, 1), Buffer.from('z')]),
      );
      const multipartSession = {
        ...session,
        contentType: 'application/octet-stream',
        sizeBytes: partSize + 1,
        uploadMode: 'multipart' as const,
        partSize,
      };
      const { fetchImpl, requests } = makeFetch([
        {
          match: (r) => r.method === 'PUT' && r.url.endsWith('/parts/2'),
          status: 200,
          body: { partNumber: 2, etag: 'part-2' },
        },
        {
          match: (r) => r.method === 'POST' && r.url.endsWith('/complete'),
          status: 201,
          body: {},
        },
        {
          match: (r) =>
            r.method === 'POST' && r.url.endsWith(`/${asset.id}/uploaded`),
          status: 200,
          body: asset,
        },
      ]);
      await client(fetchImpl).files.resumeFile(multipartSession, filePath, {
        state: {
          uploadId: 'upload-1',
          parts: [{ partNumber: 1, etag: 'part-1' }],
        },
      });
      expect(Buffer.from(requests[0]?.body as Uint8Array).toString()).toBe('z');
      expect(JSON.parse(String(requests[1]?.body)).parts).toEqual([
        { partNumber: 1, etag: 'part-1' },
        { partNumber: 2, etag: 'part-2' },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('url', () => {
  it('when the asset is private, then the minted url is returned', async () => {
    const { fetchImpl } = makeFetch([
      {
        match: (r) => r.method === 'GET' && r.url.endsWith(`/${asset.id}/url`),
        status: 200,
        body: {
          url: 'https://gateway.test/s/tok',
          expiresAt: '2026-08-22T00:05:00Z',
          public: false,
        },
      },
    ]);
    const url = await client(fetchImpl).files.url(asset.id);
    expect(url.public).toBe(false);
    expect(url.url).toContain('/s/');
  });
});

describe('asset IDs', () => {
  it('encodes an ID as one URL segment', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.url.endsWith('/assets/a%2Fb'),
        status: 200,
        body: asset,
      },
    ]);
    await client(fetchImpl).files.get('a/b');
    expect(requests[0]?.url).toBe('https://api.portabyte.dev/v1/assets/a%2Fb');
  });
});

describe('list', () => {
  it('when paginating, then the cursor and limit are query parameters', async () => {
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) => r.url.includes('cursor=next&limit=5'),
        status: 200,
        body: { records: [] },
      },
    ]);
    await client(fetchImpl).files.list({ cursor: 'next', limit: 5 });
    expect(requests[0]?.url).toContain('/assets?cursor=next&limit=5');
  });
});

describe('remove', () => {
  it('when removing, then a 204 resolves without a body', async () => {
    const { fetchImpl } = makeFetch([
      { match: (r) => r.method === 'DELETE', status: 204 },
    ]);
    await expect(
      client(fetchImpl).files.remove(asset.id),
    ).resolves.toBeUndefined();
  });
});

describe('cancel', () => {
  it('when a multipart session is cancelled, then its transfer is aborted and the pending asset is removed', async () => {
    const multipartSession = {
      ...session,
      uploadMode: 'multipart' as const,
      partSize: 5 * 1024 * 1024,
    };
    const { fetchImpl, requests } = makeFetch([
      {
        match: (r) =>
          r.method === 'DELETE' && r.url.endsWith('/multipart/upload-1'),
        status: 204,
      },
      {
        match: (r) => r.method === 'DELETE' && r.url.endsWith(`/${asset.id}`),
        status: 204,
      },
    ]);

    await client(fetchImpl).files.cancel(multipartSession, {
      uploadId: 'upload-1',
      parts: [],
    });

    expect(requests).toHaveLength(2);
  });
});

describe('confirming an upload that is still processing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const isConfirm = (r: { method: string; url: string }) =>
    r.method === 'POST' && r.url.endsWith(`/${asset.id}/uploaded`);
  const reply = (
    status: number,
    body: unknown = asset,
    headers?: Record<string, string>,
  ) => ({ match: isConfirm, status, body, headers });
  const uploadSteps = [
    {
      match: (r: { url: string }) => r.url.endsWith('/assets'),
      status: 201,
      body: session,
    },
    { match: (r: { method: string }) => r.method === 'PUT', status: 201 },
  ];
  const input = {
    file: new Uint8Array([1, 2, 3]),
    name: 'logo.png',
    contentType: 'image/png',
  };

  it('waits per Retry-After until the asset is live', async () => {
    const { fetchImpl, requests } = makeFetch([
      reply(202, asset, { 'Retry-After': '7' }),
      reply(202, asset, { 'Retry-After': 'soon' }),
      reply(202, asset, { 'Retry-After': '9999' }),
      reply(200),
    ]);
    const result = client(fetchImpl).files.confirm(asset.id);
    await vi.advanceTimersByTimeAsync(6_999);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(requests).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(result).resolves.toEqual(asset);
    expect(requests).toHaveLength(4);
  });

  it('keeps waiting through transient failures once processing started', async () => {
    const { fetchImpl, requests } = makeFetch([
      reply(202),
      reply(503, { code: 'storage_unavailable' }),
      reply(429, { code: 'rate_limited' }),
      { match: () => false, status: 0 },
      reply(200),
    ]);
    const result = client(fetchImpl).files.confirm(asset.id);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(result).resolves.toEqual(asset);
    expect(requests).toHaveLength(5);
  });

  it('throws a typed error at the deadline and never removes the asset', async () => {
    const { fetchImpl, requests } = makeFetch([
      ...uploadSteps,
      reply(202),
      reply(202),
      reply(202),
    ]);
    const result = client(fetchImpl)
      .files.upload({ ...input, confirm: { timeoutMs: 20_000 } })
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(20_000);
    const error = await result;
    expect(error).toBeInstanceOf(UploadProcessingError);
    expect(error).toMatchObject({
      assetId: asset.id,
      code: 'upload_processing',
      status: 202,
    });
    expect(requests).toHaveLength(5);
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false);
  });

  it('stops at a real error', async () => {
    const { fetchImpl } = makeFetch([
      reply(202),
      reply(404, { code: 'not_found', message: 'Asset not found.' }),
    ]);
    const result = client(fetchImpl)
      .files.confirm(asset.id)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(result).resolves.toMatchObject({ code: 'not_found' });
  });

  it('stops waiting when aborted and never removes the asset', async () => {
    const { fetchImpl, requests } = makeFetch([...uploadSteps, reply(202)]);
    const controller = new AbortController();
    const reason = new Error('stopped');
    const result = client(fetchImpl)
      .files.upload({ ...input, confirm: { signal: controller.signal } })
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort(reason);
    await expect(result).resolves.toBe(reason);
    expect(requests).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps an uploaded asset when confirmation fails temporarily', async () => {
    const { fetchImpl, requests } = makeFetch([
      ...uploadSteps,
      reply(503, { code: 'storage_unavailable' }),
    ]);
    await expect(client(fetchImpl).files.upload(input)).rejects.toMatchObject({
      code: 'storage_unavailable',
    });
    expect(requests).toHaveLength(3);
  });
});
