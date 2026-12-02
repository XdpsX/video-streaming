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

This initial slice does not resume after reload, complete uploads, create processing jobs or play video. Its real-browser evidence and exact limits are recorded in [initial upload evidence](experiments/upload-initial-upload.md). The browser run confirmed three parts for a 34,000,000-byte fixture and at most two concurrent storage PUTs.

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
