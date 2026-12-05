# API Contract — MVP Draft

**Status:** Create/read/part-URL/receipt/list/heartbeat, browser resume, upload completion and minimal video-status reads are implemented in Express/React. Completion still awaits real PostgreSQL, SeaweedFS and Chrome acceptance evidence. Job execution, playback and publication remain intended behavior. The [OpenAPI 3.1 schema](../../apps/api/openapi.yaml) is the detailed HTTP contract.

[Data model](data-and-states.md) · [System design](system-design.md) · [Decisions](../04-decisions/technical-decisions.md) · [Vietnamese version](api-contract.vi.md).

## 1. Purpose

Define browser/backend requests, responses, waiting and recovery after lost responses. Metadata uses the API; upload bytes go directly to storage. These application routes are not S3 APIs.

Propose HTTP/JSON coordination and status polling for MVP. References: [HTTP semantics, RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html), [Problem Details, RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html). Business rules below are project-specific proposals.

## 2. Intended operations

API prefix: `/api/v1`.

| Method/path | Purpose/input | Success |
|---|---|---|
| `POST /upload-sessions` | Create video/session/reservation; display name, filename, byte size, file identity and `Idempotency-Key` header | `201` with IDs, state, status URL, expiration and server-derived part geometry; may still be CREATING |
| `GET /upload-sessions/{id}` | Session state, expiration, part size and allowed-operation links | `200`; reads do not renew expiration |
| `POST /upload-sessions/{id}/part-urls` | Request URLs for valid part numbers, only for unexpired UPLOADING | `200` with URLs, methods, required headers and expirations |
| `PUT /upload-sessions/{id}/parts/{number}` | Report ETag/size; verify storage before confirming. No video bytes here | `200` confirmed receipt; repeated identical receipt adds no record |
| `GET /upload-sessions/{id}/parts` | Read actual stored parts, reconcile receipts for resume | `200` with missing-part discovery data; no renewal/completion |
| `POST /upload-sessions/{id}/heartbeat` | Conditionally renew a still-valid active upload | `200` with activity/expiration times |
| `POST /upload-sessions/{id}/complete` | Durably own COMPLETING intent, verify receipts/storage under current ownership and coordinate completion; earlier preflight does not replace final verification | `202` while completion/reconciliation continues; `200` if already COMPLETED |
| `GET /videos` | Cursor-paginated video/status listing with server-enforced limits | `200` |
| `GET /videos/{id}` | Minimal current state, attempt count/limit, failure and playability | `200` even for failed jobs, whose error code/message appear in the body; detailed processing stage is future work |
| `GET /videos/{id}/playback` | Describe published playback | `200` manifest URL when READY; `409 VIDEO_NOT_READY` while pending/processing |

`202` means durably accepted, not processed/playable. `201` creates a session resource, not necessarily a ready multipart upload. Check state before continuing.

Call storage URLs with the supplied method/headers, usually PUT for parts. CORS must expose ETag. Do not forward application `Idempotency-Key` to storage unless explicitly signed/required. [S3 multipart documentation](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html).

## 3. Example journey

1. Generate/store a request key and local metadata before session creation.
2. Receive V1/U1, wait for UPLOADING. Server determines part size/count; clients cannot request out-of-range parts.
3. Request URLs, upload parts, report receipts. After lost upload/receipt responses, inspect stored parts before retransmission.
4. Request completion; after `202`, poll session/video rather than repeatedly asking complete to accelerate work.
5. Observe QUEUED → PROCESSING → READY, then fetch playback and load the player.

Example status response:

```json
{
  "video_id": "V1",
  "state": "PROCESSING",
  "stage": "TRANSCODING",
  "attempt_count": 1,
  "max_attempts": 3,
  "can_play": false,
  "error": null,
  "poll_after_seconds": 2
}
```

Two seconds is the initial visible-tab polling interval, not a measured or permanent value. Do not claim exact progress percentages without measurement. Slow polling in hidden tabs and back off on errors; status reads do not keep uploads alive.

## 4. Initial multipart upload behavior

- Create requests are limited to 16 KiB JSON and include `title`, `filename`, `declared_size`, `identity_algorithm: sha256`, and a lowercase SHA-256 digest. The API rejects files above 500,000,000 bytes with `413 FILE_TOO_LARGE`.
- Before a new admission, the API checks free space on the mounted SeaweedFS data volume. It requires at least 10 GiB. If that volume cannot be inspected, intake fails closed with `503 STORAGE_UNAVAILABLE`; an identical idempotency replay does not need a new reservation or a new disk check.
- Admission commits the video, session, deterministic `sources/{sessionId}/source` key and one capacity token before storage initialization. A 120-second database-time owner lease fences initialization. The API lists multipart uploads for the exact source key before creating one, so a replay can attach an existing upload after a lost response. Storage calls are outside database transactions and have bounded timeouts.
- The server derives part count from the 16 MiB part size and declared size. It issues at most ten URLs per request, each valid for no more than 300 seconds or the remaining session lifetime, whichever is shorter. The browser sends at most two PUTs at once.
- A receipt is accepted only when `ListParts` reports the same current ETag and byte size and the part size matches the server-derived value. An identical report is safe to repeat; a different report returns `422 INVALID_PART` for storage reconciliation. Receipts and URLs are unavailable after expiration or outside `UPLOADING`.
- `GET` session and parts do not renew expiration. Part listing reflects actual storage and repairs valid persisted receipts to match its current ETag/size under a live `UPLOADING` guard; wrong-sized or absent parts are not confirmed. Heartbeat extends a still-live `UPLOADING` session to 24 hours from database time.
- Signed URLs use the browser-reachable SeaweedFS endpoint at signing time. The API does not rewrite their host. SeaweedFS CORS exposes `ETag` to the configured API/Vite origins.

Create/read/part/receipt/heartbeat operations do not complete multipart uploads. The separate completion operation is offered after all parts are confirmed. Completion verifies the assembled size and SHA-256, then records a single QUEUED job; it does not invoke FFmpeg or mark a video READY.

## 5. Safe repetition and resume

- **Creation:** replaying the same `Idempotency-Key`/payload returns the same resource with `200`, without another reservation. Different payload returns `409 IDEMPOTENCY_CONFLICT`. Persist the key/fingerprint mapping and tombstone for the project lifetime unless an explicitly scoped reset is requested; never keep idempotency only in RAM.
- **Receipt:** unique `(session_id, part_number)`; identical valid receipts may repeat. Different receipts require reconciliation, not silent equivalence. Accept writes only while unexpired UPLOADING.
- **Completion:** one logical intent per session. Repeated calls return current state, without concurrent storage completion or duplicate jobs. Return `202` only after intent commit; lightweight backend/worker coordination continues without the browser.
- **Lost mutation response:** success is unknown. Inspect state or repeat using the same operation key; do not generate a new key merely after timeout.
- **Reload:** restore session ID/request key, inspect state/parts, reselect the file if needed and verify full-file SHA-256 before sending missing parts. Compute it incrementally in a browser Web Worker with bounded memory; filename/size/mtime are not identity proof.
- **Expired part URL:** check session, request a new URL for missing parts if still valid. Never revive EXPIRED sessions. Stop issuing URLs/accepting receipts during COMPLETING; reconcile previously issued/in-flight requests if completion fails.

`Idempotency-Key` is this API's proposed convention. POST does not inherently make application mutations safe to repeat; server-side persistence/comparison implements that behavior.

The browser sends at most two part PUTs concurrently and requests URLs in small batches. Retry transport errors with bounded backoff, then expose pause/resume rather than retrying forever. During active upload, heartbeat about every 30 seconds; status polling does not renew the session. Poll visibly around every two seconds initially, slow down in hidden tabs and back off on errors. These are starting values to validate, not measurements.

## 6. Errors

Propose `application/problem+json` with standard fields and `code`, `retryable`, `request_id` extensions. `retryable` indicates conditional recovery, not unlimited automatic POST replay. Exclude internal tokens, signed URLs and stack traces from error details.

| HTTP / code | Meaning | Client action |
|---|---|---|
| `400 INVALID_REQUEST` | Missing/malformed fields/JSON | Correct request |
| `413 FILE_TOO_LARGE` | Declared/verified size exceeds limit | Choose smaller file |
| `422 INVALID_PART` | Invalid part number/size/receipt | Re-read/reconcile parts |
| `404 NOT_FOUND` | Unknown ID or already-pruned metadata | Do not blindly continue |
| `410 UPLOAD_EXPIRED` | Known expired session | Inform user; new session if uploading again |
| `409 INVALID_STATE` | Operation invalid for current state | Re-read state |
| `409 IDEMPOTENCY_CONFLICT` | Same key, different payload | Fix key handling, no unchanged retry |
| `409 VIDEO_NOT_READY` | No published output yet | Poll video; do not guess media URLs |
| `503 CAPACITY_FULL` | No new reservation or insufficient intake resources | Wait/back off; existing admissions remain tracked |
| `503 STORAGE_UNAVAILABLE` | Transient storage failure | Inspect operation state, bounded retry |

Use `Retry-After` when appropriate for temporary failure. Invalid media found asynchronously becomes FAILED video/job with a code such as `UNSUPPORTED_MEDIA`; status reads still return its resource representation.

## 7. Playback and internal boundary

Propose playback fields `video_id`, `processing_version`, `attempt_id`, `protocol`, `manifest_url`, only when READY. Add `expires_at`/renewal rules if reads use expiring URLs; delivery remains open.

Use a fixed route such as `/media/:videoId/:attemptId/*resource`. Media reads bind to the published video/attempt and persisted relative-resource allowlist, never arbitrary client-supplied storage keys. Preserve relative playlist URIs and use correct MIME/Range behavior. Stream with backpressure, bounded memory and request cancellation. Never expose source/staging keys or rewrite a signed URL after signing. A READY reference cannot lead to cleaned output. The route remains intended design, not a live endpoint.

Job claim/heartbeat, READY publication, retry and cleanup are internal operations, not browser endpoints. No user-facing deletion, source replacement or manual job retry in MVP. Do not add WebSockets/a broker solely for status updates.

## 8. Validation and next steps

- Lost creation response plus same-key replay yields one video/session/reservation.
- Part/completion response loss, reload and URL expiration recover correctly.
- GET does not renew expiration; late heartbeat cannot revive expired sessions.
- Completion returns `202` after commit and continues after tab closure/API restart.
- Failed video status remains readable; premature playback is rejected.
- Exercise actual Chrome CORS/media reads, not just SDK calls.

The API currently runs liveness/readiness and the initial upload operations above. Completion and later processing routes remain unimplemented. Complete the OpenAPI schema for each operation before building it and align statuses/errors with this document. The [implementation plan](../05-implementation/implementation-plan.md) tracks review gates.
