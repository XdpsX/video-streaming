# System Design — Initial Synthesis

**Status:** intended design, not implemented or runtime-validated. The current [stack](../04-decisions/technology-selection.md) follows ADR-013; [implementation plan](../05-implementation/implementation-plan.md) and handoff define the next execution milestones.

[Requirements](../01-context/requirements-and-constraints.md) · [Decision log](../04-decisions/technical-decisions.md) · [Vietnamese version](system-design.vi.md).

## 1. Roles

See the shared [architecture and flow diagrams](diagrams.md). The media delivery role is implemented initially inside the API, not as a fifth runtime service.

| Role | Responsibility | Current technology status |
|---|---|---|
| Web page | File selection, status and playback | HTML/CSS, TypeScript/Vite and hls.js baseline |
| Backend API | Admission, validation, coordination and status | User-selected Node.js + TypeScript + Express |
| Durable data store | Video/session/job records | PostgreSQL baseline; no second DBMS currently justified |
| Object storage | Source/output bytes | SeaweedFS selected for evaluation |
| Worker | Long-running work | Separate Node.js/TypeScript process controlling FFmpeg/ffprobe |
| Media delivery endpoint | Serve playlists/segments | Publication-checked API streaming route; pending verification |

These are logical roles, not mandatory separate services/containers. API and worker may share repository, business modules and image with separate commands. Propose a modular backend rather than separate upload/video/job microservices.

## 2. A video's journey

1. **Create session:** validate declared metadata/capacity, persist a reservation and video/session, then initiate storage multipart. Make intermediate steps recoverable; database and storage do not share a transaction.
2. **Upload:** browser sends parts directly using temporary URLs. Persist session identity and confirmed parts; reconcile storage during resume/completion. Settle file reselection/identity before implementation.
3. **Activity:** browser reports progress/heartbeat to the API, which extends only valid sessions. Verify actual parts during resume/completion. This proposed mechanism applies inactivity expiration despite direct byte transfer.
4. **Complete:** conditionally claim completion ownership, call storage complete, verify the object and atomically record video eligibility for validation plus one job in the database. Duplicate callbacks do not add jobs.
5. **Process:** worker acquires the execution slot/job, validates actual media before transcoding, fails invalid input, otherwise creates and packages suitable renditions.
6. **Publish:** write attempt-specific output, validate every required resource, then conditionally commit successful job, READY video and published output reference under current ownership.
7. **Watch:** return playback URLs only for READY videos. Media delivery must enforce published-output access or equivalent controls; hiding URLs in the UI alone does not protect partial output. Player retrieves playlists/segments and adapts quality.
8. **Cleanup:** conditionally claim cleanup ownership and recheck references/state before deletion. Sources become eligible after READY; preserve active/published output.

Content validation may run inside the asynchronous job to avoid holding the API while probing a complete file. It still precedes transcoding. Show validation progress rather than implying uploaded files are already validated.

## 3. Logical data groups

See [data and state design](data-and-states.md) for fields, guarded transitions and atomic changes. This remains a logical model without DBMS selection.

These are not a final schema or commitment to one DBMS.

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

**Proposal:** reserve a waiting-capacity token for each admitted upload. Upload reservations not yet executing plus queued jobs never exceed five. Starting a job moves it to the single execution slot and releases waiting capacity. Properly revoked expired/failed sessions release reservations.

An executing job retains its execution slot through RETRY_WAIT until another attempt or terminal completion; it does not rejoin a full five-job waiting budget. This preserves limits but makes later jobs wait during transient failures. Bounded retries/timeouts limit slot occupation; timing requires validation.

Protect reservation transfers/releases with transactions/locking or equivalent coordination. An unlocked count followed by creation is insufficient under concurrent requests. Schema/SQL remain open.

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

## 6. Open choices and next steps

- Current [technology baseline](../04-decisions/technology-selection.md): Node.js/TypeScript API/worker, Express API, PostgreSQL metadata/jobs; no second DBMS/microservices required by current needs.
- Validate storage/media/browser behavior with pinned versions.
- Choose media delivery. First evaluate a controlled read route for published output; direct readable bucket/prefix access needs staging protection. URL hiding alone is insufficient publication control.
- Finalize API/schema, media validation, heartbeat/lease/backoff timing, resource budgets and disk admission checks.
- Measure baseline before adopting numerical acceptance thresholds; performance is not demonstrated yet.

After stack synthesis, implement incrementally: upload → job → one playable output, then resume, two-level ABR, recovery and cleanup. One output is an intermediate development milestone, not a replacement for two-level ABR acceptance.
