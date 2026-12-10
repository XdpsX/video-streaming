# Upload completion implementation and verification

## Status

The completion path is implemented, but this gate is **not accepted yet**. Static checks, core streaming checks, browser-client tests and isolated API contract tests passed. Real PostgreSQL/SeaweedFS integration and the Chrome completion scenario could not run because the local Docker engine and service endpoints were unavailable.

## Environment

- Date: 2026-12-05, Asia/Bangkok.
- Node.js: `v24.22.1`; npm: `11.19.1`.
- Repository commit at start: `main` at the existing workspace revision; changes in this report are uncommitted.
- `.env` was present. Its values are local-only and are not reproduced here.
- `docker compose ps` failed because the Docker Desktop Linux engine pipe `//./pipe/dockerDesktopLinuxEngine` was unavailable.
- API integration setup attempted PostgreSQL at `127.0.0.1:5433` and received `ECONNREFUSED`.
- SeaweedFS storage test attempted `127.0.0.1:8334` and received `ECONNREFUSED`.
- Disk, RAM and CPU measurements were not collected.

## Implemented behavior

- The API persists `COMPLETING` before storage reconciliation, returns `202` while reconciliation remains pending, and returns `200` after completion.
- Core claims a database-time operation lease, checks exact part count/order/size, and handles uncertain storage completion by reading the deterministic source object before deciding what to do.
- The completed source is read as a stream. The implementation bounds total assembled bytes, checks the declared size and SHA-256, and includes the body read in a bounded operation timeout.
- PostgreSQL finalization transactionally records `COMPLETED`, changes the video to `QUEUED`, creates one unique job with zero attempts, and transfers the existing waiting reservation from session to job. It does not claim the execution slot.
- Missing parts return a still-live session to `UPLOADING` without extending its original expiration. A verified size/digest mismatch marks the session and video `FAILED` and releases the session reservation under the current owner token.
- Completion ownership claim and renewal reject leases outside the supported 1–300-second range, matching initialization ownership.
- The API exposes minimal video status. The web UI rechecks file identity and confirmed parts, then offers completion and bounded status polling. A pending completion can be retried against the same session.
- Added integration coverage for concurrent/repeated requests, expired sessions, missing parts, digest mismatch, a lost storage completion response and a database finalize failure. Added a real Chrome three-part completion scenario. These integration scenarios were **not executed** in this environment.

## Commands and observed results

| Command | Result |
|---|---|
| `npm run typecheck` | PASS, exit 0; source and test TypeScript projects checked |
| `npm run lint` | PASS, exit 0; raised ESLint's default-project file limit from 16 to 24 because the newly included TypeScript test/config files exceeded the old limit of 16 |
| `npm run build` | PASS, exit 0; workspace builds including the Vite web bundle |
| `npm run test --workspace packages/core` | PASS, 10 tests; includes incremental source SHA-256/byte-count checks, safe missing-part rollback, propagation of unexpected storage/multipart failures and transient-timeout pending behavior |
| `npm run test --workspace apps/web` | PASS, 30 tests; includes completion validation, missing-part refusal, polling outcomes for UPLOADING/FAILED/EXPIRED and terminal-state resume handling |
| `node --env-file-if-exists=../../.env --import tsx --test test/upload-completion-contract.test.ts` from `apps/api` | PASS, 3 isolated HTTP contract tests; verifies persisted intent, safe video status and generic safe 500 handling for unexpected adapter errors |
| `npm run test --workspace apps/api` | BLOCKED by local PostgreSQL; 23 tests discovered, 3 unrelated/isolated tests passed, 20 tests failed at setup with `ECONNREFUSED 127.0.0.1:5433`. Completion/storage assertions did not run. |
| `npm run test --workspace packages/db` | 1/8 PASS: lease bounds; 7 PostgreSQL integration tests failed at setup with `ECONNREFUSED 127.0.0.1:5433`. |
| `npm run test --workspace packages/storage` | BLOCKED by SeaweedFS; the test failed at setup with `ECONNREFUSED 127.0.0.1:8334`. |
| `npm run test:upload-browser` | NOT RUN; its API and storage preconditions were unavailable. The added Chrome scenario is compiled but has no runtime result yet. |

The first sandboxed Node test attempt returned `spawn EPERM`; rerunning outside the sandbox allowed tests to start and exposed the missing local services above. No dependency was installed and no container/volume was created, stopped or deleted.

## Limits and next check

The passing unit/client/contract checks do not prove PostgreSQL locking, transaction rollback, SeaweedFS ETag behavior, assembled-object identity or Chrome CORS/browser behavior. The API and DB integration assertions, three-part Chrome flow, SHA-256 comparison, final job/reservation counts and idle execution slot still require a run with Docker Desktop/PostgreSQL/SeaweedFS available. Record those results here before accepting completion. Automatic process-death takeover and upload expiration remain the following recovery deliverable.

Learner explanation: completion now connects the verified browser upload to one durable queued job while keeping large sources streaming through bounded memory. The checks that ran prove the streaming hash limits, client request validation and HTTP shape. They do not yet prove the database/storage transaction and real-browser path because those local services were offline.

## Independent code review findings

Reviewed 2026-12-05 against the completion deliverable and current layer conventions. Acceptance remains pending; automatic recovery is still a separate deliverable. No application code was changed during this review.

### P2: distinguish terminal and resumable states from pending completion

Location: `apps/web/src/upload/useUpload.ts`, completion result handling; `apps/web/src/upload/controller.ts`, polling result handling.

The controller returns the session when polling leaves COMPLETING. The hook treats every result except COMPLETED as pending and enables another completion attempt. A concurrent caller can receive 202 while another owner verifies the source, then observe FAILED after a digest mismatch or UPLOADING after missing-part rollback. Both states currently display “Completion is pending. Retry completion to reconcile the saved intent.” A failed session cannot be repaired by repeating complete; UPLOADING needs part repair/resume.

A read-only harness invoked the real controller with a saved matching file/draft and API doubles returning COMPLETING followed by each final state. Both calls resolved normally:

```text
serverState=FAILED, resolvedState=FAILED, hookCanComplete=true, hookMessage=Completion is pending. Retry completion to reconcile the saved intent.
serverState=UPLOADING, resolvedState=UPLOADING, hookCanComplete=true, hookMessage=Completion is pending. Retry completion to reconcile the saved intent.
```

Handle the closed state union explicitly: COMPLETED is queued, COMPLETING remains pending, UPLOADING directs resume/repair and clears completion readiness until parts are rechecked, and terminal states display the failure/expiration without inviting completion retry. Add regression coverage for a second caller polling through these transitions.

### P2: preserve unexpected failures instead of silently reporting pending

Location: `packages/core/src/uploads/completion.ts`, `reconcileClaim` catch block.

The outer catch suppresses every exception other than the two named domain codes. This also suppresses programming errors, database invariant failures and unexpected adapter errors. The HTTP caller receives a normal pending result and API error middleware never receives the exception to log it. Durable COMPLETING state should survive uncertainty, but that does not require hiding the cause or classifying all errors as a recoverable storage outcome.

A read-only harness called the real `completeUpload` with a claimed session and an adapter whose `headSource` threw `TypeError('injected unexpected adapter bug')`. It resolved with COMPLETING, did not finalize, and did not surface the error. The harness used doubles only; it proves exception handling, not database/storage correctness.

Distinguish expected ambiguous transport/ownership outcomes from unexpected exceptions. Preserve durable intent and reservation, while propagating unexpected failures to the existing safe error middleware or an explicit injected error-reporting boundary. Regression checks should prove the error remains observable and no durable intent is cleared.

### Corrections to the review findings

Implemented 2026-12-05; awaiting independent re-review.

- Added a closed-state completion presenter used by the hook. COMPLETED is shown as queued; COMPLETING remains retryable/pending; UPLOADING disables completion and directs the learner to resume/repair parts; FAILED, EXPIRED, EXPIRING and CREATING show distinct non-retry guidance. A controller polling regression covers another owner's transition to UPLOADING and terminal states.
- Core now keeps only known ambiguous outcomes pending: ownership uncertainty, abort/timeout, recognized transient transport/database codes, retryable domain errors and retryable HTTP statuses. Other exceptions propagate. Source identity failure is reported as terminal only if the current owner successfully persisted FAILED; a failure writing that terminal state propagates, while lost ownership stays pending.
- The multipart-complete call also checks this classifier before treating an exception as a lost response; unexpected adapter/programming exceptions are no longer hidden by that inner recovery path. Integration fault fixtures use `ECONNRESET` and PostgreSQL SQLSTATE `08006` to model retryable failures explicitly.
- Core regressions prove an unexpected adapter `TypeError` is surfaced without clearing `COMPLETING`, and a timeout remains pending without clearing the intent. An isolated API contract regression proves the surfaced error reaches the safe generic 500 response without exposing its message.
- These checks use doubles for core behavior and an isolated HTTP harness. They do not establish PostgreSQL ownership/transaction behavior or SeaweedFS transport classification.
- Before the core fixes, the unexpected-`TypeError` regressions failed with `Missing expected rejection` for both the source HEAD path and multipart-complete path. They now pass while timeout remains pending.

### Fresh review verification and limits

- `npm run test --workspace packages/core`: PASS, 10 tests.
- `npm run test --workspace apps/web`: PASS, 30 tests.
- Isolated API contract command above: PASS, 3 tests.
- `npm run typecheck`, `npm run lint`, `npm run build`: each completed successfully after the corrections.
- Initial sandboxed Node test invocation failed with `spawn EPERM`; rerun through the permitted elevated tool path succeeded.
- `docker compose ps`: failed because `//./pipe/dockerDesktopLinuxEngine` was not found. Real PostgreSQL/SeaweedFS integration and Chrome completion were not rerun; they remain unverified. No containers, services or volumes were started/stopped/deleted.
- The behavioral harnesses above reproduced the original findings. The regression checks now pass; their output is not a substitute for missing integration/restart evidence.

Next bounded task: run PostgreSQL/SeaweedFS integration and Chrome completion acceptance when local services are available, then request independent re-review before Recovery. Completion acceptance and whole-codebase review remain open.

## Independent re-review of completion corrections

Reviewed 2026-12-05. The two original findings are corrected within the verified scope: the hook uses the closed-state completion outcome presenter, and unexpected source/multipart adapter exceptions propagate to safe API error handling. Regression checks for polling transitions, unexpected TypeError and generic HTTP 500 all passed. One new error-classification finding remains open below.

### P2: retain the cancellation reason when lease loss interrupts source streaming

Location: `packages/core/src/uploads/completion.ts`, `hashUploadSource` abort listener and `withLease` operation error handling.

Lease renewal failure aborts the operation with `CompletionOwnershipUncertainError`, which is intentionally a pending/recoverable outcome. While hashing, however, the abort listener destroys the source with a new plain `Error('Source verification was canceled.')`. The async iterator rejects with that plain error. This skips the ownership-reason check after `await operation(...)`; the outer classifier then treats it as an unexpected error and propagates it to HTTP 500. The operation timeout can lose its reason through the same path.

A read-only harness called the real `completeUpload` with a real Node `Readable` held open during verification. Repository doubles returned false for lease renewal. Only the 20-second renewal timer was accelerated to 10 ms inside that isolated harness process; no application process, DB, storage or source file was altered. Observed:

```text
rejected=true
name=Error
message=Source verification was canceled.
renewals=1
sourceDestroyed=true
finalizations=0
failures=0
```

The source was correctly stopped, and no terminal/finalization write occurred. The defect is the response classification: a known ownership interruption becomes an internal failure instead of returning the persisted pending state. Preserve the original abort reason when destroying/reading the stream, or normalize failures caused by an aborted operation to its signal reason before classification. Keep unrelated exceptions observable. Add regression coverage for lease loss and timeout during body consumption, rather than only a HEAD call directly throwing TimeoutError. This harness proves the core cancellation path, not real PostgreSQL takeover or SDK behavior.

### Re-review verification and remaining gate

- Fresh runs: core 10/10, web 30/30, isolated API contract 3/3; typecheck, lint and build completed successfully.
- `docker compose ps` still reports missing `//./pipe/dockerDesktopLinuxEngine`. Real PostgreSQL/SeaweedFS integration and Chrome completion were not run and remain unverified.
- No application code, Git index, commits, containers or volumes were changed by the reviewer; only this evidence and progress status were updated.
- Next bounded task: repair the streaming cancellation classification, rerun affected regressions and complete real integration/browser acceptance before the completion gate can close. Recovery and whole-project acceptance remain outside this re-review.

### Streaming cancellation correction

Implemented 2026-12-05. `hashUploadSource` now destroys a canceled source with the abort signal's original `Error` reason and handles a signal that was already aborted before listener registration. `withLease` also normalizes a rejected operation to the abort signal's reason only when that signal is actually aborted. This preserves lease-loss and timeout classification while allowing unrelated stream or adapter errors to propagate unchanged.

Regression coverage uses a real Node `Readable` held open during body consumption:

- A `TimeoutError` abort during hashing remains the identical error reason and destroys the source.
- A false lease renewal during hashing returns the persisted `COMPLETING` state, destroys the source, and performs neither finalization nor failure writes.
- Before the fix, both regressions failed: timeout became `Error: Source verification was canceled.` and lease loss escaped `completeUpload` as that unexpected error. After the fix both pass.

Verification run after the correction:

| Command | Result |
|---|---|
| `npm test --workspace @video-streaming/core` | PASS, 12/12 tests, including both new body-consumption regressions |
| `npm run build --workspace @video-streaming/core` | PASS, TypeScript build |
| `npm run typecheck:tests` | PASS, all API, worker, web, core, database, storage and root test TypeScript projects |
| `npx eslint packages/core/src/uploads/completion.ts packages/core/test/completion.test.ts` | PASS, exit 0 |

The first sandboxed test invocation failed with `spawn EPERM`; through the permitted elevated tool path, the focused pre-fix run reproduced both failures and the post-fix suite passed. This verifies the core cancellation and classification behavior with a real in-process stream and repository doubles. PostgreSQL ownership takeover, SeaweedFS SDK cancellation behavior, and Chrome completion remain unverified because local services are unavailable. Completion acceptance stays open; Recovery remains outside this task.

### Independent confirmation of streaming cancellation correction

Re-reviewed 2026-12-05. The cancellation finding is closed within the checked core behavior. The source is destroyed with the original abort reason, and `withLease` normalizes an interrupted operation to its signal reason when aborted. The prior unexpected-error branches still propagate when no operation abort occurred. No new finding was identified in this bounded correction; this is not acceptance of the entire completion lifecycle.

Fresh checks run by the reviewer:

- `npm run test --workspace packages/core`: PASS, 12/12, including lease loss during body consumption and preservation of the identical timeout reason. Lease-loss regression confirms the stream is destroyed, persisted state remains COMPLETING, and finalization/failure writes are zero.
- `npm run test --workspace apps/web`: PASS, 30/30, including prior polling outcome corrections.
- `node --env-file-if-exists=../../.env --import tsx --test test/upload-completion-contract.test.ts` from `apps/api`: PASS, 3/3. Unexpected errors still reach the generic safe 500 response.
- `npm run typecheck`, `npm run lint`, `npm run build`: completed successfully; `git diff --check` reports no whitespace errors.
- `docker compose ps`: engine pipe `//./pipe/dockerDesktopLinuxEngine` still not found. Real PostgreSQL/SeaweedFS and Chrome completion checks remain unrun in this re-review.

The timer is accelerated only inside the isolated lease-loss test; repository doubles and the real in-process Node stream prove core control flow, not PostgreSQL fencing or SeaweedFS cancellation. No application source, Git index, commits or runtime services were changed by the reviewer. The tracked TypeScript build-cache change was already present before these review checks and was preserved.

Next bounded task: make the local PostgreSQL/SeaweedFS/API environment available and run the completion integration/browser acceptance gate. Record actual object digest, job/reservation counts and idle execution slot before accepting completion or moving to Recovery.

### Later PostgreSQL and storage integration recheck

On 2026-12-07, the API suite passed 24/24 after the upload service was composed once at bootstrap. This suite includes source size/SHA-256 verification, repeated/concurrent completion, job/reservation finalization, missing parts, lost storage response and finalize failure against the configured PostgreSQL and SeaweedFS services. It updates the service-integration evidence; it does not close Chrome completion acceptance. The browser suite was not rerun because the API origin had no listener. See the [readability-refactor report](readability-refactor.md) for all checks and the remaining browser failures/limits.

## Chrome completion acceptance and test isolation

Recorded 2026-12-09. This section supersedes the earlier pending browser status, while preserving the failed runs above.

### Environment and reproduction

- Windows, Node.js 24.22.1, Playwright 1.65.0, installed Google Chrome 158.0.8127.108, PostgreSQL 18.6 and SeaweedFS 4.55.
- Started the existing local Compose services with `docker compose --env-file .env up --build -d`. The image build passed. `docker compose --env-file .env exec api npm run migrate:latest --workspace packages/db` reported that the schema was already current. API readiness returned `ready`.
- Run `npm run test:upload-browser`. It now starts Vite on loopback port 5173 and an isolated instance of the actual API on loopback port 3001. The API uses a UUID PostgreSQL schema created/migrated by the existing integration helper and real configured SeaweedFS. Its capacity probe returns a known 20 GiB; this browser suite does not measure physical storage headroom.
- Keep port 5173 free: the suite refuses to reuse an unrelated Vite server. The normal development proxy still targets port 3000; the test command supplies its isolated target.

### Failures investigated before the final result

1. The first run against the development API passed completion and lifecycle checks but failed both resume cases. All five waiting reservations were occupied: four preexisting upload sessions and the completion fixture just created by the suite. A valid create request independently returned HTTP 503 with safe Problem code `CAPACITY_FULL`. The resume harness also attempted cleanup using an undefined session ID after parsing that error as a successful creation response. This reproduces the current admission/setup failure; it does not prove that every historical 503 had the same cause.
2. The completion scenario previously had no cleanup. Tests now share a disposable database schema and API; teardown reads only sessions in that schema, aborts their unfinished multipart uploads, deletes their source objects and drops that schema. Completed multipart uploads are not aborted. An initial teardown attempt failed before this distinction was corrected, so its run had four successful assertions but a nonzero overall exit. One completed fixture object of 33,554,433 bytes may remain from that failed teardown; its schema had already been removed, and no unrelated objects were deleted to guess its identity.
3. A subsequent run passed completion and lost-create-response but timed out inside `fileChooser.setFiles` when selecting the 50,500,000-byte resume fixture after reload, before Resume was clicked. Large matching and mismatching files now use temporary disk paths with the same filename and size, rather than repeatedly transferring buffers through browser automation. The temporary files are removed after the tests. This addresses the reproduced harness stall; the historical completion hashing timeout was not reproduced or assigned a confirmed root cause.

### Final verification

| Command | Actual result |
|---|---|
| `npm run test:upload-browser` | PASS, 4/4, exit 0, 21.8 s including successful teardown |
| `npm run test:upload-browser` repeated | PASS, 4/4, exit 0, 21.7 s including successful teardown |
| `npm run test --workspace apps/api` | PASS, 24/24, real PostgreSQL/SeaweedFS integration |
| `npm run typecheck` | PASS, including the browser tests and setup |
| `npm run lint` | PASS |
| `git diff --check` | PASS; line-ending normalization warnings only |
| Updated Markdown local link targets | PASS, no missing targets |

The three-part browser fixture contains 33,554,433 bytes of `0x5a`. After the UI observes completion, the test repeats the completion request and verifies persisted `COMPLETED`, exactly one `QUEUED` job with attempt count zero, one job reservation, no reservation owned by the session and an idle execution slot. It downloads the actual source as a stream and checks its size and SHA-256 against the fixture: `257af1536d2610f6ea686912d54de909d05a89a965ae80a4503c309bfe9407e7`.

The other browser cases verify worker cancellation on pause/unmount, resume after reload without retransmitting stored parts, rejection of different same-size content before storage PUT, and recovery of the original title/session/idempotency key after the create response is dropped. Expired-URL and lost-response faults are injected at the browser boundary; the expiry injection does not independently prove SeaweedFS URL expiry.

Final read-only inspection found no remaining `video_streaming_test_` schemas. The exact completion fixture created by the initial development-API run was identified by session ID, video ID, size and digest, then its object/job/reservation/session metadata were removed. The four preexisting public upload sessions remain untouched, with four session reservations and one free waiting reservation. Services remain running; no volumes were deleted.

### Review and limits

Review traced the Vite proxy to the isolated API, checked that schema selection cannot fall back to public tables, and checked storage cleanup against the sessions owned by that schema. The browser assertion uses the schema exported by setup, verifies its test prefix, and closes its own database/storage clients. No production upload orchestration, SQL transactions, lease ownership or retry rules changed.

Completion is accepted within this local browser/integration scope. The old hashing timeout has fresh passing coverage but no retrospective root-cause claim. No new full resource measurement, production startup disk-probe verification, process-death takeover, automatic expiration, transcoding or playback is established here. The next bounded feature is upload recovery/expiration in the existing worker process; stop before media job execution.

### E2E setup cleanup failure-path hardening

On 2026-12-09, review confirmed three setup/teardown gaps: storage cleanup failures could lose their schema metadata, storage configuration could fail after schema creation but before the protected `try`, and failed migration could be hidden by querying `upload_sessions` during cleanup.

- Storage is now configured and any prior cleanup ledger retried before creating a disposable schema. Teardown writes unresolved bucket/key/upload-ID operations atomically to `.tmp/upload-storage-cleanup-<project-hash>.json` before dropping that schema. A later browser run retries those exact operations. If rows cannot be read or the ledger cannot be written, the database connection closes while the schema is preserved for manual recovery.
- Setup cleanup queries upload tables only after the API has started. Migration failure therefore skips table queries, and setup errors remain in the final `AggregateError` alongside cleanup errors.
- `node --import tsx --test tests/e2e/storage-cleanup.test.ts`: PASS, 2/2 using simulated storage errors and a temporary manifest. This checks retry identity and error preservation, not real storage failure behavior. The regression is now exposed as `npm run test:upload-cleanup` and runs first when invoking the standard `npm run test:upload-browser` command.
- `npm run typecheck` and `npm run lint`: PASS.
- The first elevated `npm run test:upload-browser` reached Chrome: 3/4 tests passed; completion timed out after 180 seconds while Playwright supplied the in-memory 33,554,433-byte fixture, before the API create request. The completion fixture now uses a temporary disk path, following the existing resume fixture approach.
- A follow-up `npm run test:upload-browser` could not start setup because PostgreSQL refused `127.0.0.1:5433`. Therefore the disk-path correction and the full post-fix browser suite remain unverified. The temporary cleanup-ledger directory was absent after the first run; a database query to independently confirm schema removal could not run after PostgreSQL became unavailable.
- On 2026-12-10, the integrated `npm run test:upload-browser` ran the cleanup regressions first and passed 2/2. Playwright setup then stopped with `ECONNREFUSED 127.0.0.1:5433`, before Chrome tests started. The same command first failed under the restricted shell with `spawn EPERM`; the elevated run reached the PostgreSQL connection check. The browser suite after the fixture correction remains unverified.

The prior two consecutive 4/4 browser runs remain historical evidence. The latest attempts do not replace them or claim a new passing run. No unrelated schema, storage object or volume was intentionally touched.
