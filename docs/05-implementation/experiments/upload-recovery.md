# Upload recovery implementation evidence

## Scope and result

The worker discovers up to five ownerless or lease-expired upload sessions in `CREATING`, `COMPLETING`, `UPLOADING` and `EXPIRING`, then runs the existing initialization, completion or expiration operation sequentially. Candidate eligibility, upload-rights deadlines, claims and final writes use PostgreSQL time. Expired `CREATING` sessions cannot be revived. The worker polls every five seconds, uses 5/10/20/30-second failure backoff, and awaits active work at shutdown.

Expiration is implemented with durable phases `ABORTING_UPLOADS`, `UPLOADS_REVOKED` and `SOURCE_CLEANED`. It lists and aborts every multipart upload for the exact deterministic key, checks for an assembled source, deletes only an unqueued upload source, and keeps the reservation while a signed-URL rights deadline remains. Finalization atomically expires session/video and releases that session's reservation only after the phase and deadline guards pass. A failed storage call or uncertain object keeps the row recoverable in `EXPIRING`.

The configured SeaweedFS revocation proof, PostgreSQL race/ownership suite, API recovery integration and worker child-process restart checks passed on 2026-12-11. The previously deferred browser acceptance remains open.

## Environment limits

Earlier, on 2026-12-10, `docker compose ps` returned:

```text
permission denied while trying to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine
```

At that time TCP connection attempts to `127.0.0.1:5433` (PostgreSQL), `127.0.0.1:8334` (SeaweedFS) and `127.0.0.1:3000` (API) timed out. On 2026-12-11 the configured PostgreSQL and SeaweedFS endpoints were available to the checks below. The browser suite has not been rerun.

Node 24.22.1 in this execution environment failed in `tsx` before test startup with `uv_os_get_passwd returned ENOMEM`. The checks below were run with a temporary `NODE_OPTIONS` preload that supplies only the OS username used to name `tsx` temporary directories; the preload was removed after each command and did not alter application or test behavior.

The configured storage image is SeaweedFS 4.55 (`compose.yaml`); the runtime Node version is 24.22.1.

## Historical checks (2026-12-10)

| Command | Result |
|---|---|
| `npm run build --workspace @video-streaming/core` | PASS |
| `npm run build --workspace @video-streaming/db` | PASS |
| `npm run build --workspace @video-streaming/worker` | PASS |
| `npm run build` | PASS, full workspace build |
| `npm test --workspace @video-streaming/core` | PASS, 16/16 |
| `npm test --workspace @video-streaming/worker` | PASS, 2/2 |
| `npm run typecheck` | PASS, source and test projects |
| `npm run lint` | PASS |
| `npm run test:upload-recovery` | BLOCKED in its DB stage after core 16/16 passed; 10 PostgreSQL-backed checks failed at `connect ECONNREFUSED 127.0.0.1:5433`, one lease-policy unit check passed; the chained worker stage was not reached (worker suite passed separately) |
| SeaweedFS revocation and process restart | Not run; services unavailable at that time |

## Recovery and expiration acceptance (2026-12-11)

| Command | Result |
|---|---|
| `node --env-file-if-exists=.env --import tsx --test tests/recovery/upload-restart.test.ts` | PASS, 3/3 against configured SeaweedFS: abort rejected a held PUT and an unexpired URL retry; URL expiry alone still allowed an accepted PUT; sibling multipart uploads and an assembled source required separate reconciliation. |
| `npm test --workspace @video-streaming/db` | PASS, 14/14, including PostgreSQL migration rollback/reapply, separate-connection heartbeat/completion races, stale expiration ownership and candidate discovery. |
| `node --env-file-if-exists=.env --import tsx --test apps/api/test/upload-recovery.test.ts` | PASS, 5/5 against an isolated PostgreSQL schema and configured SeaweedFS, including initialization/completion and expiration after storage outage while signed URL rights remain valid. |
| `npm test --workspace @video-streaming/api` | PASS, 31/31, including the child-worker restart tests and the existing API upload/completion regressions. |
| `npm test --workspace @video-streaming/storage` | PASS, 1/1 against configured SeaweedFS. |
| `npm test --workspace @video-streaming/web` | PASS, 30/30 upload/resume/completion client tests. |
| `node --env-file-if-exists=.env --import tsx --test apps/api/test/upload-process-restart.test.ts` | PASS, 2/2 using a child worker and UUID PostgreSQL schema: it recovered creation and completion without an API/browser process; a replacement resumed expiration after the old worker was killed during an intercepted abort request and the test made its persisted lease eligible. Reservation, zero-attempt job, idle slot and stale-token assertions passed. |
| `npm test --workspace @video-streaming/core` | PASS, 20/20. One test fixture was corrected to supply the now-required expiration lease-release method after its first run failed with `repository.releaseExpirationLease is not a function`. |
| `npm test --workspace @video-streaming/worker` | PASS, 3/3, including bounded backoff, active batch settlement and cancellation of the poll timer on shutdown. |
| `npm run build` | PASS, all workspaces. |
| `npm run typecheck` | PASS, source and test projects. |
| `npm run lint` | PASS after adding recovery tests to ESLint's default-project list and raising its file threshold from 24 to 26. |
| `npm run test:upload-browser` | Not run; prior user deferral remains in force. |

### Revocation behavior established by the storage check

With a held accepted PUT, SeaweedFS `AbortMultipartUpload` caused the PUT and a retry of its still-valid presigned URL to return 404 `NoSuchUpload`; listing then returned no multipart uploads and `HeadObject` returned 404. A separate check showed that a PUT accepted before its URL deadline completed with 200 after that deadline when no abort occurred. Therefore URL expiry alone is not treated as revocation. A third upload on the same deterministic key survived aborting its sibling, and completing that upload produced an object even though aborting its completed upload ID returned `NoSuchUpload`.

The persisted `upload_rights_until` is the maximum deadline of any issued part URL, bounded by session expiry, recorded before signing. Cleanup may revoke multipart uploads and remove an unqueued source while this deadline is future, but retains `EXPIRING` and the reservation in `SOURCE_CLEANED`; only a later scan after the deadline can finalize. `NoSuchUpload` for one ID is not sufficient: every upload for the key and the source object are checked separately.

The first worker unit run caught a timer-ordering `ReferenceError`; the wait helper was corrected, then the worker suite passed. Unit tests cover finite dispatch, per-session failure visibility, bounded backoff and cancellation. Real database/storage and child-process checks are recorded above; they do not establish the browser's deferred temporary-path acceptance.

## Shared upload policy constants

Runtime upload/video states, recovery phases/kinds, domain error codes, identity algorithm, source MIME type, admission limits, part sizing, processing attempt cap, lease limits, URL/inactivity lifetime, storage timeout, recovery batch size and worker cadence are centralized in `packages/core/src/uploads/constants.ts`. Core owns these values; the API, DB adapter and worker import them. HTTP status codes and API-only settings/errors are in `apps/api/src/constants.ts`. SQL uses bind parameters for the status constants in candidate discovery and upload-rights/heartbeat operations. Migrations and the OpenAPI contract remain explicit durable/public schema declarations and must be updated alongside runtime constants when those contracts change.

After this refactor, these commands passed on 2026-12-12:

- `npm.cmd run build`
- `npm.cmd run typecheck`
- `npm.cmd run lint`

The upload, PostgreSQL/SeaweedFS and process-restart tests were not rerun after the constants-only refactor. Their earlier results above remain historical evidence; the browser acceptance remains open. Build/typecheck/lint do not prove runtime SQL binding or storage behavior.

## Review corrections: late initializer artifacts and storage PUT evidence

An initializer now renews its database lease after an empty multipart listing and immediately before `createMultipart`. A lost owner returns the current session without creating storage state. The database recovery scan keeps every `EXPIRED` session eligible, regardless of `storage_upload_id`; terminal cleanup lists the exact source key and aborts both listed uploads and the persisted ID without changing the already-released capacity reservation. This also covers a stale initializer A creating after replacement initializer B attached its ID and expiration finalized.

The SeaweedFS held-PUT test now sends `Expect: 100-continue` and waits for SeaweedFS's `100 Continue` response before aborting. The prior `request.write` callback only showed that bytes reached the client transport and was not sufficient acceptance evidence.

On 2026-12-12, the core and worker loader suites passed 25/25 with a temporary preload supplying only the OS username required by tsx. The core regressions cover a stale initializer after losing ownership and terminal cleanup that aborts both the late listed upload and initializer B's persisted upload ID. `npm.cmd run typecheck` and `npm.cmd run lint` also passed. The focused PostgreSQL candidate regression reached its setup but failed with `ECONNREFUSED 127.0.0.1:5433`; PostgreSQL claim/candidate behavior therefore remains unverified. SeaweedFS refused `127.0.0.1:8334`, so the revised `100 Continue` synchronization remains unverified against SeaweedFS. PostgreSQL integration and process restart checks remain unverified for these corrections. Browser acceptance remains open.

## Learner notes and next checks

### Acceptance rerun with unavailable services (2026-12-12)

`docker compose ps` could not access `//./pipe/docker_engine` (Access is denied). TCP checks to PostgreSQL `127.0.0.1:5433` and SeaweedFS `127.0.0.1:8334` failed. The unmodified test commands first failed before test startup because Node 24.22.1 reported `uv_os_get_passwd returned ENOMEM`; reruns used a temporary Node preload overriding only `os.userInfo` for tsx's temporary directory naming.

With that workaround, `npm.cmd run test:upload-recovery` passed core 22/22, then its database stage passed 1/15 and failed 14 connections with `ECONNREFUSED 127.0.0.1:5433`; the chained worker stage did not run. The combined `node --env-file-if-exists=.env --import tsx --test tests/recovery/upload-restart.test.ts apps/api/test/upload-process-restart.test.ts` could not exercise restart or revocation: PostgreSQL and SeaweedFS connections were refused. The API restart test also reported a teardown `TypeError` reading `destroy` after database setup failed; this fixture failure remains to be investigated. These results do not replace the earlier successful runtime evidence or establish acceptance of the latest corrections.

`npm.cmd run test:upload-browser` with the same workaround passed its cleanup regressions 2/2, then PostgreSQL setup reported `ECONNREFUSED 127.0.0.1:5433`. The command remained running and was interrupted; browser acceptance is incomplete.

### Rerun with services available (2026-12-12)

Both loopback ports responded after the services were started. Docker CLI still reported access denied to its configuration and named pipe in this execution environment; this does not imply the services were stopped. `npm.cmd run build` passed. With the temporary tsx username preload described above, the combined real SeaweedFS revocation and worker restart command passed 5/5. `npm.cmd run test:upload-recovery` initially failed one PostgreSQL test because its fixture attempted six simultaneous waiting reservations. The fixture now creates its expired session first and releases its reservation, matching the terminal state. The rerun passed core 22/22, PostgreSQL 15/15 and worker 3/3. This also confirms the earlier teardown error did not occur with successful setup, but does not fix that failure path.

The browser command passed cleanup checks 2/2, started four browser cases and reported all four failed immediately; it remained running during teardown and was interrupted before the detailed failure report. Browser acceptance and the precise failure cause remain open.

`CREATING` and `COMPLETING` already have durable intent and token-guarded operations. The worker only finds eligible rows and hands them to those same operations; it does not invent a second initialization or completion algorithm. The database index supports scanning lease-eligible rows, and the worker storage endpoint in Compose uses the internal service DNS name.

Recovery now has unit, PostgreSQL, SeaweedFS and child-process evidence. The restart test uses test-owned storage keys and a UUID schema; it kills the worker while abort is held at a local proxy, expires the persisted lease through PostgreSQL after confirming the process is dead, then starts a replacement. Next run the previously deferred `npm run test:upload-browser` acceptance with cleanup regressions first. Keep browser acceptance open until that command passes.
