# Readability refactor baseline

Reviewed 2026-12-07 before changing application code. This is the preparation checkpoint for the readability refactor plan. No application code was refactored and no dependency was installed. Playwright launched its configured Vite dev server and Chrome during the browser baseline; no Docker service or volume was changed.

## Current call and test map

| Area | Production path | Callers and tests found |
|---|---|---|
| Browser upload operations | `apps/web/src/upload/useUpload.ts` calls module functions from `controller.ts`; `controller.ts` calls part transfer | `apps/web/test/upload-controller.test.ts` covers the operations; `part-transfer.ts` exports `transferParts`, called by the controller and directly by `apps/web/test/api.test.ts` |
| Core upload operations | `packages/core/src/index.ts` re-exports operations from `uploads.ts` and `uploads/completion.ts` | `apps/api/src/routes/uploads.ts` calls the application operations; core tests exercise the policies; `apps/api/test/core-uploads.test.ts` directly imports initialization for integration coverage |
| Database repository | `packages/db/src/index.ts` re-exports `createUploadRepository` | `apps/api/src/main.ts` constructs the runtime repository; API tests construct repositories for isolated fixtures and PostgreSQL integration cases |

The current boundary review must keep browser hashing, request identity, cancellation, sibling PUT settlement, upload ownership, and atomic database mutations intact. `packages/db` depends on core, so core must not import the database package to make calls look direct.

## Baseline environment

- Node.js: `v24.22.1`
- npm: `11.19.1`
- `docker compose ps`: exit 1, Docker Desktop endpoint unavailable (`permission denied ... npipe:////./pipe/dockerDesktopLinuxEngine`). This does not establish that the configured PostgreSQL or SeaweedFS endpoints are unavailable; their test suites did run successfully below.
- The first sandboxed Node test invocation failed with `spawn EPERM`. Rerunning through the allowed elevated execution path started the Node test workers. No package was installed.

## Baseline checks

| Command | Result |
|---|---|
| `npm run test --workspace packages/core` | PASS, 12/12 |
| `npm run test --workspace apps/web` | PASS, 30/30 |
| `npm run test --workspace packages/db` | PASS, 8/8, including migration, reservation, ownership and completion-lease tests |
| `npm run test --workspace packages/storage` | PASS, 1/1, multipart upload/streaming against the configured SeaweedFS-compatible endpoint |
| `npm run test --workspace apps/api` | Initial baseline: FAIL, 23/24. `expired uploads cannot begin completion` failed in test setup because `expires_at` was set before `created_at`, violating `upload_sessions_check` (SQLSTATE `23514`). The fixture was corrected separately by setting both timestamps in a valid expired order; focused and full API runs then passed, 24/24. |
| `npm run test:upload-browser` | FAIL, 2/4. The completion flow stores and verifies three parts but remains at “Rechecking SHA-256 before completion…” until the 120-second assertion times out instead of reaching `QUEUED`. The lost-create-response test receives HTTP 503 where it expects the first request to have created a session (201). The busy/pause/unmount and reload/resume/wrong-file tests pass. |
| `npm run typecheck` | PASS, exit 0, including source and test TypeScript projects |
| `npm run lint` | PASS, exit 0 |
| `npm run build` | PASS, exit 0, including the Vite production bundle |
| `git diff --check` | PASS before these documentation edits |

The API fixture failure was a test setup defect visible before the intended assertion. In `apps/api/test/uploads.test.ts`, the fixture now sets `created_at` to two seconds before `expires_at`; the real expiry behavior assertion then runs and passes. This is a test-only correction, not an application behavior change. The browser failures remain open behavior/runtime findings and are not explained by the Docker CLI error alone. Keep them visible while refactoring; do not claim completion acceptance from the passing unit or adapter suites.

## Preparation decisions recorded

The durable workflow now states that code should help a learner follow one upload across the system. The EN/VI code organization guide prefers direct imports for stable feature-local operations when no meaningful replacement, lifecycle or isolation need exists; it retains injection at genuine infrastructure/composition boundaries and keeps transaction and ownership rules. ADR-018 clarifies that choice alongside ADR-017 without replacing its layer direction.

## Frontend refactor result

`controller.ts` now exports `upload`, `resumeUpload` and `completeUpload` as module functions. `useUpload.ts` calls them directly. `controller.ts` and `part-transfer.ts` import the API, hashing, persistence and storage PUT operations at the modules that use them; the production dependency bags and controller factory are removed. Tests substitute the HTTP API and fetch boundaries with `node:test` context mocks, and use test-only localStorage and Worker doubles. The real `hashBlob` tests remain. The transfer path retains two concurrent PUTs, reconciliation and waiting for sibling requests before retry. Existing validation, idempotency, progress and abort behavior remain in place.

| Command | Result |
|---|---|
| `npm run test --workspace apps/web` | PASS, 30/30 after the refactor |
| `npm run typecheck` | PASS, source and test TypeScript projects |
| `npm run lint` | PASS |
| `npm run build` | PASS, including the Vite bundle |
| `npm run test --workspace apps/api` | PASS, 24/24 after the separately recorded expiration-fixture correction |

Code review of the touched call sites and transfer path found that all callers were updated and that concurrency, reconciliation, cancellation, validation and the completion result union remain. The obsolete factory/dependency types have no remaining browser source or test references. The API fixture adjustment is test-only and fixes the invalid ordering of `created_at` and `expires_at`; it is separate from the frontend refactor.

The browser suite was not rerun after this refactor because its configured API origin had no listener on `127.0.0.1:3000`; ports 3000, 5173, 5433 and 8334 were not listening when checked. Its baseline result remains 2/4, with completion hash polling timeout and create request returning 503. Therefore browser behavior after this refactor is not verified, and the two baseline failures remain unresolved. Do not treat the passing web unit suite as browser acceptance.

## Backend service refactor result

`createUploadService({ repository, storage, capacity })` now builds named methods for session creation/read, part URLs, part reconciliation, receipts, heartbeat, completion and video status. It closes over the three adapters once; routes pass only validated business values and map returned domain data to HTTP. Completion orchestration is composed inside the upload service. The old per-call `UploadDependencies` API and exported operation facade were removed. PostgreSQL ownership tokens, atomic repository operations, storage reconciliation, retryable completion intent and source verification remain unchanged.

The API bootstrap owns the concrete service instance. `createApp` and `createUploadRouter` accept the application service, while readiness continues to probe PostgreSQL directly. Integration fixtures were migrated to construct the same service boundary; initialization recovery tests now drive it through an idempotent create request and inspect persisted ownership through the repository.

Review traced each API route to one named service method and followed create/completion through lease ownership, storage reconciliation and DB finalization. The review found no new dependency cycle, client singleton, mutable production test seam or loss of transaction/ownership checks.

| Command | Result |
|---|---|
| `npm run typecheck` | PASS, source and test TypeScript projects |
| `npm run test --workspace packages/core` | PASS, 12/12; admission and completion behavior |
| `npm run test --workspace apps/api` | PASS, 24/24; real PostgreSQL/SeaweedFS integration and HTTP contract cases |

The sandbox initially blocked Node test worker creation with `spawn EPERM`; rerunning the same suites through the approved execution path let them run and pass. No database, storage data or dependencies were changed by the refactor. Browser end-to-end verification remains separate and is still unavailable after these changes.

One later API rerun failed two cases before reaching their assertions because the operating system selected a port that Node Fetch rejects (`TypeError: fetch failed`, cause `bad port`). The API test harness now probes `/health/live` after binding and rebinds only for that specific Fetch error. The final API run passes 24/24; this was a local test-server port issue, not an application behavior change.

## Final checks

| Command | Result |
|---|---|
| `npm run test --workspace packages/core` | PASS, 12/12 |
| `npm run test --workspace apps/web` | PASS, 30/30 |
| `npm run test --workspace packages/db` | PASS, 8/8, including migration rollback and ownership checks |
| `npm run test --workspace packages/storage` | PASS, 1/1, multipart/streaming against configured storage |
| `npm run test --workspace apps/api` | PASS, 24/24, PostgreSQL/storage and HTTP integration |
| `npm run typecheck` | PASS, source and test projects |
| `npm run lint` | PASS |
| `npm run build` | PASS, all workspaces and Vite bundle |
| `git diff --check` | PASS |
| Scoped Markdown link targets | PASS, every edited-document target exists |
| `npm run test:upload-browser` after refactor | NOT RUN, API origin `127.0.0.1:3000` had no listener. Browser acceptance remains open. |

## Upload readability follow-up

The completion reconciliation comments now explain ownership loss, returning missing-part sessions to `UPLOADING`, preserving completion intent after an ambiguous storage result, and recording identity mismatch as terminal only when the current owner successfully writes `FAILED`. The database comments identify the lease/source checks, the atomic metadata updates and the rollback guard. No query, transaction, ownership or error behavior changed. `part-transfer.ts` now creates the progress object directly in `reportTransferProgress`; its callback values and call sites are unchanged.

| Command | Result |
|---|---|
| `npm run test --workspace apps/web` | PASS, 30/30. The sandboxed first attempt was blocked before tests ran (`spawn EPERM`); the same suite passed when rerun through the approved execution path. |
| `npm run typecheck` | PASS, source and test projects |
| `npm run lint` | PASS |
| `git diff --check` | PASS |

Browser end-to-end checks were not run. The completion hash timeout and lost-create-response 503 remain unresolved historical failures; this follow-up does not change or accept them.

## Handoff

### Deferred browser investigations

**Status update, 2026-12-09:** these notes describe the historical deferral. Fresh Chrome completion, resume and lost-create-response scenarios now pass in two consecutive isolated runs. The current capacity failure was reproduced as `CAPACITY_FULL`; a separate file-selection harness stall was corrected with path-based large fixtures. The historical hashing timeout was not reproduced and has no confirmed retrospective cause. See [current browser evidence and limits](upload-completion.md#chrome-completion-acceptance-and-test-isolation), which supersedes the pending acceptance statements below.

The user has asked to keep these investigations recorded while the current discussion focuses on code readability. These are historical browser-test failures, not two application bugs with confirmed root causes. The reviewer has not reproduced them after the refactor.

- Completion test: after three parts were verified, the UI remained at “Rechecking SHA-256 before completion…” until the 120-second assertion timed out. Reproduce with the actual API/storage and determine whether hashing, the browser harness or runtime conditions caused the stall.
- Lost-create-response test: the initial request returned 503 instead of the expected 201, so the intended lost-response/replay scenario was not reached. Capture the safe Problem code and service state on reproduction before attributing it to application logic, test setup or environment.

Deferring investigation does not close browser/completion acceptance. Do not rewrite the historical failures as passing results or start Recovery on that basis. Discussion and documentation of readability can proceed independently.

The frontend and backend upload refactors, code-reading guide and runbook references are complete. The recorded core/web/DB/storage/API suites and static checks pass; the API expiration-fixture correction is a separate test-only change. Next, rerun the Chrome upload, resume and completion flows with the API and storage available, investigate the two recorded browser failures, and close completion acceptance before starting recovery. Worker recovery remains outside this refactor.
