# System Design — Initial Synthesis

**Status:** Express runs liveness/readiness, upload coordination, completion and minimal video-status routes. PostgreSQL admission, receipt reconciliation and the SeaweedFS multipart adapter have real-service evidence. Completion code persists ownership, hashes the assembled source and atomically queues one job. The worker now discovers eligible `CREATING`/`COMPLETING` sessions and reuses those same initialization/completion operations; unit coverage passes, while PostgreSQL/SeaweedFS and process-restart recovery are not yet verified. Safe expiration is intentionally withheld pending real storage revocation evidence. Job execution, playback and publication remain unimplemented. See [progress](../05-implementation/progress.md), [recovery evidence](../05-implementation/experiments/upload-recovery.md), [completion evidence](../05-implementation/experiments/upload-completion.md), [storage evidence](../05-implementation/experiments/local-runtime-and-storage.md), [database correction evidence](../05-implementation/experiments/database-admission-corrections.md), [initial upload evidence](../05-implementation/experiments/upload-initial-upload.md) and [resume evidence](../05-implementation/experiments/upload-resume.md).

[Requirements](../01-context/requirements-and-constraints.md) · [Decision log](../04-decisions/technical-decisions.md) · [Vietnamese version](system-design.vi.md).

## 1. Roles

See the shared [architecture and flow diagrams](diagrams.md). Media delivery is planned inside the API, not as a fifth runtime service.

| Role | Responsibility | Current technology status |
|---|---|---|
| Web page | Upload, resume, completion and status UI | React + TypeScript + Vite hashes in a Web Worker, restores the saved session after reload, reconciles ambiguous part PUTs, rechecks file identity and confirmed parts before completion, then polls persisted state |
| Backend API | HTTP coordination, validation, status and published-media reads | Node.js + TypeScript + Express includes source completion and a minimal video-status read; media delivery is not implemented |
| Durable data store | Video/session/job records | PostgreSQL 18.6 and Knex admission, completion ownership, atomic queue admission and receipt code exist; job execution is not implemented |
| Object storage | Source/output bytes | SeaweedFS 4.55 S3 adapter supports multipart initiation, part validation/listing, signing and source streaming; initial browser upload passed CORS/ETag and receipt checks |
| Worker | Long-running work | Separate Node.js/TypeScript process recovers eligible upload initialization/completion intents in sequential bounded batches; expiration, job claiming and FFmpeg/ffprobe are not implemented or service-verified |
| Media delivery endpoint | Serve playlists/segments | Intended publication-checked API streaming route; not implemented or verified |

These are logical responsibilities, not a request for extra services. The API and worker are separate processes/entrypoints in the same repository; they can share modules and a container image with different commands. They share the machine's CPU and RAM. Separate processes make restart/recovery and responsibility boundaries easier to exercise, but require durable ownership and process supervision. Do not split upload/video/job into microservices.

### Planned frontend boundaries

Use React components to render screens and current state. The upload module uses bounded retries and at most two concurrent part PUTs; it calculates full-file identity incrementally in a browser Web Worker with bounded memory. On reload, the user reselects the file; the client restores the saved title and request key, verifies full-file SHA-256, checks durable session state and actual storage parts, then sends only missing parts. File modification time is metadata, not content identity. After an ambiguous PUT failure, the client settles sibling requests and reconciles actual storage before retrying; a valid stored part is reported without retransmission. A player module remains later work. This browser Web Worker is neither the backend media worker nor a Node.js `worker_threads` process.

## 2. A video's journey

1. **Create session:** validate declared metadata/capacity, persist a reservation and video/session, then initiate storage multipart. Make intermediate steps recoverable; database and storage do not share a transaction.
2. **Upload:** browser sends parts directly using temporary URLs. Persist session identity and confirmed parts; reconcile storage during resume/completion. On reload, reselect the file if needed and compare full-file SHA-256 before resuming.
3. **Activity:** browser reports progress/heartbeat to the API, which extends only valid sessions. Verify actual parts during resume/completion. This proposed mechanism applies inactivity expiration despite direct byte transfer.
4. **Complete:** conditionally claim completion ownership, call storage complete, verify the object and atomically record video eligibility for validation plus one job in the database. Duplicate callbacks do not add jobs.
5. **Process:** worker acquires the execution slot/job, validates actual media before transcoding, fails invalid input, otherwise creates and packages suitable renditions.
6. **Publish:** write attempt-specific output, validate every required resource, then conditionally commit successful job, READY video and published output reference under current ownership.
7. **Watch:** return playback URLs only for READY videos. Media delivery must enforce published-output access or equivalent controls; hiding URLs in the UI alone does not protect partial output. Player retrieves playlists/segments and adapts quality.
8. **Cleanup:** conditionally claim cleanup ownership and recheck references/state before deletion. Sources become eligible after READY; preserve active/published output.

Content validation may run inside the asynchronous job to avoid holding the API while probing a complete file. It still precedes transcoding. Show validation progress rather than implying uploaded files are already validated.

## 3. Logical data groups

See [data and state design](data-and-states.md) for fields, guarded transitions and atomic changes. The PostgreSQL/Knex migration is the current physical baseline; admission/claim and rollback corrections passed isolated regression tests and independent review. See [correction evidence](../05-implementation/experiments/database-admission-corrections.md).

The table below explains responsibilities; physical table/constraint details are in the migration and data model.

| Group | Main data | Purpose |
|---|---|---|
| Video | ID, name, state, errors, source, published output | Status/listing and playback |
| Upload session | Session/video/storage upload IDs, size, file identity, activity, parts/ETags, state | Resume, completion and expiration |
| Job | ID, video/processing version, state, attempts, retry schedule, owner token, lease, error | Execution and recovery |
| Attempt | Attempt ID, temp directory/output prefix, times, settings and results | Output isolation, investigation and measurement |
| Capacity | Upload/job reservations and global execution slot | Safe concurrent admission |

Store metadata/file locations in the data store and video bytes in object storage. Add a cache, search engine or another DBMS only for a concrete need; none is currently required.

## 4. Proposed states

Keep video, upload and job states separate rather than forcing all lifecycle events into one column.

| Entity | Main path and exceptions |
|---|---|
| Video | UPLOADING → QUEUED → PROCESSING → READY; FAILED or EXPIRED |
| Upload | CREATING → UPLOADING → COMPLETING → COMPLETED; EXPIRING → EXPIRED or FAILED |
| Job | QUEUED → RUNNING → SUCCEEDED; RETRY_WAIT → RUNNING or FAILED |

Video PROCESSING includes validation and retry waiting for an already started job; expose detailed stage information. These draft state machines require transition/race validation before coding.

### Five waiting jobs and one execution slot

**Design:** reserve a waiting-capacity token for each admitted upload. Upload reservations not yet executing plus queued jobs never exceed five. Starting a job transfers its reservation to the single execution slot. Expired/failed sessions release reservations only through guarded state transitions. The implementation rejects claims without exactly one waiting reservation and passes isolated migration up/rollback/up checks; these corrections also passed independent review. See [correction evidence](../05-implementation/experiments/database-admission-corrections.md).

An executing job retains its execution slot through RETRY_WAIT until another attempt or terminal completion; it does not rejoin a full five-job waiting budget. This preserves limits but makes later jobs wait during transient failures. Bounded retries/timeouts limit slot occupation; timing requires validation.

Protect reservation transfers/releases with transactions/locking or equivalent coordination. An unlocked count followed by creation is insufficient under concurrent requests. A PostgreSQL/Knex physical schema exists with regression fixes for missing-reservation claims and migration rollback.

## 5. Failure and recovery

| Failure | Proposed response |
|---|---|
| Upload interruption | Rediscover the session, reconcile parts and resume within expiration |
| API failure between session/multipart creation | Reconcile CREATING with storage; recover or remove orphaned uploads using dedicated IDs/prefixes without accumulating untracked uploads |
| Storage complete before database commit | Recover COMPLETING by checking the object, then idempotently record completion/job without requiring client return |
| Worker termination/database disconnect | Lease/heartbeat detects lost ownership; manage/stop old transcoding processes before replacement execution in the local model |
| Output written before READY commit | Keep it unpublished; recover/reprocess under a new attempt and clean unreferenced output |
| Stale worker returns | Old owner token cannot publish or override newer state |
| Completion races with cleanup | Conditional state transition determines ownership, preventing concurrent complete/abort |
| Cleanup interrupted | Persist progress for retry; delete idempotently and retain coordination metadata until data work finishes |

Reconciliation is a lightweight periodic application/worker task, not automatically another service. Recover intermediate states with ownership/leases, bounded retries and diagnostic errors. Do not hold long database transactions across storage calls.

## 6. Remaining design and verification work

- Current [technology baseline](../04-decisions/technology-selection.md): Node.js/TypeScript API/worker, Express API, PostgreSQL metadata/jobs; no second DBMS/microservices required by current needs.
- The claim, migration-rollback and resume corrections passed independent review. Initial upload, reload/resume and completion have real local browser/integration evidence; see [completion acceptance](../05-implementation/experiments/upload-completion.md#chrome-completion-acceptance-and-test-isolation). Upload recovery code exists for `CREATING` and `COMPLETING`, but still needs PostgreSQL/storage and process-restart acceptance. Expiration remains blocked until storage revocation is proven.
- Recorded browser checks verified storage multipart, CORS/ETag, signature/expiry rejection, restart persistence, resume after reload and completion to one queued job. The resume test injects an expired-URL response at the browser boundary; it does not prove SeaweedFS expiry handling for that flow. Resource measurements and media behavior remain unverified.
- Implement and verify the selected publication-checked API streaming route for published output. A directly readable bucket/prefix requires separate staging protection; hiding a URL alone is insufficient.
- Complete the OpenAPI contract before implementing each route; test the initial media/worker timing defaults and disk admission limits against real fixtures/resources.
- Measure baseline before adopting numerical acceptance thresholds; performance is not demonstrated yet.

After stack synthesis, implement incrementally: upload → job → one playable output, then resume, two-level ABR, recovery and cleanup. One output is an intermediate development milestone, not a replacement for two-level ABR acceptance.
