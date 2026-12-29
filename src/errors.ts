/**
 * Thrown for any failed Portabyte API request. `status` is `0` when the
 * request never reached the API.
 */
export class PortabyteError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(
    message: string,
    status: number,
    code: string,
    requestId?: string,
  ) {
    super(message);
    this.name = 'PortabyteError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

/**
 * Thrown when an upload is still being published after the confirmation
 * deadline. The file is safe: call `files.confirm(assetId)` again later.
 */
export class UploadProcessingError extends PortabyteError {
  readonly assetId: string;

  constructor(assetId: string) {
    super(
      `Upload ${assetId} is still processing. Call files.confirm() again to keep waiting.`,
      202,
      'upload_processing',
    );
    this.name = 'UploadProcessingError';
    this.assetId = assetId;
  }
}
