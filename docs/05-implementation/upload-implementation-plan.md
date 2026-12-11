# Upload Completion and Recovery Implementation Plan

[Vietnamese version](upload-implementation-plan.vi.md). Temporary coordination; both versions have the same scope and gates.

> For the implementation session: use `superpowers:executing-plans` when available and execute one deliverable at a time. Do not spawn additional agents, stage or commit. Follow [AGENTS.md](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session).

**Goal:** Assemble and verify the uploaded source, create exactly one durable processing job, and subsequently recover interrupted uploads without a browser or live API.

**Architecture:** API persists intent; shared core operations coordinate storage through core-owned ports. DB adapters own guarded atomic transitions. The existing separate worker process later drives bounded reconciliation. React shows persisted state; Express serves its static build.

**Tech stack:** Existing pinned Node.js + TypeScript + Express, React/Vite, Knex/PostgreSQL and SeaweedFS/S3. No new framework, DBMS, broker or dependency is required by this plan.

**Spec:** [Requirements](../01-context/requirements-and-constraints.md), [API](../02-design/api-contract.md), [data/states](../02-design/data-and-states.md), [system design](../02-design/system-design.md), [conventions](../02-design/code-organization.md), [shared diagrams](../02-design/diagrams.md).

## Resume from evidence

Initial upload and resume are accepted within their recorded limits: [initial upload](experiments/upload-initial-review.md), [resume](experiments/upload-resume-review.md), [browser/backend corrections](experiments/code-quality.md). Their old task checklists are superseded by these results, not outstanding assignments. Existing initialization, part-transfer and cancellation regressions must remain passing. Completion/recovery have not been implemented or verified.

| Order | Deliverable | Review gate |
|---|---|---|
| First | Completion: persisted intent, verified object, one queued job, browser state | Stop after real integration/browser checks; automatic process-death recovery remains incomplete |
| After completion review | Recovery: worker reconciliation, takeover, expiration and restart evidence | Stop before job execution/media processing; only then accept the complete upload lifecycle |

Out of scope: FFmpeg/ffprobe, media codec/duration validation, transcoding, playback, full video listing, authentication, global/manual cleanup and cloud deployment. QUEUED proves byte identity and durable job creation, not playable/valid media. Never mark READY or create processing attempts here.

## Global constraints

- Five waiting reservations include active sessions and queued jobs; one execution slot stays idle here. Maximum three processing attempts is unchanged; this deliverable creates zero.
- Maximum source size 500,000,000 bytes; parts 16,777,216 bytes, at most two concurrent browser PUTs. Verify individual/total sizes and full SHA-256 by streaming, without buffering the whole source.
- UPLOADING inactivity expiry is 24 hours; heartbeat about 30 seconds, reads do not renew. Signed URLs last at most 300 seconds and cannot exceed session rights. No late heartbeat may revive expiration.
- Persist CREATING/COMPLETING intent before storage effects. Use DB time, conditional ownership tokens and 120-second operation leases, renewed about every 20 seconds. Storage calls run outside SQL transactions with bounded timeouts; include streamed body consumption in cancellation/timeout control.
- Lease expiry does not prove an earlier storage call has stopped. Reconcile actual storage and in-flight operations before conflicting complete/abort/delete actions. Every post-storage write verifies current state/token.
- Core returns typed domain records, never HTTP status codes/URLs or Knex/S3 types. API maps domain results to HTTP DTOs. DB owns one-connection transactions including reservation transfer; bootstrap injects adapters without workspace cycles.
- Services bind loopback. Preserve application data, existing files and Git index; tests use UUID-isolated PostgreSQL schemas/storage prefixes and clean only their own resources. No volume deletion or unrelated process termination.
- Keep EN/VI designs consistent and shared diagrams current when behavior changes. No issue/milestone/model names in durable code/docs. Temporary plans are not automatic commit targets.

## Review focus

1. Repeated/concurrent complete requests and lost HTTP responses: one intent/job, same session, unchanged reservation count (Completion).
2. Old part URLs/PUTs in flight, missing or changed parts: final verification uses storage under ownership; partial upload must not become QUEUED (Completion).
3. Storage completion succeeds but response/DB finalize fails: reconcile deterministic source, size and digest rather than blind completion or arbitrary HEAD success (Completion; process-restart proof in Recovery).
4. Ownership loss during streaming or finalization: old owner cannot commit, clear another owner's state or release its reservation (Completion and Recovery).
5. Expiration races, API death and worker restart: no revival, lost reservation or deletion of a completed/job source; recovery needs no tab/API (Recovery).

## Files and contracts

Paths below describe intended edits; inspect existing exports before extending them. Reuse working adapters rather than reconstructing the initial upload stack.

| Paths | Responsibility |
|---|---|
| `packages/core/src/uploads/contracts.ts`, `errors.ts`, `packages/core/src/index.ts` | Narrow completion/recovery ports, closed states/results, domain error codes and public exports |
| `packages/core/src/uploads/completion.ts` (new) | Own one completion operation, verify part geometry and streamed source identity, reconcile uncertain storage outcome |
| `packages/db/src/upload-completion.ts` (new), `upload-repository.ts`, `index.ts` | Claim/renew ownership, guarded rollback/failure and atomic session/video/job/reservation finalization |
| `packages/storage/src/multipart.ts` | Reuse existing completeMultipart/headSource/readSource/abortMultipart; extend only for a demonstrated missing capability |
| `apps/api/src/routes/uploads.ts`, `middleware/problems.ts`, `app.ts`, `apps/api/openapi.yaml` | Complete/status HTTP contract, presentation and domain error mapping |
| `apps/web/src/upload/api.ts`, `contracts.ts`, `controller.ts`, `useUpload.ts`, `apps/web/src/App.tsx` | Validated completion requests/results, bounded polling, cancellation and visible persisted status |
| `packages/core/src/uploads/recovery.ts` (new), `packages/db/src/upload-recovery.ts` (new) | Finite candidate batches, owner-checked reconciliation and expiration |
| `apps/worker/src/main.ts`, `upload-recovery.ts` (new), workspace manifests/TS configs | Worker composition root, sequential recovery loop, shutdown and acyclic references |
| `apps/api/test/upload-completion.test.ts`, `upload-recovery.test.ts` (new), `packages/db/test/upload-completion.test.ts` (new) | Real PostgreSQL/storage HTTP and fault checks; API test harness may import concrete adapters, core stays independent |
| `apps/web/test/api.test.ts`, `upload-controller.test.ts`, `tests/e2e/upload-completion.test.ts` (new) | Runtime response validation, polling/cancellation, real Chrome completion |

Planned application entrypoints in core:

- `requestUploadCompletion(dependencies: CompletionDependencies, sessionId: string): Promise<UploadSessionDetails>`: persist/reuse intent; return typed state after commit. API alone chooses 202 pending or 200 completed and builds links.
- `reconcileUploadCompletion(dependencies: CompletionDependencies, sessionId: string, signal: AbortSignal): Promise<void>`: claim/renew operation ownership, reconcile/verify source, invoke atomic repository finalization. A direct integration harness can invoke it before worker wiring.
- `reconcileUploads(dependencies: RecoveryDependencies, options: { signal: AbortSignal; batchSize: number }): Promise<void>`: one finite batch; no hidden endless loop. RecoveryDependencies includes the completion capabilities required for reuse.

Extend the existing repository with business-atomic claim/renew/finalize operations and typed claim/source records. A finalize call receives session ID, current operation token and verified source evidence; it opens its transaction inside the DB adapter. Never pass a Knex transaction into core. Reuse `UploadSessionDetails` and the established adapters; define capability types in core, not in HTTP routes.

## Completion - implement next, then stop for review

- [ ] **Write failing behavioral checks first.** In isolated real PostgreSQL/SeaweedFS tests, assert: duplicate/concurrent complete yields one logical job; expired session cannot start completion; missing/wrong-sized parts never yield QUEUED; digest mismatch is terminal; forced finalize failure leaves recoverable COMPLETING; stale token finalization changes nothing. First run `npm run test --workspace apps/api` and `npm run test --workspace packages/db`; record actual assertion failures, not only missing infrastructure/import errors.
- [ ] **Define HTTP behavior before the route.** Complete OpenAPI and EN/VI contract for complete and the minimal video-status read used by the UI. Return 202 only after persisted intent, 200 when completed, and existing domain errors via API mapping. Do not return operation tokens or credentials. No full video listing.
- [ ] **Implement persistence ownership.** Claim unexpired UPLOADING -> COMPLETING atomically before final ListParts; repeats observe the existing intent. Renew and guard every transition by state/token/DB-time lease. Finalize COMPLETED session + QUEUED video + unique `(video_id, processing_version)` job + reservation session -> job in one transaction, rolling back every related change on invariant failure.
- [ ] **Implement shared completion orchestration.** Verify current actual parts/geometry, complete outside SQL transaction, then HEAD and stream/hash the deterministic source before finalization. Missing parts may return to UPLOADING only after confirming no completion occurred and multipart remains usable; preserve original expiry. For lost storage response or NoSuchUpload, inspect existing source and persisted session identity before deciding; source-key association, size and digest must match. Do not assume metadata exists unless initialization actually writes it. Ambiguous transport outcomes remain recoverable, not terminal failures.
- [ ] **Exercise storage and ownership failures.** Inject successful storage complete with response lost, DB failure after assembly, lease loss during source streaming, and an old signed part PUT racing completion. Reinvoke the shared reconciler through the test harness and prove one job, transferred reservation, idle slot, zero attempts. Assert size/digest mismatch never queues; retain failure/cleanup evidence without deleting ambiguous artifacts or freeing their reservation prematurely.
- [ ] **Connect browser completion and polling.** Only offer completion after all parts are confirmed. Persist identity/session; repeated action/reload observes the same intent. Validate responses from unknown, show COMPLETING/QUEUED/terminal error; poll with bounded backoff, abort on pause/unmount and settle active work before restart. Preserve the existing hashing, two-PUT limit and lost-response regressions. If the worker is not wired yet, explicitly show/record pending completion rather than claim autonomous recovery.
- [ ] **Verify and record this gate.** Run all commands below and real Chrome with at least three parts through the actual app completion path. The API may start bounded shared reconciliation after intent commit; persisted intent survives its loss, but restart automation belongs to Recovery. Compare assembled SHA-256 with source; count exactly one job/reservation owner and zero attempts. Record actual results in `experiments/upload-completion.md`, update progress/runbook and affected design pairs/diagrams. **STOP for review.** Process death and automatic takeover remain incomplete at this gate.

## Recovery - only after completion review

- [ ] **Write failing recovery checks first.** Use real PostgreSQL/SeaweedFS: restart after intent commit; restart after storage complete before finalize; stale owner after takeover; simultaneous completion/expiry; expired initialization; interrupted expiration; late heartbeat. Record deterministic injection points and actual failures with `npm run test --workspace apps/api` and `npm run test --workspace packages/db` before implementing recovery.
- [ ] **Implement one bounded reconciliation batch.** Discover CREATING/COMPLETING plus due UPLOADING/EXPIRING candidates using DB time and indexed bounded queries. Claim each conditionally; skip live owners. Reuse accepted initialization and completion logic. Initialization orphan handling must retain existing per-abort ownership renewal. Do not create new sessions/jobs to recover an existing intent.
- [ ] **Implement expiration safely.** Own UPLOADING -> EXPIRING atomically against completion/heartbeat; never expire COMPLETING solely from upload inactivity. Reconcile outstanding signed/in-flight requests and artifacts, persist cleanup progress, and finish EXPIRED + reservation release only after revocation is verified. A still-valid signed URL can recreate an aborted artifact: defer/reconcile across its remaining rights before releasing capacity. Never delete a completed/job source. Keep uncertain cleanup recoverable and retain its token; broader terminal-source retention/manual cleanup remains later work.
- [ ] **Wire the existing worker process.** Construct DB/storage adapters at bootstrap and call finite batches sequentially about every 5 seconds with bounded error backoff. Honor cancellation, bound storage calls/body reads, cancel and await active work on SIGTERM/SIGINT before closing clients. No overlapping loop ticks, in-memory-only work queue, transcoding claim or process.exit that skips cleanup.
- [ ] **Prove restart behavior.** Close the tab, stop the API and restart the worker at the recorded fault points using only test-owned processes/resources. Recovery must finish without API/browser help. Verify one video/job, correct reservation holder, idle slot and zero attempts; stale owners cannot finalize/release/abort another owner's work. Separately prove completion/expiration has one winner and cleanup preserves completed sources. Log exact runtime errors if process controls are unavailable; do not substitute helper invocation for restart proof.
- [ ] **Verify and close the upload gate.** Run all commands below plus real Chrome completion/reload and worker restart scenarios. Record evidence in `experiments/upload-recovery.md`, including unresolved/blocked checks and short Vietnamese explanation. Update progress/runbook and affected EN/VI designs/diagrams; ADR only for a new/changed decision. **STOP for review before the job runner/media work.** Retire temporary notes only after useful content transfers and incoming links are repaired.

## Verification commands and acceptance evidence

Run from repository root with the runbook's local PostgreSQL/SeaweedFS and migrated application schema available. Integration tests must isolate their own schemas; do not migrate/rollback the application DB as a test shortcut.

```powershell
npm run test --workspace packages/db
npm run test --workspace packages/storage
npm run test --workspace packages/core
npm run test --workspace apps/api
npm run test --workspace apps/web
npm run test:upload-browser
npm run lint
npm run typecheck
npm run build
```

Add new test files to the relevant explicit test scripts/configs so these commands actually execute/typecheck them. Add a worker test script only if recovery lifecycle checks need it, then run it at the Recovery gate. Expected acceptance: relevant behavioral assertions pass, static commands exit 0 and real Chrome/storage/restart evidence meets the gate; no fixed test count is promised. Include fixture generation, actual versions, command outputs, injected failures, SHA-256, resource observations and cleanup scope. No signed URLs, credentials or large media in reports. Setup failures, mocks and unrun checks are not passing evidence.

## Plan self-review

Completion covers byte identity, durable intent, atomic queue admission and repeatability; Recovery covers restart ownership and upload expiration. Both preserve existing admission/resume/cancellation behavior and layer boundaries. Media validity, attempt execution, READY/publication, ABR and general cleanup remain later deliverables. This document records planned checks, not completed implementation or newly observed test results.
