# Data and State Design

**Status:** the logical model now has a PostgreSQL/Knex physical baseline in `packages/db/migrations/001_initial_schema.mjs`. M1 validates creation idempotency, five durable waiting reservations, and one execution slot against PostgreSQL 18.6; HTTP routes and later lifecycle transitions remain unimplemented. See [M1 evidence](../05-implementation/experiments/m1-database.md).

[System design](system-design.md) · [Decision log](../04-decisions/technical-decisions.md) · [Vietnamese version](data-and-states.vi.md).

See the [API contract](api-contract.md) for corresponding browser/API operations.

## 1. Running example

Uploading `chuyen-di.mp4` creates video V1, upload U1 and job J1. Worker attempt A1 is interrupted; A2 succeeds. Viewers still see one video V1, publishing only A2. Retain A1 information for investigation and partial-output cleanup.

This motivates separate video/session/job/attempt records. Logical groups below do not require separate tables or databases; physical mapping follows technology selection.

## 2. Logical records

| Group | Proposed fields | Purpose |
|---|---|---|
| Video | `video_id`, `title`, `state`, `source_key`, `processing_version`, `published_attempt_id`, `published_manifest_key`, `error_code`, `created_at`, `updated_at`, `revision` | Overall state and published-output pointer |
| Upload session | `session_id`, `video_id`, `state`, `create_request_key`, `storage_upload_id`, `source_key`, `declared_size`, `part_size`, `file_identity`, `last_activity_at`, `expires_at`, `operation_token`, `operation_lease_until`, `revision` | Resume, owned completion/expiration and API recovery |
| Upload part | `session_id`, `part_number`, `etag`, `size`, `confirmed_at`, optional `checksum` | Confirmed parts, reconciled with storage on resume/complete |
| Processing job | `job_id`, `video_id`, `processing_version`, `state`, `attempt_count`, `max_attempts`, `next_attempt_at`, `current_attempt_id`, `owner_token`, `lease_until`, `last_error`, `revision` | Durable work, retry limits and write ownership |
| Processing attempt | `attempt_id`, `job_id`, `attempt_number`, `state`, `output_prefix`, `temp_location`, `started_at`, `finished_at`, `encoder_settings`, `validation_result`, `error` | Isolated execution output, experiment settings/results |
| Capacity | Five waiting tokens with `holder_type`, `holder_id`; one execution slot with `job_id` and coordination data | Concurrent admission/execution limits, not unlocked state counts |

`revision` detects stale-record updates; ownership tokens identify current authorized operations. Locking/conditional-update implementation follows schema decisions.

Client metadata is declared, not verified media information. Record actual size/duration/codecs/dimensions after inspection. Define strong enough file identity before implementation; filename/size/modified-time alone do not prove identical content. Do not assume ETags are content checksums.

## 3. Relationships and invariants

- One video has one upload session in MVP; uploading again after expiration creates a new video/session. Source replacement is excluded.
- At most one logical job per `(video_id, processing_version)`; repeated completion adds no job.
- At most three attempts per job; attempt numbers are unique per job. Increment count atomically with attempt creation and execution ownership.
- Use a separate prefix for every attempt; the video points to one validated, published attempt.
- Coordinate video/job/publication changes in one transaction or equivalent atomic mechanism. Splitting these across DBMSs requires an additional consistency design.
- Store file locations, not video bytes, in metadata records. Include algorithm alongside checksum values.
- Retain coordination metadata while storage reconciliation or cleanup remains incomplete.

## 4. Proposed transitions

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

COMPLETING/EXPIRING are recoverable persisted states. After process failure, recovery acquires new ownership after lease expiration. Expiration alone does not prove old storage calls stopped; reconcile before conflicting operations. Do not abort COMPLETING based only on last upload inactivity.

Heartbeat/part reports extend only still-valid UPLOADING sessions under an atomic condition. Late heartbeat cannot revive expired sessions. Temporary URLs must not outlive remaining upload rights; cleanup must reconcile requests already in flight.

### Jobs and attempts

| From | To | Condition |
|---|---|---|
| QUEUED | RUNNING | Acquire execution slot; create attempt/token and increment attempt count |
| RUNNING | SUCCEEDED | Valid output/current ownership; commit with READY/publication |
| RUNNING | RETRY_WAIT | Retryable failure/lost worker with attempts remaining; invalidate old attempt and retain execution slot |
| RETRY_WAIT | RUNNING | Due for retry, previous process stopped; create new attempt/token and increment count |
| RUNNING | FAILED | Nonretryable/exhausted failure; close attempt and release slot |
| RETRY_WAIT | FAILED | Recovery confirms inability to continue; record cause/release slot |

Minimal attempt states: RUNNING, STAGED (written/validated but unpublished), PUBLISHED, FAILED, ABANDONED. PUBLISHED is committed with video publication. Ownership transfer prevents staging/publication with stale tokens.

Lease expiration does not establish process death. Local process/container/subprocess control must stop old execution before replacement. RETRY_WAIT does not release its execution slot to another job.

## 5. Changes that must be coordinated atomically

| Operation | Atomic coordination changes | External storage work |
|---|---|---|
| Create session | Waiting token + video/session + request key | Initiate multipart after intent commit; recover the gap |
| Complete | COMPLETED session + QUEUED video + unique job + token holder transfer | Verify object before commit; no long transaction across calls |
| Start job | Waiting-token/execution-slot transfer + RUNNING job + new attempt/owner | Download/validate/encode after commit |
| Succeed | SUCCEEDED job + PUBLISHED attempt + READY/output pointer + slot release | Write/validate all output before commit |
| Retry | End/invalidate old attempt + RETRY_WAIT/schedule + retain slot | Stop old subprocess; clean inactive output later |
| Terminal failure | FAILED job/video + closed attempt + slot release | Retain/clean source/output according to remaining recovery needs |

Responses may be lost after successful execution. `create_request_key` rediscovers session creation results; session/job IDs and uniqueness make completion repeatable. Filenames are not idempotency keys.

Cleanup needs progress records/fields and conditional ownership; file deletion cannot share a database transaction. Physical storage remains open. Mark/lock cleanup eligibility to prevent concurrent publication, and verify attempt inactivity plus absence of publication references before deleting.

## 6. Required validation

- Replaying creation/completion with the same request key creates no duplicate logical session/job.
- Completion/expiration races have one owner; recovery survives failure between systems.
- Claim/count updates are atomic; competing workers cannot exceed three attempts.
- Stale tokens cannot change state or publish after ownership loss.
- RETRY_WAIT retains its slot; restart/failure/expiration leak no reservations.
- READY never points to missing media, deleted attempts or stale output.

Heartbeat/lease/backoff values, file identity and physical schema remain to be resolved with technology and experiments. Next define the API contract: browser operations, status/errors and repeat calls after interruption.
