# Data and State Design

**Status:** PostgreSQL/Knex admission, session initialization ownership, storage-verified part receipts, completion and upload recovery/expiration are implemented. Earlier PostgreSQL, SeaweedFS and child-process restart checks passed; current recovery corrections pass core/worker 25/25, typecheck and lint. PostgreSQL and SeaweedFS reruns were attempted but their local endpoints refused connections. The previously deferred Chrome acceptance remains open. Job execution and later media transitions remain unimplemented. See [database correction evidence](../05-implementation/experiments/database-admission-corrections.md), [initial upload evidence](../05-implementation/experiments/upload-initial-upload.md), [completion evidence](../05-implementation/experiments/upload-completion.md) and [recovery evidence](../05-implementation/experiments/upload-recovery.md).

[System design](system-design.md) · [Decision log](../04-decisions/technical-decisions.md) · [Vietnamese version](data-and-states.vi.md).

See the [API contract](api-contract.md) for corresponding browser/API operations.

## 1. Running example

Uploading `chuyen-di.mp4` creates video V1, upload U1 and job J1. Worker attempt A1 is interrupted; A2 succeeds. Viewers still see one video V1, publishing only A2. Retain A1 information for investigation and partial-output cleanup.

This motivates separate video/session/job/attempt records. Logical groups below do not require separate databases; the physical mapping is in the Knex migration.

## 2. Logical records

| Group | Proposed fields | Purpose |
|---|---|---|
| Video | `video_id`, `title`, `state`, `source_key`, `processing_version`, `published_attempt_id`, `published_manifest_key`, `error_code`, `created_at`, `updated_at`, `revision` | Overall state and published-output pointer |
| Upload session | `session_id`, `video_id`, `state`, `create_request_key`, `storage_upload_id`, `source_key`, `declared_size`, `part_size`, `file_identity`, `last_activity_at`, `expires_at`, `operation_token`, `operation_lease_until`, `revision` | Resume, owned completion/expiration and API recovery |
| Upload part | `session_id`, `part_number`, `etag`, `size`, `confirmed_at`, optional `checksum` | Confirmed parts, reconciled with storage on resume/complete |
| Processing job | `job_id`, `video_id`, `processing_version`, `state`, `attempt_count`, `max_attempts`, `next_attempt_at`, `current_attempt_id`, `owner_token`, `lease_until`, `last_error`, `revision` | Durable work, retry limits and write ownership |
| Processing attempt | `attempt_id`, `job_id`, `attempt_number`, `state`, `output_prefix`, `temp_location`, `started_at`, `finished_at`, `encoder_settings`, `validation_result`, `error` | Isolated execution output, experiment settings/results |
| Capacity | Five waiting tokens with `holder_type`, `holder_id`; one execution slot with `job_id` and coordination data | Concurrent admission/execution limits, not unlocked state counts |

`revision` detects stale-record updates; ownership tokens identify current authorized operations. New session source keys are deterministic from the session UUID and are committed before storage initialization. PostgreSQL/Knex admission records one capacity token in the same transaction; job claims transfer that reservation atomically. Regression and review evidence is linked above.

Client metadata is declared, not verified media information. Record actual size/duration/codecs/dimensions after inspection. Filename/size/modified-time alone do not prove identical content; do not assume ETags are content checksums.

## 3. Upload and admission defaults

These are implementation defaults, not benchmark results. Keep them aligned with the [API contract](api-contract.md) and update with measured evidence if implementation demonstrates a necessary change.

| Concern | Current rule |
|---|---|
| Input boundary | Maximum declared and assembled size is 500,000,000 bytes; maximum duration is 300 seconds. The server derives part count and verifies actual total bytes. |
| Multipart parts | Initial part size is 16 MiB (16,777,216 bytes). Verify nonfinal/final sizes and reject invalid part numbering. |
| File identity | Use full-file SHA-256. Browser hashing is incremental and off the UI thread with bounded memory; persist algorithm/digest, compare again after reselection, and stream a server-side digest after assembly before media processing. A mismatch is terminal. |
| Upload activity | Heartbeat about every 30 seconds during active upload; confirmed receipts may refresh activity, reads do not. Expire after 24 hours inactive and do not revive an expired session. |
| Part URLs | Start with a 5-minute lifetime and never outlive the session's remaining upload rights. Reconcile in-flight requests and actual storage state around completion/expiry. |
| Part receipt reconciliation | Accept a receipt only when SeaweedFS `ListParts` returns the same ETag and server-derived byte size. GET parts reconciles valid current storage ETags/sizes into PostgreSQL under a live `UPLOADING` row lock; absent or wrong-sized parts are not confirmed. Reconciliation does not extend expiration. |
| Completion ownership | Persist CREATING/COMPLETING intent before storage side effects. Acquire conditional completion ownership before authoritative final part verification. Initial operation lease: 120 seconds, renew about every 20 seconds with bounded storage timeouts. Reconcile before repeating an ambiguous complete/abort. |
| Admission | Five durable waiting reservations include active uploads and queued jobs. Transfer session → job → one execution slot transactionally; never use an unlocked count-then-insert check. Begin intake only with at least 10 GiB free disk headroom and bounded output settings; record actual disk behavior. |

## 4. Relationships and invariants

- One video has one upload session in MVP; uploading again after expiration creates a new video/session. Source replacement is excluded.
- At most one logical job per `(video_id, processing_version)`; repeated completion adds no job.
- At most three attempts per job; attempt numbers are unique per job. Increment count atomically with attempt creation and execution ownership.
- Use a separate prefix for every attempt; the video points to one validated, published attempt.
- Coordinate video/job/publication changes in one transaction or equivalent atomic mechanism. Splitting these across DBMSs requires an additional consistency design.
- Store file locations, not video bytes, in metadata records. Include algorithm alongside checksum values.
- Retain coordination metadata while storage reconciliation or cleanup remains incomplete.

### Processing, publication and cleanup defaults

- Run exactly one transcoding runner. A job has at most three execution attempts including the first. Use database time; initial job lease is 30 seconds with heartbeat about every 5 seconds. Poll/reconcile about every 5 seconds with error backoff. Retry delays start at 5 seconds, then 20 seconds. A job in `RETRY_WAIT` retains the execution slot.
- Invalid/corrupt/unsupported media, declared-versus-actual size mismatch and identity-digest mismatch are terminal. Transient network/process interruption may retry within the attempt cap. Deterministic encoder configuration errors are terminal until corrected; storage/database outages do not permit hidden retry loops.
- Normalize sample aspect ratio and display rotation before checking dimensions. Rotation must be a supported quarter-turn (or 0/180 degrees) with no contradictory display metadata. For landscape and portrait sources alike, the long edge must be at most 1920 pixels and the short edge at most 1080 pixels (including 1080×1920), without upscaling. For a source short edge ≥720, make 360p and 720p; for [360,720), make 360p only; below 360, make one source-sized, even-dimension-compatible profile with no upscale. Name portrait profiles by short edge. Accept silent input and one AAC track; reject unsupported HDR/high-bit-depth and unexpected tracks clearly.
- Local-file inspection resolves real paths, requires a regular file contained in the caller's workspace, enforces the 500,000,000-byte ceiling, and accepts the configured ISO base media brands. It limits ffprobe and FFmpeg to the `file` protocol and disables MOV external references/absolute paths. Probe metadata must have a valid object/stream shape; accept exactly one H.264 `yuv420p` video stream and at most one AAC stream. Every selected stream must produce a video frame or PCM samples, followed by a successful full decode. Enforce the 300-second cap over the common presentation timeline: determine the earliest origin from zero, container `start_time` and selected stream `start_time`; determine each endpoint from its start plus duration; and use the span through the latest container/stream endpoint. Each duration and the resulting timeline span must be positive and within the cap.
- Generate short deterministic fixtures using `scripts/generate-media-fixtures.mjs` and the pinned FFmpeg image. The matrix covers H.264/AAC, silent, portrait with rotation and non-square pixels, 480p, below 360p, unsupported container/codec/tracks, HDR, 10-bit, empty streams, corrupt video/audio payloads and duration/size boundaries. Do not commit generated binary fixtures.
- Run FFmpeg as an asynchronous child process using an argument array and no shell. Initial wall timeout is 20 minutes; cap the retained stderr tail at 64 KiB. Container/init/process-group shutdown must stop and reap old children. If termination cannot be verified after ownership loss, fail closed and do not start replacement work.
- On one Docker host, Compose starts Node directly under init after taking an exclusive lock on the shared worker volume. Each media process inherits descriptor 3. A replacement must acquire the same lock before startup even if a database lease has expired. This protects local process lifetime only. Database ownership checks still govern writes and retries.
- Write every attempt under an isolated output prefix. `READY` requires successful probe/decode validation, complete HLS VOD playlists, every referenced nonempty segment, consistent durations/codecs/profile geometry and expected audio. Persist the permitted relative resource list; atomically commit job success, published attempt and video `READY` pointer.
- Initially use H.264/AAC, HLS MPEG-TS VOD and segments/keyframes near four seconds. Starting video targets are about 800 kbps for 360p and 2.5 Mbps for 720p, with about 128 kbps AAC when audio is present; cap maxrate/buffer and CPU preset/thread use. These are starting settings, not performance measurements. Record encoder versions/settings and tune only from evidence.
- Cleanup starts as a manual CLI. Preserve source through retries and retain published output. Abandoned/failed attempt output is eligible after an initial one-hour grace only when inactive and unpublished; terminal-failure source starts with 24-hour retention. A READY source may be manually removed after validation. Recheck ownership and references before deletion; retain recovery metadata until cleanup completes.

## 5. Intended transitions

### Video

| From | To | Condition |
|---|---|---|
| UPLOADING | QUEUED | Completed source verified and unique job durably recorded |
| UPLOADING | EXPIRED | Expiration revoked session completion rights |
| UPLOADING | FAILED | Unrecoverable intake failure with recorded cause |
| QUEUED | PROCESSING | Worker claimed job/execution slot |
| PROCESSING | READY | Complete output, valid attempt/owner and publication commit |
| PROCESSING | FAILED | Invalid input, nonretryable failure or exhausted attempts |

QUEUED does not imply content validation. PROCESSING includes validation, encoding, output transfer and retry waiting; expose a detailed stage. READY/FAILED/EXPIRED are terminal in MVP; no manual retry bypasses attempt limits.

### Upload session

| From | To | Actor / condition |
|---|---|---|
| CREATING | UPLOADING | API/recovery attached the storage upload ID |
| CREATING | FAILED | Initialization recovery exhausted; handle orphaned artifacts before fully releasing reservation |
| UPLOADING | COMPLETING | API conditionally owns completion while session valid; verify final parts under this ownership before storage complete |
| UPLOADING | EXPIRING | Cleanup conditionally owns expiration, no completion owner |
| COMPLETING | COMPLETED | Verified object; commit session with QUEUED video and job |
| COMPLETING | UPLOADING | Verified completion did not occur, multipart remains usable, missing parts need uploading; no arbitrary expiry reset |
| COMPLETING | FAILED | Confirmed unrecoverable/terminal failure, retaining cleanup evidence |
| EXPIRING | EXPIRED | Multipart/artifact revocation complete and reservation released |

COMPLETING/EXPIRING are recoverable persisted states. After process failure, recovery acquires new ownership after lease expiration. Before an initializer creates a multipart upload, it renews its lease so an initializer that lost ownership during storage listing cannot create after expiration claims the session. For expiration, persist the maximum deadline of issued part URLs in `upload_rights_until`, bounded by session expiry. Reconcile and abort every multipart upload for the exact source key, then verify/delete an unqueued assembled source through the persisted `ABORTING_UPLOADS` → `UPLOADS_REVOKED` → `SOURCE_CLEANED` phases. Keep `EXPIRING` and its reservation until the URL-rights deadline has passed; only then atomically mark session/video EXPIRED and release the matching reservation. Every `EXPIRED` session remains eligible for a lightweight multipart sweep, including sessions with an attached storage upload ID: cleanup lists the exact key and aborts both listed uploads and the persisted ID, so a stale initializer cannot hide its late artifact behind a replacement upload ID. This never changes the released reservation. A storage error, remaining upload, uncertain object or lost token keeps cleanup recoverable. Do not abort COMPLETING based only on last upload inactivity.

Heartbeat/part reports extend only still-valid UPLOADING sessions under an atomic condition. Late heartbeat cannot revive expired sessions. Temporary URLs must not outlive remaining upload rights; cleanup must reconcile requests already in flight.

### Jobs and attempts

The runner persists every MediaInspectionError code unchanged. MEDIA_TIMEOUT, MEDIA_TOOL_SIGNAL and MEDIA_CANCELLED may retry. Other media errors, including unavailable tools and malformed tool output, are terminal until their cause is corrected. Workspace cleanup failure is reported separately with its path. It preserves an existing processing error and its classification. If cleanup is the only failure, the runner reports that failure through the interruption/retry path.

The test-invoked worker runner checks completed-upload size and SHA-256 while streaming the source into a private attempt directory. Inspection and the encoder callback run under heartbeat ownership. The callback must finish child cleanup before settling. The runner removes only its directory and retains the source. Integrity/input errors are terminal. The default upload-recovery worker does not yet call this runner.

The runner reports processing failures with `ProcessingFailureOutcomeError`, carrying the original processing error, job/attempt IDs, failure code and transition disposition. `FAILED` and `RETRY_WAIT` mean the guarded database transition was confirmed; `NOT_APPLIED` means the ownership-guarded operation returned no transition. If recording throws, the runner reconciles by attempt ID. A matching persisted state/error code is reported as confirmed; otherwise the disposition is `UNCERTAIN`, with the recording error, snapshot and any reconciliation error retained. An uncertain result never releases the slot or starts more work. Reconcile the same attempt before deciding what happened.

PostgreSQL serializes processing transitions on slot 1, then locks the job and its current attempt. Renewal and failure require matching identities, RUNNING states and live deadlines. The slot copies the job deadline without a JavaScript timestamp conversion. RETRY_WAIT clears ownership on the job but retains the old slot token as a reservation only. Expired execution is recorded as ABANDONED after the caller verifies termination. Retry requires the stopped attempt ID and a due schedule. Allocate an attempt UUID before claiming so a lost response can be reconciled by reading that UUID and renewing before work. These operations and the heartbeat helper are available independently of the upload recovery loop.

| From | To | Condition |
|---|---|---|
| QUEUED | RUNNING | Acquire execution slot; create attempt/token and increment attempt count |
| RUNNING | SUCCEEDED | Valid output/current ownership; commit with READY/publication |
| RUNNING | RETRY_WAIT | Retryable failure/lost worker with attempts remaining; invalidate old attempt and retain execution slot |
| RETRY_WAIT | RUNNING | Due for retry, previous process stopped; create new attempt/token and increment count |
| RUNNING | FAILED | Nonretryable/exhausted failure; close attempt and release slot |
| RETRY_WAIT | FAILED | Recovery confirms inability to continue; record cause/release slot |

The physical attempt states are `RUNNING`, `RETRY_WAIT`, `SUCCEEDED`, `FAILED` and `ABANDONED`. Publication is represented by `videos.published_attempt_id` referencing a successful attempt, committed with video `READY`; it is not an additional attempt state. Ownership transfer prevents a stale worker from changing state or publishing.

Lease expiration does not establish process death. Local process/container/subprocess control must stop old execution before replacement. RETRY_WAIT does not release its execution slot to another job.

## 6. Changes that must be coordinated atomically

| Operation | Atomic coordination changes | External storage work |
|---|---|---|
| Create session | Waiting token + video/session + request key | Initiate multipart after intent commit; recover the gap |
| Complete | COMPLETED session + QUEUED video + unique job + token holder transfer | Verify object before commit; no long transaction across calls |
| Start job | Waiting-token/execution-slot transfer + RUNNING job + new attempt/owner | Download/validate/encode after commit |
| Succeed | SUCCEEDED job + successful attempt + READY/output pointer + slot release | Write/validate all output before commit |
| Retry | End/invalidate old attempt + RETRY_WAIT/schedule + retain slot | Stop old subprocess; clean inactive output later |
| Terminal failure | FAILED job/video + closed attempt + slot release | Retain/clean source/output according to remaining recovery needs |

Responses may be lost after successful execution. `create_request_key` rediscovers session creation results; session/job IDs and uniqueness make completion repeatable. Filenames are not idempotency keys.

Cleanup needs progress records/fields and conditional ownership; file deletion cannot share a database transaction. Physical storage remains open. Mark/lock cleanup eligibility to prevent concurrent publication, and verify attempt inactivity plus absence of publication references before deleting.

## 7. Required validation

- Replaying creation/completion with the same request key creates no duplicate logical session/job.
- Completion/expiration races have one owner; recovery survives failure between systems.
- Claim/count updates are atomic; competing workers cannot exceed three attempts.
- Stale tokens cannot change state or publish after ownership loss.
- RETRY_WAIT retains its slot; restart/failure/expiration leak no reservations.
- READY never points to missing media, deleted attempts or stale output.

Browser resume, upload completion and worker recovery/expiration implement the stated transitions. PostgreSQL race tests, SeaweedFS URL/abort checks and child-process recovery tests pass for the configured local services. The previously deferred browser suite remains pending. Job execution and media transitions remain unimplemented. The processing limits above are initial defaults pending integration and real-media verification.
