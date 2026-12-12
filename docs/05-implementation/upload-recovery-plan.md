# Upload Recovery and Expiration Implementation Plan

> Temporary coordination. Follow [AGENTS.md](../../AGENTS.md). Earlier initialization/completion recovery and guarded expiration checks passed against local PostgreSQL/SeaweedFS and child-process restart. The latest late-artifact correction passes core/worker 25/25 and typecheck/lint; its PostgreSQL/SeaweedFS reruns await local services. The previously deferred browser acceptance remains open. Continue inline; do not stage or commit.

**Goal:** The existing worker recovers interrupted upload initialization/completion and safely expires abandoned uploads without a live API or browser.

**Architecture:** PostgreSQL owns intent, eligibility, operation leases and reservation changes. Core runs a finite reconciliation batch over narrow repository/storage ports; the worker composes adapters once and schedules batches sequentially. Reuse the existing initialization and completion algorithms instead of adding parallel implementations.

**Stack:** Existing Node.js, TypeScript, PostgreSQL, SeaweedFS and Express API. No new framework, queue, DBMS, process or dependency.

**Spec:** [Data and states](../02-design/data-and-states.md), [API contract](../02-design/api-contract.md), [system design](../02-design/system-design.md), [code organization](../02-design/code-organization.md), and the Recovery section of the [remaining upload plan](upload-implementation-plan.md).

## Starting evidence and deferred gate

- Initial upload/resume and completion have historical local integration/browser evidence. The latest cleanup regression is wired into `npm run test:upload-browser` and passed 2/2.
- The full browser suite after the path-based completion fixture correction remains unverified: PostgreSQL refused `127.0.0.1:5433`. The user explicitly deferred rerunning E2E. This permits planning; it does not turn an unrun check into a pass.
- Keep this omission visible until the combined upload/recovery acceptance run. See [current evidence](experiments/upload-completion.md#e2e-setup-cleanup-failure-path-hardening).
- At plan creation the worker is a scaffold. No recovery implementation or runtime proof is claimed here.
- Current environment check on 2026-12-10: Docker API returned permission denied; `127.0.0.1:5433` and `127.0.0.1:8334` timed out. This blocks the real revocation and restart gates. See [recovery evidence](experiments/upload-recovery.md).

## Global constraints

- Five waiting reservations, one execution slot, at most three processing attempts including the first. Recovery must not claim the execution slot or increment attempts.
- Upload inactivity: 24 hours; heartbeat about every 30 seconds; reads/recovery never extend expiration.
- Part URLs: at most 300 seconds and within remaining upload rights. URL expiry alone does not prove an already accepted PUT stopped.
- Operation leases: 120 seconds, renew about every 20 seconds; storage request limit 30 seconds and completion operation limit 10 minutes. Propagate worker cancellation through those existing bounds.
- Use database time for candidate eligibility, claims, renewals and final writes. Lease expiry does not prove the previous storage call stopped.
- No storage calls inside long SQL transactions. Every authoritative write/release requires the current operation token and valid state/lease.
- Do not expire `COMPLETING` merely because upload inactivity elapsed. Never delete a `COMPLETED`/queued-job source during expiration.
- Keep uncertain cleanup in `EXPIRING` with its reservation held. Persist recovery information in PostgreSQL; the E2E `.tmp` cleanup ledger is test tooling, not a production recovery mechanism.
- No transcoding, media validation, playback, generic cleanup, frontend redesign or terminal-source retention policy in this deliverable.

## Review focus

1. Old and replacement owners overlap: stale code must not finalize, release capacity or abort an upload attached by its replacement.
2. Storage succeeds but its response or the subsequent DB commit is lost: recover the same session/source/job.
3. Completion, heartbeat and expiration race: one guarded transition wins; a late heartbeat cannot revive an expired upload.
4. A signed or in-flight PUT survives cleanup: do not release capacity based on elapsed time or a single missing-object response.
5. Shutdown/outage occurs during storage I/O: cancel and await active work, retain durable intent, and retry with bounded scheduling.
6. Before multipart creation, initializer must renew its ownership after listing. Every EXPIRED session stays in the recovery scan, even when a replacement initializer attached an upload ID, so late artifacts can be reclaimed without reopening the released reservation.

## File map and interfaces

| Files | Responsibility |
|---|---|
| `packages/core/src/uploads.ts`, new `uploads/initialization.ts` | Move the existing initialization operation intact so API and worker share it; no forwarding layer |
| `packages/core/src/uploads/completion.ts` | Expose reconciliation of an existing intent and propagate cancellation while preserving the current HTTP entry point |
| `packages/core/src/uploads/contracts.ts`, `packages/core/src/index.ts` | Add only the recovery claims/ports and public operations needed below |
| New `packages/core/src/uploads/recovery.ts` | Candidate dispatch, finite batch and expiration orchestration |
| New `packages/db/src/upload-recovery.ts`, existing `upload-repository.ts` and `index.ts` | Conditional candidate/expiration SQL and adapter mapping |
| New `packages/db/migrations/002_upload_recovery.mjs`, if required by the storage proof | Recovery indexes and durable expiration/revocation progress; preserve upgrade/rollback safety |
| `packages/storage/src/multipart.ts` | Only storage capabilities actually required by the revocation proof; reuse existing list/abort/head/delete operations |
| `apps/worker/src/main.ts`, new `apps/worker/src/upload-recovery.ts` | One composition boundary, sequential scheduling and graceful shutdown |
| Core/DB/worker `test/upload-recovery.test.ts`, `tests/recovery/upload-restart.test.ts`, `apps/api/test/upload-process-restart.test.ts` | Behavioral/transaction checks, real SeaweedFS revocation and actual process-restart checks |
| Relevant package scripts/test tsconfigs, `compose.yaml` only if needed | Wire tests and existing worker configuration; keep host ports on loopback |

Planned core boundary: `createUploadRecoveryService({ repository, storage })` returns `reconcileBatch({ signal, batchSize }): Promise<void>`. Dependencies are composed once; helpers must not receive a generic dependency bag.

Planned repository additions: `listRecoveryCandidates(limit)` returns session IDs/states using DB time; `claimExpiration(sessionId, leaseSeconds)` returns an owned claim or null; `renewExpiration(sessionId, operationToken, leaseSeconds)` and `finalizeExpiration(sessionId, operationToken)` return guarded success. The expiration claim carries session/video IDs, deterministic source key, known multipart ID, operation token and the persisted upload-rights/revocation evidence established below. Discovery does not grant ownership.

Initialization keeps its existing named operation with an optional cancellation signal. Completion gains `reconcile(sessionId, signal)` for existing `COMPLETING` intent, separate from `complete(sessionId)` persisting a new request. Both paths share the same claim/verification/finalization implementation.

## Task 1: Prove storage revocation before defining expiration finalization

- [x] Read the current signing, multipart abort/list and lease behavior. Record the exact expiry and in-flight guarantees the current adapter actually supplies.
- [x] Add a real SeaweedFS fault check in `tests/recovery/upload-restart.test.ts`: hold an accepted PUT, abort its multipart upload, release the PUT, and retry an already issued URL around its rights deadline. Inspect multipart uploads, parts and deterministic source afterwards. Use only test-owned keys.
- [x] Show why URL expiry alone is unsafe: an already-accepted PUT completed after its presigned deadline; the abort check then demonstrated that abort rejected the held PUT and an unexpired retry. A fixed sleep or `NoSuchUpload` alone is not used as proof.
- [x] Record the result in `experiments/upload-recovery.md`. Persist `upload_rights_until` and cleanup phase; finalize only after every exact-key multipart upload and any unqueued source are reconciled and the rights deadline has elapsed.
- [x] Not applicable: configured SeaweedFS established safe revocation for the tested in-flight PUT behavior; the browser gate still keeps combined acceptance incomplete.

**Gate status:** storage proof passed on 2026-12-11; expiration implementation and guarded finalization are covered by local PostgreSQL/SeaweedFS checks. Process-restart checks pass; browser acceptance remains open.

## Task 2: Recover initialization and completion using the existing algorithms

- [x] Write checks in core/DB/API recovery tests: abandoned `CREATING`; lost create response with an existing multipart upload; `COMPLETING` after assembly but before DB finalization; live owner skipped; stale owner rejected. Assert the same session/video, one job/reservation, zero attempts and idle execution slot.
- [x] Add bounded candidate discovery using indexed DB-time eligibility for eligible `CREATING`/`COMPLETING` rows. Expired `CREATING` intent routes to expiration; claims recheck state/lease/expiry, and scans do not lock rows across storage calls.
- [x] Extract and reuse the existing initialization operation with its deterministic orphan selection/per-abort owner renewal. Expired `CREATING` cannot be claimed, renewed or attached; it routes to expiration.
- [x] Reuse completion reconciliation without creating new intent; missing parts and mismatch retain their existing guarded behavior.
- [x] Add worker cancellation to initialization/completion storage and streaming work while keeping API calls compatible; timers stop in `finally`.
- [x] Implement a finite sequential `reconcileBatch`; one session failure does not stop later candidates, and aggregate failures remain observable. No media job claims or inner retry loop.
- [x] Core regressions pass 20/20, DB suite 14/14, API recovery integration 5/5 and SeaweedFS proof 3/3. Record actual commands and remaining restart/browser limits in the [experiment](experiments/upload-recovery.md).

## Task 3: Expire abandoned uploads under owned cleanup

- [x] Add separate-connection PostgreSQL tests for heartbeat versus expiration and completion versus expiration. Assert exactly one valid winner and no reservation release by a stale owner.
- [x] Implement conditional `UPLOADING`/expired `CREATING` → `EXPIRING`, and takeover of interrupted `EXPIRING`, using the current operation lease/token. Reject terminal states and completion intent. Keep original inactivity expiry unchanged.
- [x] Persist and execute the revocation protocol proved in Task 1. Reconcile multipart uploads for the exact deterministic key, not only the attached upload ID. Renew/recheck ownership before destructive calls; no whole-bucket scans or deletion of job-owned sources.
- [x] Verify storage outage retains `EXPIRING` and its reservation, and later recovery resumes from the persisted phase. Unit and child-process tests cover interrupted abort and lease takeover.
- [x] Atomically mark session/video expired and release the matching session reservation only after revocation/deadline guards; real PostgreSQL tests cover the guarded transaction.
- [x] Run the Task 1 in-flight check. Storage outage, valid outstanding rights or an uncertain artifact prevents finalization.

## Task 4: Run recovery in the existing worker and prove restart behavior

- [x] Add a worker test script/test tsconfig integration and a standard `test:upload-recovery` command; DB package includes candidate regression. Child-process restart checks live in the API test workspace.
- [x] Replace the worker scaffold with DB/storage composition and one awaited batch loop. Poll every 5 seconds; on batch failure back off 5, 10, 20, then at most 30 seconds. Reset after success; ticks do not overlap.
- [x] Test cancellation during polling and active storage/body streaming. On SIGTERM/SIGINT stop scheduling, abort, await active work and close clients in order. The worker has no immediate `process.exit` shutdown.
- [x] Launch test-owned worker child processes against a UUID schema with no API/browser process. Kill the worker while its abort call is held at a test-local storage proxy, then start a replacement after the persisted lease is expired. Do not stop the user's running API or containers.
- [x] Prove initialization and completion finish without API/browser help; expiration resumes after interrupted cleanup. Assert one logical job, correct reservation holder, no active execution slot, zero processing attempts and rejection of stale writes. Helper invocation alone is not process-restart evidence.
- [x] Snapshot test-owned resources for cleanup. Preserve exact storage key/upload IDs in cleanup errors; never reset the application database or delete volumes.

## Verification and closure

- [x] Core/DB/API/storage/web/worker tests, build, `npm run typecheck`, SeaweedFS revocation and process-restart checks pass. Combined browser acceptance remains open. See [recovery evidence](experiments/upload-recovery.md).
- [ ] Before combined acceptance, rerun the deferred `npm run test:upload-browser` with PostgreSQL/SeaweedFS available. It must execute cleanup regressions first and pass the path-based completion fixture plus upload/resume/lifecycle cases. If blocked, leave combined acceptance incomplete and record the actual error.
- [x] Record versions, fault boundaries, restart commands/results, ownership/reservation assertions, fixture identities, cleanup and limitations in `experiments/upload-recovery.md`. Keep historical failed checks; mocks do not prove PostgreSQL locking, storage revocation or process restart.
- [ ] Update progress/runbook, paired EN/VI design documents and the affected Mermaid diagrams. Explain any new technical decision with alternatives in the ADR log; avoid a new ADR for unchanged choices.
- [ ] Stop for review before media job execution. Do not stage/commit automatically. Retire temporary plans only after useful instructions/evidence transfer and incoming links are repaired.

## Giải thích ngắn cho người học

Worker sẽ đọc các việc upload còn dang dở trong PostgreSQL, nhận quyền xử lý rồi tiếp tục công việc cũ. Nó không upload thay trình duyệt và chưa chạy FFmpeg. Với upload hết hạn, worker phải chắc chắn quyền ghi/dữ liệu cũ đã được thu hồi an toàn trước khi trả lại chỗ chờ. Nếu chưa chắc, nó giữ trạng thái để lần sau đối soát tiếp.

## Plan self-review

The tasks cover initialization, completion, expiration, stale ownership, cancellation and real restart evidence. Storage revocation is an explicit evidence gate rather than an assumed timer. Implemented code shares the existing initialization/completion paths; local storage/database and child-process restart checks pass. The previously deferred browser acceptance remains open. See the experiment report for exact commands, results and limits.
