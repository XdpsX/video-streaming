# Reading the upload flow

[Tiếng Việt](code-reading-guide.vi.md) · [Code organization](../02-design/code-organization.md) · [Runbook](runbook.md)

This guide follows two requests from the UI: create/resume an upload and complete it. The browser sends video bytes directly to private storage using short-lived signed URLs. The API records session state and coordinates storage; it does not proxy the full video file.

## Create and transfer

1. `apps/web/src/App.tsx` handles file selection and calls `start` from `apps/web/src/upload/useUpload.ts`. The hook owns busy state, progress, pause and abort on unmount.
2. The hook calls `upload(file, title, signal, onProgress)` in `apps/web/src/upload/controller.ts`. It hashes the selected bytes in a Web Worker, reuses a matching saved draft or creates an idempotency key, then saves that request identity before calling the API. Saving first lets a retry replay the same create request if its response was lost.
3. `apps/web/src/upload/part-transfer.ts` asks the API to reconcile stored parts and issue signed part URLs. It sends at most two PUTs concurrently to storage. It reports each storage ETag and size to the API. After an ambiguous failure it waits for sibling PUTs to settle, checks storage again and retries only parts that are still missing.
4. `apps/api/src/routes/uploads.ts` validates HTTP input and calls a named method on the upload service. `apps/api/src/main.ts` creates that service once with `createUploadRepository`, storage and capacity adapters.
5. `packages/core/src/uploads.ts` implements `createUploadService`. For a new session it checks same-key replay and free-space headroom, persists the admission/reservation, claims an initialization lease, then creates or rediscovers the multipart upload. Storage calls happen outside database transactions. The operation token guards attachment, so an expired initializer cannot attach over a replacement owner.
6. `packages/db/src/upload-repository.ts` adapts core operations to database functions. Admission, reservation, ownership changes and other atomic state changes run in PostgreSQL transactions in the DB layer. HTTP presentation remains in the route; core returns transport-neutral values.

The API receives small JSON requests and ETags, while the large byte stream goes from the browser to storage. This keeps the API out of the media data path and lets storage validate the signed request directly.

## Complete and verify

1. `useUpload.ts` calls `completeUpload` in `controller.ts`. The browser verifies the selected file still matches the saved SHA-256 identity, checks current part receipts, sends the completion request and polls a `COMPLETING` session.
2. The route calls `uploads.complete(sessionId)`. `createUploadService` composes the completion service once with the same repository and storage adapters. The service persists completion intent before storage work, then claims an owner lease. A retry can therefore distinguish a requested completion from work that never began.
3. `packages/core/src/uploads/completion.ts` reconciles actual parts and calls storage multipart completion outside a database transaction. If storage returns an ambiguous error, it inspects the deterministic source object because the storage operation may already have succeeded.
4. Core streams the assembled object to check its exact size and SHA-256 against the saved upload identity. Only verified bytes reach `finalizeCompletion`. The DB adapter commits the completed session, queued video, one zero-attempt job and reservation transfer atomically under the current operation token.
5. The API returns the persisted session state. `completionOutcome` maps that state to UI text. `QUEUED` means the source was verified and admitted for processing; it does not mean a worker has validated or made the video playable.

Database transactions protect database state only. Storage I/O is kept outside them and made recoverable through persisted intent, leases, deterministic object keys and reconciliation.

## Current limits

Core and API suites cover upload and completion, including configured PostgreSQL and storage integration. Two isolated Chrome runs passed upload/resume/completion, including actual source identity and job/reservation checks. A later cleanup-hardening rerun stalled while Playwright selected the in-memory completion fixture, before API traffic; the fixture now uses a temporary path, but PostgreSQL was unavailable for the follow-up run. See the [completion evidence](experiments/upload-completion.md#e2e-setup-cleanup-failure-path-hardening) and [progress](progress.md). Worker processing, automatic recovery and playback are not part of this implemented flow.
