# Local Development Runbook

## Requirements

- Node.js 24 LTS and npm 11.
- Docker Desktop with the Linux engine and Docker Compose.
- Chrome for the SeaweedFS browser multipart experiment.

The Compose ports bind to `127.0.0.1`. PostgreSQL and SeaweedFS data use named volumes; normal start/stop/restart commands below preserve them. Do not run `down -v` for this project.

## Install and start

From the repository root in PowerShell:

```powershell
npm ci
npm run typecheck
npm run build
npm run lint
if (!(Test-Path .env)) { Copy-Item .env.example .env }
docker compose --env-file .env up --build -d
docker compose ps
npm run migrate:latest --workspace packages/db
```

Local environment checks passed on 2026-12-02: services started, PostgreSQL `18.6` became healthy, API readiness returned `ready`, and the recorded Chrome multipart/integrity/signature/expiry/restart checks passed. See the experiment record for evidence and the distinction between the original browser run and later reviewer checks.

Check API liveness and readiness:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/health/live
Invoke-RestMethod http://127.0.0.1:3000/health/ready
```

The ignored local `.env` maps PostgreSQL to host port `5433` and SeaweedFS to `8334`, because `5432` was already occupied. Only `.env.example` belongs in source control. Inside Compose, API-to-PostgreSQL traffic still uses `postgres:5432`; SeaweedFS inside Compose still uses `storage:8333`. The API mounts the existing SeaweedFS data volume read-only at `/storage-data` to measure intake headroom; it does not read or serve media from that mount. The mapped ports are configurable in `.env` and remain bound to loopback.

`live` reports that the API process answers. `ready` runs a bounded PostgreSQL `select 1` and returns HTTP 503 if the database cannot be reached; it does not probe SeaweedFS on each request. The recorded SeaweedFS browser checks are in the [storage experiment](experiments/local-runtime-and-storage.md).

## Initial upload UI

The API container builds the React frontend and serves it at `http://localhost:3000/`. After starting Compose, open that address in Chrome, enter a title, select an MP4 and choose **Start upload**. The browser hashes the file incrementally, then sends multipart bytes directly to SeaweedFS; the API records and verifies part receipts. Keep the page open until it reports that all parts are stored and verified.

For local UI development, start the API/DB/storage first, then run `npm run dev:web` in a second terminal and open `http://127.0.0.1:5173/`. Vite proxies API requests to port 3000; storage CORS already allows the Vite origin. Rebuild the API image after frontend or API source changes before checking the built UI through port 3000:

```powershell
npm run build
docker compose --env-file .env up --build -d api
```

## Resume an interrupted upload

Start/Resume disable overlapping actions while busy. Pause cancels the current operation; unmount also aborts it and releases the hash worker. Reselect the same file to resume a saved session. For compiler coverage of source and tests, run `npm run typecheck`; `npm run typecheck:tests` runs only the no-emit test projects. See [code-quality evidence](experiments/code-quality.md).

Open the web app after an interrupted upload. Reselect the original file and choose **Resume saved upload**. The browser recomputes the full-file SHA-256 before calling session/part APIs. A mismatch stops before any storage request. For a matching file, the API reconciles current SeaweedFS parts with PostgreSQL receipts, and the browser sends only missing parts. If a PUT response is ambiguous, the client settles sibling requests and checks actual storage before retrying; a valid stored part is recorded without retransmission. Retries are bounded to three batch attempts. A lost create response preserves the original title and idempotency key; the same file content is matched by SHA-256, filename and size, not its mutable last-modified timestamp. A COMPLETING session is polled; an expired session is not revived. Resume has real Chrome evidence for this local configuration; see [resume evidence](experiments/upload-resume.md).

## Complete an upload

After every part is confirmed, choose **Complete upload**. The browser rechecks the selected file identity and current part receipts, then asks the API to persist a COMPLETING intent. The API checks actual part numbers and sizes, assembles the object, streams it to verify the declared size and SHA-256, and commits the session, QUEUED video, one job and reservation transfer in one PostgreSQL transaction. Repeated requests observe the same session/job. A missing part returns the live session to UPLOADING without extending its original expiration; a source identity mismatch marks the upload FAILED and releases its session reservation. QUEUED means the bytes were verified and admitted for validation; it does not mean the file is playable.

The API process performs one bounded reconciliation attempt after persisting intent. If storage or the database result remains uncertain, the page shows pending completion and allows retrying the same session. The worker scans ownerless or lease-expired `CREATING`/`COMPLETING` sessions and expired `UPLOADING`/`EXPIRING` sessions. Expiration aborts every multipart upload for the deterministic key, reconciles an assembled source, and keeps `EXPIRING` plus its reservation until the last issued part URL deadline passes. It polls every five seconds, backs off after batch failures, and waits for active work on shutdown. PostgreSQL/SeaweedFS behavior has local test coverage; process-restart acceptance remains unverified. See [recovery evidence and limits](experiments/upload-recovery.md) and [completion acceptance](experiments/upload-completion.md#chrome-completion-acceptance-and-test-isolation).

Run the worker directly with `npm run dev:worker`, or start the Compose `worker` service after applying database migrations. Compose points the worker at the internal SeaweedFS endpoint. Run `npm test --workspace @video-streaming/worker` for scheduler/shutdown tests and `npm run test:upload-recovery` for the core, PostgreSQL and worker suites; the latter requires the configured local PostgreSQL endpoint. Run `node --env-file-if-exists=.env --import tsx --test tests/recovery/upload-restart.test.ts` for SeaweedFS signed-URL/abort behavior and `node --env-file-if-exists=.env --import tsx --test apps/api/test/upload-process-restart.test.ts` for test-owned worker child-process recovery against a UUID schema. These checks require a successful build and configured local PostgreSQL/SeaweedFS services.

To reproduce the browser check, start PostgreSQL and SeaweedFS as described above, ensure Google Chrome is installed, keep ports 5173 and 3001 free, then run:

```powershell
npm run test:upload-browser
```

The suite starts Vite on loopback port 5173 and the actual API on loopback port 3001, backed by a temporary UUID PostgreSQL schema and real configured storage. It does not use the development API's sessions or capacity tokens. The browser API uses a fixed 20 GiB capacity probe; physical disk admission is covered separately. Teardown aborts unfinished multipart uploads and deletes sources owned by its schema, then drops that schema; it preserves existing development uploads. Large resume fixtures use temporary disk files that are removed after the tests. The suite refuses to reuse an existing Vite server so its proxy cannot silently target the development API.

Before starting Playwright, this command runs the storage-cleanup failure-path regression tests. Run only those checks with `npm run test:upload-cleanup`.

The resume scenario injects a 403 expired-URL response at the browser boundary; it does not establish SeaweedFS expiry behavior in that exact flow. Completion uploads three parts through Chrome, verifies the actual source size/SHA-256, repeats completion and checks one queued zero-attempt job, reservation transfer and an idle execution slot. Two earlier runs passed 4/4, but the latest completion fixture now uses a temporary disk path and has not completed a browser run; the latest attempt stopped before Chrome because PostgreSQL was unavailable. See the [latest evidence](experiments/upload-completion.md#e2e-setup-cleanup-failure-path-hardening).

Job execution and playback are not implemented. Initial-upload evidence and limits are in [initial upload evidence](experiments/upload-initial-upload.md).

## SeaweedFS browser spike

Keep the Compose services running. In another PowerShell terminal:

```powershell
npm run spike:storage
```

Open `http://localhost:3100` in Chrome and:

1. Select **Run three-part upload**. It sends two 5 MiB parts and one 256 KiB part from the browser, reads the exposed ETags, completes the multipart upload through the API, then compares the downloaded object SHA-256 and byte count.
2. Select **Check tampered and expired URLs**. Both requests must fail at SeaweedFS authentication. The expiry check waits 1.5 seconds after requesting a URL with a 1-second expiry.
3. Restart only SeaweedFS from another terminal with `docker compose --env-file .env restart storage`.
4. Return to Chrome and select **Check last object (after storage restart)**. It must still return the exact expected byte count and SHA-256.
5. Select **Clean up last object** when the evidence is recorded. It deletes only the identified spike object; it does not delete a volume or bucket.

The server page prints no presigned URLs. Experiment data uses the `m0-storage-spike/` key prefix in the project bucket. Browser CORS and ETag visibility are acceptance checks: an SDK-side success alone is insufficient.

## Media package and tool checks

Compose runs the compiled worker under init. Rebuild with `docker compose up -d --build worker` after source changes. Exit 75 means another worker or media child holds the shared lock. Wait for the old container to stop and retry startup. Never unlink the lock file or replace its volume to force entry. Host `npm run dev:worker` has no such guard and is for upload recovery only. See the [isolated supervision checks](experiments/media-job-runner.md#worker-process-lifetime).

Run `npm run test --workspace @video-streaming/db --workspace @video-streaming/worker` after building with a local PostgreSQL URL in DB_HOST_URL or DATABASE_URL. The DB tests need schema creation privileges. [Processing ownership checks](experiments/media-job-runner.md#processing-ownership-and-retries) use isolated schemas. The default worker still only runs upload recovery.

From the repository root, build the workspace before importing `@video-streaming/media`. The package exports the asynchronous process utility and `inspectLocalMedia`, which accepts one local file path plus its caller-owned workspace. Local inspection resolves symlinks before containment checks and runs both tools with network protocols disabled.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run test:media
node scripts/generate-media-fixtures.mjs .tmp/media-fixtures
node --import tsx --input-type=module -e "import { inspectLocalMedia } from '@video-streaming/media'; console.log(await inspectLocalMedia(process.argv[1], { workspace: process.argv[2] }));" .tmp/media-fixtures/valid-av.mp4 .tmp/media-fixtures
docker build -t video-streaming-media-check .
docker run --rm --network none video-streaming-media-check npm run test:media
docker run --rm --network none video-streaming-media-check ffmpeg -version
docker run --rm --network none video-streaming-media-check ffprobe -version
```

The image uses Node 24.22.1 with the base digest recorded in `Dockerfile`, Debian package `ffmpeg=7:5.1.9-0+deb12u1` and the archive sources in `infra/debian.sources` fixed at `20261211T000000Z`. Use `docker build --no-cache --progress plain -t video-streaming-media-check .` to verify a fresh dependency installation and workspace build. The snapshot sources retain Debian keyring signature verification and scope Release-expiry handling to the frozen entries. Changing dependency versions requires updating the snapshot and tool pin together. Fixture generation writes only to the requested directory; use a dedicated temporary directory and remove it only after retaining any evidence needed for review.

Building downloads dependencies; the Linux test commands run with networking disabled and create no service containers or data volumes. Windows skips the two Linux signal tests. If restricted execution reports `uv_os_get_passwd returned ENOMEM` from tsx, rerun the original command through the permitted elevated execution path or use the Linux image. Keep an unsuccessful invocation recorded alongside its successful rerun. [Media evidence](experiments/media-job-runner.md).

## Stop

```powershell
docker compose --env-file .env stop
```

This stops services and keeps the named PostgreSQL and SeaweedFS volumes. Do not use volume deletion as routine cleanup.

## Verified local environment and storage behavior

- PostgreSQL is healthy and API readiness returns `ready`.
- Chrome completed 3-part multipart upload with exposed ETags and byte/SHA-256 verification.
- Tampered and expired URLs returned the expected signature/expiry errors.
- The uploaded object survived a SeaweedFS restart and was then removed by its scoped spike cleanup.

See [the storage experiment record](experiments/local-runtime-and-storage.md) for the exact outputs. Measure resource use against the 16 GB target during later capacity work.

Run the worker test:media suite on Linux with PostgreSQL, SeaweedFS, ffmpeg and ffprobe available. The expanded suite also needs init to reap killed workers' children and a writable /run/media for the guard. Use the Docker command in [guarded runner restart evidence](experiments/media-source-runner.md#guarded-runner-kill-and-takeover-2026-12-14). It tests source inspection and restart through the encoder callback.
