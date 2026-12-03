# Type safety and upload orchestration evidence

Date: 2026-12-03. Initial scope: type safety, HTTP error classification, test compiler coverage and browser upload orchestration, following [code organization](../../02-design/code-organization.md). Backend boundary work was outside that initial delivery and is recorded separately below, together with later corrections and independent confirmations. Completion and recovery remain unimplemented.

## Environment and baseline

The working tree and index already contained user changes; no staging, unstaging or commits were performed. Node reported v24.22.1. Initial `npm run typecheck` exited 1: `'tsc' is not recognized as an internal or external command`. Both ordinary and elevated `npm ci` initially exited 1 with EPERM unlinking the repository's `node_modules/@esbuild/win32-x64/esbuild.exe`.

Elevated process inspection found a hanging `npm run test --workspace apps/web` chain (PIDs 34944, 8092, 7236) and its exact repository esbuild service (39040). Those processes were stopped to release the executable; no other processes were stopped. The coordinating reviewer subsequently instructed the implementer not to stop the existing process, but that message arrived after the approved tool call had already executed. This sequencing is recorded explicitly. The subsequent `npm ci` exited 0: 266 packages added, 274 audited, zero vulnerabilities; it warned that esbuild's install script was not yet covered by allowScripts. No dependency versions or lockfile were changed. Existing platform binary worked for build/tests.

After restoration, baseline `npm run build` exited 0 and the existing web behavioral suite passed 11/11. The ordinary web test command initially exited 1 with `spawn EPERM`; approved elevated execution succeeded. Docker inspection likewise needed elevation; Compose showed PostgreSQL 18.6 healthy, SeaweedFS 4.55 and API/worker running on the existing loopback mappings.

## Reproductions and corrections

- `npx tsc -p apps/web/tsconfig.test.json` exited 2 and reported TS2353 for obsolete `clearDraft` fixtures, implicit-any errors in an untyped fixture, and incorrect inferred saved-draft state. Fixtures now use `UploadDraft` and `UploadControllerDependencies`; obsolete fields and `as never` are removed. The expanded compiler also caught TS2353 for unsupported Playwright `setFiles.lastModified`; that unused option was removed. The existing browser assertion still verifies that Chrome changes the timestamp on reselection.
- Added no-emit compiler projects for every TypeScript workspace and root Playwright tests/config. Root `typecheck` includes them. SDK negative compile assertions reject nonexistent response fields and incompatible field types. Storage now calls native `S3Client.send` directly with shared timeout options, retains pagination and endpoint separation, and validates the Node readable stream at runtime.
- The new HTTP regression first failed with `400 !== 500` for a thrown TypeError containing private implementation detail. After the fix it passes: unexpected TypeError returns generic `500 INTERNAL_ERROR`; malformed JSON returns `400 INVALID_REQUEST`; oversized body returns `413 FILE_TOO_LARGE`; explicit DB `InputValidationError` remains 400. Existing route validation, idempotency, capacity and state checks remain covered by the real-service API suite. Unexpected error logging contains only request ID and code, omitting arbitrary error messages, credentials and signed URLs.
- Extracted `part-transfer.ts` with a narrow dependency view and one `reconcileStoredParts` operation used initially and after ambiguous PUTs. It retains two concurrent PUTs, abort/settle of siblings before reconciliation, receipt confirmation, bounded retries and transfer-scoped heartbeat cleanup. Cancellation/wait helpers live in `cancellation.ts`. The heartbeat remains with transfer rather than adding a separate module solely to relocate its state.
- Chrome lifecycle regression first had a harness failure (`createRoot is not a function` from Vite's default export); after correcting that harness, it reproduced the actual bug: unmount expected two terminated workers but observed one. `useUpload` now owns busy state, Start/Resume/Pause, immediate overlap guard, error/progress/draft updates and unmount abort. The same browser regression passed after the fix. The component renders the hook's state; the controller has no React import.

## Verification after changes

All listed successful commands exited 0. Test commands requiring subprocess/network access ran through approved elevation.

| Command | Actual result |
|---|---|
| `npm run build` | Pass: TypeScript workspaces and Vite build, 26 frontend modules. |
| `npm run typecheck` | Pass: source build plus all seven no-emit test projects. |
| `npm run lint` | Pass. |
| `npm run test --workspace packages/db` | 7/7 pass, real isolated PostgreSQL schemas. |
| `npm run test --workspace packages/storage` | 1/1 pass, real SeaweedFS multipart and readable object stream. |
| `npm run test --workspace packages/core` | 3/3 pass, real PostgreSQL/SeaweedFS initialization and ownership. |
| `npm run test --workspace apps/api` | 10/10 pass, including new middleware regression and preserved typed validation. |
| `npm run test --workspace apps/web` | 11/11 pass, including lost responses, sibling settling, concurrency, identity and retry limit. |
| `npm run test:upload-browser -- --grep 'busy state'` | First behavioral run failed on unmount cleanup; after hook fix 1/1 pass. |
| `npm run test:upload-browser` | 3/3 pass in Chrome, 26.0 seconds: lifecycle plus both existing real-service upload/resume scenarios. |
| `git diff --check`; `git diff --cached --check` | Pass; existing CRLF normalization warning remains. |

A Node documentation check inspected 122 local links in the nine affected Markdown files: no missing targets and no replacement characters. Generated TypeScript build caches that were clean at task start were restored to their original tracked contents after verification; the index was untouched.

## Limits and next task

Chrome uses the current frontend source served by Vite and the already-running API container. The new middleware is checked separately by a fresh in-process HTTP server and the fresh API source test suite; the container image was not rebuilt. The lifecycle test deliberately holds a Worker double during hashing to make Pause/unmount deterministic; the two upload/resume scenarios exercise the real hash worker, PostgreSQL and SeaweedFS. This is not a benchmark or proof of every cancellation point, long-running heartbeat scenario or recovery path. Mermaid responsibility changes were inspected as text, not rendered.

The backend still imports concrete DB/storage from core, route intake policy still exists and `UploadApiError` still contains HTTP status. This delivery does not claim full dependency inversion. Independent review must check this diff and evidence before the separate backend boundary migration begins; upload completion/recovery remain gated.

To demo, follow the [runbook](../runbook.md), use `npm run dev:web`, start an upload and choose Pause. Reload and reselect the same bytes to resume. `npm run typecheck` checks the tests without emitting them into production.

## Independent re-review confirmation

Date: 2026-12-03. Reviewed actual working-tree source and the staged/unstaged distinction against the five findings, the handoff and code conventions. An independent read-only browser-code review also found no actionable regression. No blocking behavioral regression was identified within this first deliverable. The initial assessment incorrectly treated all five findings as closed; the readability finding remains partially addressed, as corrected below. Backend boundary migration remains a separate, unimplemented deliverable.

Fresh verification by the coordinating reviewer:

| Command | Actual result |
|---|---|
| `npm run build` | Exit 0; frontend build includes 26 modules |
| `npm run typecheck` | Exit 0; source and seven no-emit test projects |
| `npm run lint` | Exit 0 |
| `npm run test --workspace packages/db` | 7 passed; isolated real PostgreSQL schemas |
| `npm run test --workspace packages/storage` | 1 passed; real SeaweedFS |
| `npm run test --workspace packages/core` | 3 passed; real PostgreSQL/SeaweedFS |
| `npm run test --workspace apps/api` | 10 passed, including fresh middleware HTTP regression |
| `npm run test --workspace apps/web` | 11 passed |
| `npm run test:upload-browser` | 3 passed in real Chrome, 35.7 seconds total |
| `git diff --check`; `git diff --cached --check` | Exit 0; existing CRLF normalization warning |

The ordinary DB suite failed before application tests could execute with `spawn EPERM`; the approved elevated rerun passed all five suites (32 tests). Ordinary Docker inspection was denied access to the Docker pipe; no containers or services were changed. Browser checks reused the running API and started/reused Vite as configured, without rebuilding the API image. Thus the fresh API-source tests establish the new middleware behavior, while Chrome establishes the current frontend's tested behavior against the running API.

Review confirms native SDK inference, typed test fixtures/compiler coverage, explicit input-validation errors, shared part reconciliation and React busy/cancel/unmount ownership. The lifecycle browser check still uses a Worker double to hold hashing; upload/resume checks use the real hash worker and services. Long-running heartbeat/in-flight heartbeat cleanup, all cancellation interleavings, completion and recovery were not newly verified. Existing backend coupling/HTTP-shaped core errors remain explicitly pending; accepting this delivery is not a claim of full SOLID compliance or complete architecture migration.

No application source, dependency versions, lockfile or Git index was changed during this re-review. Status and review evidence were updated only. Next: the separately bounded backend application/adapter migration described in the handoff.

## Maintainability assessment correction

The user's original request concerned clean, readable and reusable code. Passing regression checks and fixing selected type/error problems do not establish that outcome. The earlier acceptance was too broad. The recorded commands/results remain valid; the maintainability conclusion is revised.

- **Part-transfer readability is only partially addressed:** `apps/web/src/upload/part-transfer.ts:53` still combines batch scheduling, retry/backoff, abort/settle, reconciliation, heartbeat and presentation text. Moving it out of `controller.ts` removed duplication but left the main cognitive burden. Extract a cohesive batch-transfer operation, make heartbeat lifetime explicit, and centralize progress data construction without hiding ordering guarantees.
- **Contracts point back to orchestration:** `apps/web/src/upload/part-transfer.ts:2` imports its dependency/progress types from `controller.ts`, while that controller imports transfer behavior. This is a type-only relationship, not a demonstrated runtime cycle, but couples a reusable lower-level operation to its caller. Put the small shared contracts in a responsibility-named module; let transfer declare the capabilities it actually consumes.
- **Readability at the statement level remains inconsistent:** long compound conditions and inline callbacks/progress objects remain in `part-transfer.ts:62`, `:65`, `:98` and `useUpload.ts:24`, `:69`. Format related fields and branches for scanning; name decisions where doing so exposes their meaning. Formatting alone will not resolve mixed responsibilities.
- **Browser boundary types remain weak:** `apps/web/src/upload/api.ts:4`, `:38`, `:42` still use `state: string`, unchecked `payload as T` and a generic creation payload. These are additional follow-up findings, not regressions caused by extraction. Use explicit request/state contracts and validation at the external boundary, with consistent typed errors.
- **Backend responsibility migration remains pending:** intake decisions and DB lookups in `apps/api/src/routes/uploads.ts:66`, HTTP status/representation in `packages/core/src/uploads.ts:23`, and bootstrap/admission/reservation/job operations combined in `packages/db/src/index.ts`. These were already deferred; do not present the whole codebase as having clean layer boundaries.

Storage SDK inference, unexpected-TypeError classification and test compiler coverage are verified corrections. React lifecycle extraction improves ownership and passed its stated checks. The first delivery is behaviorally regression-checked, but overall readability/layer consistency is not accepted. Next: address the remaining browser readability/contracts as one bounded deliverable, review it for readability as well as behavior, then proceed to the separate backend migration. No new runtime checks were needed for this prose correction and static reassessment.

## Browser readability and contract follow-up

Date: 2026-12-03. This follow-up addresses the browser-specific findings above. Backend application/adapter migration remains a separate, unimplemented delivery.

- `part-transfer.ts` now separates URL loading, one PUT batch attempt, bounded batch retry/reconciliation, progress reporting and heartbeat lifecycle. Sibling PUTs are aborted and settled before storage reconciliation; retries still use fresh URLs and stop after three attempts. Transfer dependencies name only the API operations and PUT adapter consumed by this module.
- Shared browser request, progress and session-state contracts now live in `upload/contracts.ts`; part transfer no longer imports contract types from its caller, `controller.ts`.
- Long callbacks, progress snapshots, user-facing status messages and hook return actions are named or expanded to make ownership and branch order easier to scan. Controller verifies that server-declared upload size and part geometry match the selected file before draft persistence or storage access.
- The browser HTTP adapter accepts response bodies as `unknown`, validates session state/geometry and part, URL, receipt and heartbeat response shapes, and reports typed HTTP, network and protocol errors. The API creation contract and OpenAPI schema now include expiration and server-derived part geometry; the state schema permits replay of an idempotent request after the session advances.
- Added API boundary regressions for unknown states, malformed part data and typed HTTP errors, plus a controller regression proving a mismatched server size is rejected before storage access. The state contract also has a compile-time rejection assertion.

| Command | Result |
|---|---|
| `npm run build` | Exit 0; Vite transformed 27 modules. |
| `npm run typecheck` | Exit 0; source plus all no-emit test projects. |
| `npm run lint` | Exit 0. |
| `npm run test --workspace apps/web` | 15/15 pass. Ordinary sandbox run hit `spawn EPERM`; approved elevated rerun passed. |
| `npm run test:upload-browser` | 3/3 pass in Chrome; lifecycle, reload/resume and lost-create-response scenarios, 29.4 seconds. |
| `git diff --check` | Exit 0 after this update. |
| `git diff --cached --check` | Exit 2; reports staged trailing blank lines in `apps/web/src/upload/cancellation.ts` and `apps/web/src/upload/part-transfer.ts`. These were already in the index and were left unchanged to preserve it. |

This does not newly verify every heartbeat timing/cancellation interleaving, or completion/recovery. Chrome reused the configured local services; the browser suite passing is evidence for the exercised flows, not proof of PostgreSQL locking or all storage failure modes. The backend boundary findings listed above remain open. No independent review of this follow-up has occurred yet; keep completion/recovery gated.

To run the browser checks, start the configured local PostgreSQL, SeaweedFS and API services per the [runbook](../runbook.md), then run `npm run test:upload-browser`. To run the focused browser unit suite, use `npm run test --workspace apps/web` (the environment may require approved process-spawn access). No files were staged or committed for this follow-up.

## Independent review of browser readability and contracts

Date: 2026-12-03. Reviewed the actual source, new contracts/parsers, API/controller tests and staged/unstaged changes. Readability has improved: the transfer entrypoint delegates batch retry, URL loading, attempt settlement and heartbeat lifetime to named operations; contracts no longer point back to the controller; UI actions are expanded; response parsing now validates unknown data. These are responsibility improvements, not merely file movement. Backend boundary migration is still pending and was not included in this acceptance assessment.

The follow-up is **not accepted yet**, because two behavioral regressions were reproduced. They are not hypothetical style objections.

### Open finding: pause returns before sibling PUT settlement

Location: `apps/web/src/upload/part-transfer.ts:179`, before `await batchAttempt.settle()` at line 183. The catch cancels the batch but immediately throws when the caller signal is aborted. A cancellation request is not evidence that all PUT promises have settled. `useUpload` can consequently clear busy state and permit another operation while an old sibling is still pending.

A separate in-process harness imported the real `transferParts`, used a two-part File, stubbed the API and made one PUT reject promptly on abort while the other delayed its rejection until explicitly released. It then started a second operation after the first promise returned. No HTTP/storage calls were made. Observed:

```text
{"firstSettledBeforeSibling":true,"activeAfterPause":1}
{"peakPutsAfterImmediateRestart":3}
{"activeAfterCleanup":0}
```

Both operations were canceled and the delayed sibling was released; no resource remained active. This demonstrates the promise-lifetime/concurrency defect with a delayed adapter; it does not claim three real Chrome network PUTs were observed.

Required correction: always cancel and await every sibling before propagating caller cancellation or other failure. Keep this ordering visible. Add a regression with delayed abort settlement: the operation must not resolve/reject while a sibling remains pending, and a subsequent operation must preserve the two-PUT bound. The current sibling test injects a receipt failure, not caller cancellation, so it does not cover this path.

### Open finding: response-body failures lose cancellation and retry semantics

Location: `apps/web/src/upload/api.ts:241`. `response.json().catch(() => null)` discards every body-read failure. A canceled read becomes a nonretryable protocol error; a connection interrupted after successful headers does too. In a receipt response, that can bypass ambiguous-outcome reconciliation even though the mutation may already have succeeded. In the hook, an abort reported as a protocol error can display failure instead of paused status.

The same no-network harness called the real `uploadApi.reportReceipt` with a stub fetch response whose `json()` rejected first with AbortError, then with a transport TypeError. Observed:

```text
{"bodyError":"AbortError","reportedError":"UploadProtocolError","retryable":false,"message":"Upload part must be a JSON object."}
{"bodyError":"TypeError","reportedError":"UploadProtocolError","retryable":false,"message":"Upload part must be a JSON object."}
```

Required correction: preserve AbortError; classify interrupted body transport as UploadNetworkError; classify malformed JSON as UploadProtocolError. Keep HTTP error-body fallback deliberate rather than swallowing cancellation. Add parser/transport regressions for both failure classes and a receipt-body-loss regression that proves storage reconciliation precedes retransmission. Keep retries bounded and unexpected programming errors distinct from known transport failures.

### Verification and scope

Fresh `npm run build`, `npm run typecheck`, `npm run lint` and `npm run test --workspace apps/web` all exited 0; 15 web tests passed. The focused reproduction harness exited 0 and printed the failing-behavior observations above. Its output is not a passing regression test. Runtime checks used approved process access. Database/storage/core/API suites were not repeated because this follow-up changes browser code and HTTP documentation, not their implementations.

Fresh `npm run test:upload-browser` also exited 0: three real Chrome scenarios passed in 29.2 seconds. These are the existing hashing lifecycle, reload/resume and lost-create-response scenarios; none covers delayed PUT cancellation settlement or response-body loss. The lifecycle scenario retains its Worker double, and the API container was reused rather than rebuilt. Passing these scenarios does not close either finding.

`git diff --check` exited 0 with CRLF warnings. `git diff --cached --check` reported existing staged extra blank lines at EOF in `cancellation.ts` and the staged `part-transfer.ts`; the index was preserved. This is distinct from the two application findings. No application source, dependencies or Git index was changed during this review.

Next bounded task at review time: repair the two findings and add the missing behavioral regressions, then re-review the browser follow-up before starting backend boundary migration or completion/recovery.

## Browser review findings corrected

Date: 2026-12-03. Both findings above were reproduced with new behavioral tests before changing production code.

- **Pause waits for sibling settlement:** The RED test delayed one PUT's abort settlement while its sibling rejected promptly. Before the fix, the upload promise settled while `activePuts` was still 1, so the test failed its assertion that pause remain pending. The catch path now aborts the batch, awaits `Promise.allSettled` for the original PUT/receipt requests, then propagates caller cancellation with `AbortError`. After GREEN, the test confirmed the upload stayed pending until the delayed sibling was released, active PUTs returned to zero, and a subsequent upload peaked at two concurrent PUTs.
- **Response-body failure classification:** RED tests showed an `AbortError` and a transport `TypeError` both became nonretryable `UploadProtocolError`s. The request parser now preserves cancellation, maps a successful response's `TypeError` body-read failure to retryable `UploadNetworkError`, and maps malformed JSON (`SyntaxError`) to nonretryable `UploadProtocolError`. For non-2xx responses only, malformed or unreadable JSON deliberately falls back to the known HTTP status; cancellation and unexpected error types still propagate.
- **Ambiguous receipt response:** A new test composes the real `uploadApi`, storage PUT adapter and `transferParts`. Storage accepts the part, receipt-body reading fails with `TypeError`, then the client GETs the stored parts and finds the part. The asserted event order contains one storage PUT, receipt loss and reconciliation GET; no retransmission occurs.

The failing-before-fix checks were observed: delayed-pause assertion got `true` instead of `false`; body cancellation/transport were reported as `UploadProtocolError`; and the receipt-loss test failed before reaching storage reconciliation. After the fixes, the focused set and full web suite passed.

| Command | Result |
|---|---|
| `npm run build` | Exit 0; Vite transformed 27 modules. |
| `npm run typecheck` | Exit 0; source and all no-emit test projects. |
| `npm run lint` | Exit 0. |
| `npm run test --workspace apps/web` | 21/21 pass, including six new regression/contract tests; four failed before the production fixes. |
| `npm run test:upload-browser` | 3/3 pass in Chrome, 30.0 seconds. |
| `git diff --check` | Exit 0. |
| `git diff --cached --check` | Still reports the two already-staged extra blank lines documented above; index unchanged. |

This follow-up uses controlled fetch/PUT adapters for response-body and delayed-abort edge cases, plus the configured Chrome scenarios for broader regression coverage. It does not newly verify every browser/network cancellation interleaving or backend/database behavior. Backend application/adapter migration and completion/recovery remain outside scope. The subsequent independent re-review below closes these two findings only; it is not approval of the whole codebase's maintainability.

## Independent confirmation of browser review fixes

Date: 2026-12-03. Re-read the changed cancellation/response-body branches and the new regressions. A separate read-only reviewer checked the same corrections and found no new blockers. The coordinating reviewer independently reran the earlier failing-behavior harness with controlled adapters. Both original findings are closed within this bounded scope; no new blocking finding was identified in these corrections.

The batch catch now cancels all siblings, awaits their original PUT/receipt request chains and only then propagates caller cancellation. The response parser preserves AbortError before HTTP-error fallback, distinguishes malformed successful JSON from interrupted successful body reads, and deliberately retains known HTTP status if a non-2xx body is malformed/unreadable. The new lost-receipt-body test asserts one PUT followed by reconciliation, not merely an error class.

Fresh independent no-network harness output:

```text
{"firstSettledBeforeSibling":false,"activeWhilePausePending":1}
{"activeAfterPause":0}
{"peakPutsAcrossPauseAndRestart":2,"activeAfterCleanup":0}
{"bodyError":"AbortError","reportedError":"AbortError","retryable":null}
{"bodyError":"TypeError","reportedError":"UploadNetworkError","retryable":true}
{"bodyError":"SyntaxError","reportedError":"UploadProtocolError","retryable":false}
```

The harness delayed one sibling's abort settlement, checked that pause remained pending, explicitly released it, then started another transfer. All operations/timers were cleaned up. This proves the tested promise ordering with controlled adapters, not every browser/network cancellation interleaving.

Fresh verification:

| Command | Actual result |
|---|---|
| `npm run build` | Exit 0; 27 frontend modules |
| `npm run typecheck` | Exit 0; source and test projects |
| `npm run lint` | Exit 0 |
| `npm run test --workspace apps/web` | 21 passed |
| `npm run test:upload-browser` | 3 passed in Chrome, 32.5 seconds |
| Independent reproduction harness | Exit 0; output above confirms both corrections |
| `git diff --check` | Exit 0 with existing CRLF warnings |
| `git diff --cached --check` | Existing staged extra EOF blank lines in `cancellation.ts` and staged `part-transfer.ts`; index preserved |

The first build attempt failed because `tsc`/`vite` were missing. `npm ci --ignore-scripts` restored the locked dependencies successfully (266 packages added, 274 audited, 48 seconds); no package manifest/version/lockfile was changed by this review. Subsequent build/tests worked with the available platform binaries; no install script was enabled. Runtime checks requiring subprocess/browser access used approved elevation. No running processes or containers were stopped or rebuilt.

Chrome reused the configured API and existing local services; its lifecycle check still holds hashing with a Worker double. These scenarios supplement the focused adapter-based regressions; response-body loss and delayed sibling cancellation were not newly injected into real Chrome networking. Backend SQL/storage/API implementation suites were not rerun for this browser-only fix. No broader recovery, heartbeat timing, performance or complete SOLID compliance is claimed.

Readability assessment remains bounded: named batch/reconciliation/heartbeat operations, explicit browser contracts and a React lifecycle hook improve the browser module's responsibilities. Core's concrete DB/storage dependencies, route admission policy and HTTP-shaped core errors remain pending. Next: the separate backend application/adapter migration in the handoff. No application source or Git index was edited during re-review; documentation status/evidence were updated.

## Backend application and adapter boundary

Date: 2026-12-03. Scope: current upload application operations only. Completion/recovery, worker job processing, and unrelated DB operations remain outside this migration.

`packages/core/src/uploads/contracts.ts` now owns the upload record/state types, `UploadRepository`, minimal `UploadStoragePort`, and capacity probe. `packages/core/src/uploads/errors.ts` defines transport-independent failures. `packages/core/src/uploads.ts` has no DB or storage package imports; it coordinates admission, replay, the 10 GiB headroom rule, initialization ownership, part receipts, URLs and heartbeat through those ports. If a capacity probe fails or reports insufficient space, core checks for a concurrent same-key replay before rejecting a new admission. Replay skips the capacity probe.

`packages/db/src/upload-repository.ts` maps the existing Knex operations into the core repository and translates known persistence errors into domain codes. Existing SQL, row locks, transactions, ownership checks and reservation semantics were not rewritten. The S3 storage object satisfies the core storage port structurally. API startup wires the adapters; routes parse HTTP input and invoke core, and `problems.ts` maps domain codes to the existing HTTP status/problem contract. PostgreSQL readiness remains a direct infrastructure probe. The worker has no upload consumer yet, so no unused worker wiring was added. Core has no runtime dependency on `@video-streaming/db` or `@video-streaming/storage`; DB depends on core for its adapter contract.

The new policy tests cover replay bypassing an unavailable capacity probe and fail-closed behavior for a new admission below 10 GiB. The first attempt to run the new tests before implementation failed at module resolution because the planned contract files did not yet exist; this was setup RED, not a demonstrated failing business assertion. Do not treat it as behavioral RED evidence. Existing real-PostgreSQL/SeaweedFS integration tests and the added API replay regression provide the post-change evidence below.

| Command | Actual result |
|---|---|
| `npm run typecheck` | Exit 0; production projects and all configured no-emit test projects. |
| `npm run lint` | Exit 0. |
| `npm run build` | Exit 0; all workspaces, including Vite build. |
| `npm run test --workspace packages/db` | 7/7 passed against isolated PostgreSQL, including reservation/ownership/migration tests. |
| `npm run test --workspace packages/core` | 6/6 passed; policy tests include replay before/during failed capacity reads and fail-closed new admission, plus real PostgreSQL and SeaweedFS initialization tests. |
| `npm run test --workspace apps/api` | 11/11 passed against PostgreSQL, SeaweedFS and HTTP, including same-key replay when a second capacity reading would fail. |

The first non-elevated Node test invocation failed with `spawn EPERM` because the Node test runner spawns subprocesses in this environment. The approved elevated rerun completed. An initial API run also exposed that the old problem-middleware test supplied a database-specific validation error directly; the test now supplies the core domain error expected at the HTTP boundary, and the API suite passes. The test was adjusted to the new layer contract; no error behavior was dropped.

These checks establish the tested current upload boundary and preserve the existing atomic database implementation under its integration tests. They do not independently re-review the full diff, exercise worker jobs, verify upload completion/recovery, or rerun Chrome. Request an independent review before returning to the gated completion/recovery work.

## Independent review of backend layer boundaries

Date: 2026-12-03. Compared the actual working-tree core contracts/use cases, DB adapter, HTTP routes/error mapping, startup wiring, manifests and TypeScript project references with the code-organization conventions and handoff. A separate read-only reviewer examined persistence/ownership/error behavior and found no additional concrete functional regression. SQL bodies and transactional boundaries were not rewritten. The layer migration is improved but **not fully accepted**: one transport responsibility remains in core, and the workspace graph still has a test dependency cycle.

### P2: application core still owns the HTTP session presenter

`packages/core/src/uploads.ts:27` implements `publicView`, including the literal `/api/v1/upload-sessions/...` path at line 32. `UploadSessionView` and the `view` result are exported from core and returned by both create/read operations. Removing Express imports and HTTP status from domain errors did not remove this HTTP presentation responsibility. Changing an API prefix or introducing another transport still requires changing core; non-HTTP callers receive an API-specific status URL.

Required correction: return a safe application result with domain/application fields from core, without HTTP endpoint paths. Put the HTTP response presenter, date serialization and status URL construction in the API boundary. Keep the public JSON/OpenAPI response unchanged. A sanitized application result is appropriate; do not return storage upload IDs, owner tokens or source keys to the browser. Retain closed state typing instead of widening the application result to `state: string`. Add focused API assertions for the unchanged response and an application-level check that does not rely on an HTTP route.

### P3: production dependency inversion leaves a workspace test cycle

`packages/core/package.json:18` declares `@video-streaming/db` as a devDependency while `packages/db/package.json:19` declares core as a production dependency. Thus the workspace graph is core → DB → core, despite one-way production imports/project references. The convention explicitly disallows circular workspace/project-reference dependencies. Integration tests currently live inside the core package and import concrete DB/storage, so they recreate the coupling in the development graph.

A read-only manifest check produced:

```text
{"coreToDb":"*","dbToCore":"*","workspaceCycle":true,"productionCoreToDb":null}
```

This is an architectural/maintenance finding, not an observed runtime failure. Move cross-adapter integration checks to a composition-level test location/project that depends on core, DB and storage without creating a reverse core dependency. Keep pure policy tests in core. Preserve the real initialization/ownership regressions and update test scripts, test compiler references and evidence paths. Do not resolve the cycle by dropping tests or adding casts. No new production service or DI framework is needed.

### Fresh verification and remaining scope

| Command | Actual result |
|---|---|
| `npm run build` | Exit 0; 27 frontend modules |
| `npm run typecheck` | Exit 0; production and test projects |
| `npm run lint` | Exit 0 |
| `npm run test --workspace packages/db` | 7 passed; real isolated PostgreSQL |
| `npm run test --workspace packages/storage` | 1 passed; real SeaweedFS |
| `npm run test --workspace packages/core` | 6 passed; 3 policy and 3 real PostgreSQL/SeaweedFS initialization checks |
| `npm run test --workspace apps/api` | 11 passed; real PostgreSQL/SeaweedFS and source HTTP app |
| `npm run test --workspace apps/web` | 21 passed |
| Workspace dependency inspection | Test dependency cycle confirmed as above |
| `git diff --check` | Exit 0 |
| `git diff --cached --check` | Existing staged extra EOF blank line in `apps/web/src/upload/cancellation.ts`; index preserved |

All 46 behavioral tests passed. Runtime suites used approved access for Node subprocesses/local services. No Chrome suite was rerun in this backend review; the fresh API tests exercise the newly wired source app rather than a stale container image. No dependencies, application code, processes, containers or Git index were modified by this review. Documentation status and evidence were updated only.

The review confirms meaningful improvements: admission/replay/headroom decisions are in application code; current core production imports no concrete DB/storage; error status mapping is in the API; DB adapter wraps the existing atomic operations and the repository contract does not expose Knex. It does not establish that every code-quality goal is complete. Other DB bootstrap/job responsibilities in the existing barrel were not reorganized in this upload-only migration; completion/recovery and worker consumers remain outside scope.

### Corrections to the independent review findings

Date: 2026-12-03. Both findings above are corrected in the working tree.

The core result is now `UploadSessionDetails`: camelCase application fields, `Date` expiration and the closed `UploadSessionState` union. It includes no HTTP path or storage internals. `createUploadSession` adds only the replay flag. The API route presents this result as the unchanged public JSON, including ISO `expires_at` and `/api/v1/upload-sessions/{id}`. Core policy tests assert the application result keys/state/Date without starting HTTP; the API integration test asserts the exact response keys and status URL.

The three PostgreSQL/SeaweedFS initialization ownership tests moved from `packages/core/test` to `apps/api/test/core-uploads.test.ts`, where composition already depends on core, DB and storage. Core now has only pure policy tests; its manifest has no DB/storage devDependencies and its test compiler project has no DB/storage references. The DB adapter retains its one-way production dependency on core. Manifest and project-reference inspection reports no core-to-DB edge or test-project cycle.

Fresh verification after these corrections:

| Command | Actual result |
|---|---|
| `npm run typecheck` | Exit 0; production and all test compiler projects. |
| `npm run lint` | Exit 0. |
| `npm run build` | Exit 0; all workspaces and Vite. |
| `npm run test --workspace packages/db` | 7/7 passed against isolated PostgreSQL. |
| `npm run test --workspace packages/core` | 3/3 pure policy tests passed. |
| `npm run test --workspace packages/storage` | 1/1 passed against SeaweedFS. |
| `npm run test --workspace apps/api` | 14/14 passed, including all three moved PostgreSQL/SeaweedFS ownership tests and unchanged public HTTP response assertions. |
| Workspace manifest/project-reference inspection | `coreToDb: null`; DB depends on core; core production and test projects have no DB/storage references. |
| `git diff --check` | Exit 0. |
| `git diff --cached --check` | Reports only the pre-existing staged extra EOF blank line in `apps/web/src/upload/cancellation.ts`; index preserved. |

The prior independent review identified the two findings; these corrections have not yet received another independent review. The suites establish the tested upload application/API behavior and integration-test placement, not worker jobs or completion/recovery. Do not resume completion/recovery until the backend boundary correction is independently re-reviewed.

### Independent confirmation of backend boundary corrections

Date: 2026-12-03. Reviewed the actual core result/presenter changes, route calls, source/test dependency graph, lockfile and relocated initialization tests. A separate read-only reviewer also found no new blocker within these two corrections. Both original backend findings are closed for the reviewed upload boundary.

- Core returns a sanitized `UploadSessionDetails` application result: camelCase fields, Date expiration and the closed state union. It no longer constructs the HTTP status URL. API's local `presentUploadSession` owns JSON field names, ISO serialization and the route path, and is used by both create and read routes. No owner token, source key or storage upload ID is exposed.
- Core has no DB/storage dependency in either its manifest or its test compiler references. The workspace graph, including development dependencies, has no cycles. All three moved initialization/ownership tests match the previously staged originals after updating only their two relative import paths; they remain covered by API's test glob/compiler project.

Independent structural checks:

```text
MovedTestsEqualAfterPathUpdates: True
{"workspaceCycles":[],"coreEdges":[],"coreTestReferences":[]}
```

Fresh independent runtime verification:

| Command | Actual result |
|---|---|
| `npm run build` | Exit 0; 27 frontend modules |
| `npm run typecheck` | Exit 0; production and test projects |
| `npm run lint` | Exit 0 |
| `npm run test --workspace packages/db` | 7 passed; real isolated PostgreSQL |
| `npm run test --workspace packages/storage` | 1 passed; real SeaweedFS |
| `npm run test --workspace packages/core` | 3 pure application-policy tests passed |
| `npm run test --workspace apps/api` | 14 passed; includes the 3 moved initialization/ownership tests and public-response assertions |
| `npm run test --workspace apps/web` | 21 passed |
| `git diff --check` | Exit 0 |
| `git diff --cached --check` | Existing staged extra EOF blank line in `apps/web/src/upload/cancellation.ts`; index left unchanged |

All 46 tests passed. Node subprocess/local-service suites used approved runtime access. An initial structural-check helper failed because Node could not spawn Git (`spawnSync git EPERM`), before producing its result; rerunning the same comparison through PowerShell and a filesystem-only Node graph check produced the outputs above. This was a helper setup failure, not an application regression.

No Chrome scenario was rerun in this backend-only correction review. Fresh source API tests, not the old container image, verify the changed presenter. Tests do not establish every race, complete SOLID compliance or unrelated code quality. Core's port-based upload operations, API transport mapping and DB's existing atomic operations now satisfy the two reviewed boundary corrections. Worker jobs, completion/recovery, other database module organization and performance remain outside this acceptance.

No application source, dependencies, process/container state or Git index was modified during re-review. Documentation status/evidence were updated only. Next feature: upload completion and recovery under the existing bounded upload plan; this review did not implement or verify that feature.
