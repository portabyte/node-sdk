export type AssetVisibility = 'private' | 'public';

export interface Asset {
  id: string;
  projectId: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  path?: string;
  etag?: string;
  visibility: AssetVisibility;
  publicUrl?: string;
  createdAt: string;
}

export interface CreateSessionOptions {
  /**
   * Customer-owned address, e.g. `reports/2026/may/x.pdf` (1–32 segments of
   * letters, digits, `.`, `_`, `~`, `-`). Uploading to a path that already
   * has a live file replaces it.
   */
  path?: string;
  visibility?: AssetVisibility;
  // browser origin allowed to perform the upload ('https://…' or '*')
  corsOrigin?: string;
}

/** Input used by a trusted server to prepare an upload session. */
export interface CreateSessionRequest extends CreateSessionOptions {
  name: string;
  contentType: string;
  sizeBytes: number;
}

export type CreateSession = Asset & {
  uploadUrl: string;
  uploadExpiresAt: string;
  uploadMode: 'single' | 'multipart';
  /** Present only when uploadMode is multipart. */
  partSize?: number;
  /** Recommended maximum simultaneous part uploads. */
  maxConcurrency?: number;
};

/**
 * The safe subset of an upload session to return from your server to a
 * browser. It contains no Portabyte API key or asset delivery URL.
 */
export interface BrowserUploadSession {
  assetId: string;
  uploadUrl: string;
  uploadExpiresAt: string;
  uploadMode: 'single' | 'multipart';
  partSize?: number;
  maxConcurrency?: number;
}

export interface MultipartPart {
  partNumber: number;
  etag: string;
}

/** Persist this alongside the create session to resume a multipart upload. */
export interface MultipartUploadState {
  uploadId?: string;
  parts: MultipartPart[];
}

/** Controls how long a confirmation waits while a large upload is processed. */
export interface ConfirmOptions {
  /** Overall wait in milliseconds. Defaults to 30 minutes. */
  timeoutMs?: number;
  /** Stops waiting. The upload keeps processing on Portabyte. */
  signal?: AbortSignal;
}

export interface MultipartUploadOptions {
  /** State from an earlier interrupted multipart upload. */
  state?: MultipartUploadState;
  /** Called after a part completes; persist the state here to enable resume. */
  onStateChange?: (state: MultipartUploadState) => void | Promise<void>;
  /** Defaults to Portabyte's recommendation, capped at 3. */
  concurrency?: number;
}

/**
 * The preferred input for an end-to-end upload.
 *
 * Pass a browser `File` directly. For a `Blob` without a filename or raw
 * bytes, provide `name` and `contentType`.
 */
export interface UploadRequest extends CreateSessionOptions {
  file: Blob | Uint8Array;
  name?: string;
  contentType?: string;
  multipart?: MultipartUploadOptions;
  confirm?: ConfirmOptions;
}

/** Options for uploading a local path without buffering the full file. */
export interface UploadFileOptions extends CreateSessionOptions {
  /** Defaults to the path's basename. */
  name?: string;
  contentType: string;
  multipart?: MultipartUploadOptions;
  confirm?: ConfirmOptions;
}

/** Options for resuming a previously-created upload from a local path. */
export interface ResumeFileOptions extends MultipartUploadOptions {
  confirm?: ConfirmOptions;
}

/** Input for resuming a previously-created multipart upload. */
export interface ResumeUploadRequest extends ResumeFileOptions {
  file: Blob | Uint8Array;
  contentType?: string;
}

export interface ListAssetsResult {
  records: Asset[];
  // absent on the last page
  cursor?: string;
}

export interface AssetDeliveryURL {
  url: string;
  // absent for stable public URLs
  expiresAt?: string;
  public: boolean;
}

export type ImageOriginKind = 's3' | 'https';
export type ImageVisibility = 'public' | 'private';

export interface ImageS3Config {
  endpoint: string;
  bucket: string;
  region: string;
  forcePathStyle: boolean;
}

export interface ImageHTTPSConfig {
  host: string;
}

/** Exactly one config must be supplied, matching the origin kind. */
export type ImageOriginConfig =
  | { s3: ImageS3Config; https?: never }
  | { https: ImageHTTPSConfig; s3?: never };

export interface ImageS3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface ImageOrigin {
  id: string;
  projectId: string;
  kind: ImageOriginKind;
  config: ImageOriginConfig;
  credentialStatus: 'none' | 'configured';
  pathPrefix: string;
  visibility: ImageVisibility;
  freshnessSeconds: number;
  generation: number;
  createdAt: string;
  updatedAt: string;
}

export interface ImageSourceAsset {
  kind: 'asset';
  assetId: string;
}

export interface ImageSourceOrigin {
  kind: 'origin';
  originId: string;
  path: string;
}

export type ImageSource = ImageSourceAsset | ImageSourceOrigin;

export interface ImageCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** REST transform fields mirror the OpenAPI TransformSpec exactly. */
export interface ImageTransformSpec {
  width?: number;
  height?: number;
  fit?: 'cover' | 'contain' | 'inside' | 'outside' | 'fill';
  crop?: ImageCrop;
  aspect?: string;
  focal_x?: number;
  focal_y?: number;
  dpr?: 1 | 2 | 3;
  format?: 'source' | 'jpg' | 'png' | 'webp' | 'avif';
  quality?: number;
  rotate?: 0 | 90 | 180 | 270;
  flip?: 'horizontal' | 'vertical';
  metadata?: 'strip' | 'preserve';
  preserve_icc?: boolean;
  page?: number;
  compression_effort?: number;
  progressive?: boolean;
  preset?: string;
}

export interface CanonicalImageTransformSpec extends Omit<ImageTransformSpec, 'preset'> {
  fit: NonNullable<ImageTransformSpec['fit']>;
  dpr: NonNullable<ImageTransformSpec['dpr']>;
  format: NonNullable<ImageTransformSpec['format']>;
  quality: number;
  rotate: NonNullable<ImageTransformSpec['rotate']>;
  metadata: NonNullable<ImageTransformSpec['metadata']>;
  preserve_icc: boolean;
  progressive: boolean;
}

export interface ImageMetadata {
  contentType: string;
  sizeBytes: number;
  width: number;
  height: number;
  format: 'jpg' | 'png' | 'webp' | 'avif';
  dominant_color?: string;
  blur_placeholder?: string;
}

export interface ImageDerivative {
  id: string;
  projectId: string;
  source: ImageSource;
  sourceRevision: string;
  transform: CanonicalImageTransformSpec;
  transformDigest: string;
  processorVersion: string;
  metadata: ImageMetadata;
  createdAt: string;
}

export interface ImageJobError {
  code:
    | 'invalid_source'
    | 'source_unavailable'
    | 'source_changed'
    | 'unsupported_format'
    | 'unsupported_transform'
    | 'input_too_large'
    | 'pixel_limit_exceeded'
    | 'output_limit_exceeded'
    | 'processing_timeout'
    | 'quota_exceeded'
    | 'storage_unavailable'
    | 'processing_failed'
    | 'lease_expired';
  message: string;
  retryable: boolean;
}

export interface ImageJob {
  id: string;
  projectId: string;
  source: ImageSource;
  sourceRevision: string;
  transform: CanonicalImageTransformSpec;
  transformDigest: string;
  processorVersion: string;
  state: 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
  result?: ImageDerivative;
  deliveryUrl?: string;
  error?: ImageJobError;
  attempts: number;
  retryCount: number;
  cancelRequested: boolean;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface ImagePreset {
  id: string;
  projectId: string;
  name: string;
  version: number;
  spec: CanonicalImageTransformSpec;
  createdAt: string;
}

export interface DailyImageUsage {
  date: string;
  sourceReads: number;
  sourceBytesRead: number;
  processingUnits: number;
  derivativeStorageBytes: number;
  derivativeDeliveryBytes: number;
}

export interface ImageOriginList {
  records: ImageOrigin[];
  cursor: string;
}

export interface ImageJobList {
  records: ImageJob[];
  cursor: string;
}

export interface ImagePresetList {
  records: ImagePreset[];
  cursor: string;
}

export interface ImageOriginCreateRequest {
  kind: ImageOriginKind;
  config: ImageOriginConfig;
  pathPrefix?: string;
  visibility: ImageVisibility;
  freshnessSeconds?: number;
  credentials?: ImageS3Credentials;
}

export interface ImageOriginUpdateRequest {
  config?: ImageOriginConfig;
  pathPrefix?: string;
  visibility?: ImageVisibility;
  freshnessSeconds?: number;
  credentials?: ImageS3Credentials;
}

export interface ImageOriginValidation {
  valid: boolean;
  checkedAt: string;
  error?: ImageJobError;
}

export interface ImageJobCreateRequest {
  source: ImageSource;
  transform: ImageTransformSpec;
}

export interface ImagePresetCreateRequest {
  name: string;
  spec: ImageTransformSpec;
}

export interface ImageURL {
  url: string;
  expiresAt: string;
}
