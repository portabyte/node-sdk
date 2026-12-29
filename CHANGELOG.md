# Changelog

## Unreleased

- Add image origin management, signed transform URLs, asynchronous jobs, presets, and usage reporting.
- Wait for very large uploads that are still processing when confirmed. `files.confirm()` and the upload helpers accept a timeout and `AbortSignal`, and throw `UploadProcessingError` if processing outlasts the timeout.
- Keep the uploaded file when confirmation fails with a temporary error (`429` or `5xx`).

## 0.0.4 - 2026-10-11

- Export `FilesAPI`, `AssetVisibility`, and `ListOptions` from the package entrypoint.
- Validate retry and timeout configuration before creating the client.
- Reject upload sessions whose metadata does not match the requested file.
- Validate multipart concurrency and reject malformed or duplicate resume state.
- Serialize multipart state callbacks so persisted progress cannot move backward.

## 0.0.3 - 2026-10-03

- Keep the API endpoint internal to the SDK; construction only needs a project key.
- Align the SDK request header with the package version.
- Encode asset IDs as URL path segments and reject HTTP redirects.
- Validate multipart part responses and persisted state before completion.
- Include logo assets in the npm package.
- Add `uploadFile()` and `resumeFile()` to read local multipart uploads in chunks.
- Enforce Prettier formatting in the SDK verification workflow.

## 0.0.2

- Initial published Node.js SDK with upload, multipart resume, browser upload preparation, asset management, and delivery URL operations.
