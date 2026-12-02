# Local runtime and storage compatibility experiment

**Date:** 2026-12-01 (Asia/Bangkok); runtime follow-up 2026-12-02  
**Status:** Local scaffold, PostgreSQL/API readiness and the Chrome storage checks in this report passed. See the detailed run and acceptance sections below. This does not establish browser resume after reload, application upload routes or measured resource limits.
**Scope:** Build the four-service local scaffold and prepare a reproducible browser multipart spike. No application behavior beyond health endpoints was added.

## Environment observations

| Check | Command | Result |
|---|---|---|
| Node | `node --version` | `v24.22.1` |
| npm | `npm --version` | `11.19.1` |
| Docker CLI | `docker version` | Client `29.7.2`; server query failed: `permission denied while trying to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine` |
| Compose CLI | `docker compose version` | `Docker Compose version v5.5.1` |
| WSL | `wsl --status` | Access denied, `Wsl/EnumerateDistros/Service/E_ACCESSDENIED` |
| Host PostgreSQL port | `127.0.0.1:5432` TCP probe | Reachable, but project placeholder credentials failed read-only authentication with PostgreSQL error `28P01: password authentication failed for user "video_streaming"`. No schema or data was changed; this listener was not treated as a project database. |
| Host SeaweedFS port | `127.0.0.1:8333` TCP probe | Not reachable; no storage endpoint was available to the browser spike. |
| Project host ports | TCP probes for `127.0.0.1:3000`, `:5433`, `:8334`, `:3100` | All were unused when checked. The ignored local `.env` was created from `.env.example`; host mappings are API `3000`, PostgreSQL `5433`, SeaweedFS `8334`, and spike page `3100`. Browser S3 endpoint is `http://localhost:8334`. |
| Repo status before implementation | `git status --short` | Planning and design files were already staged by the user; no tracked files were modified before implementation. New implementation files remain unstaged. |

The initial Docker and WSL failures did not prove the daemon was stopped. Docker Engine access later succeeded from the approved elevated command context. No host security settings or Git index entries were changed.

## Selected initial pins

- Node runtime: `24.22.1` (locally installed LTS line).
- PostgreSQL image: `postgres:18.6` (updated to match the running PostgreSQL containers in `ecommerce` and `procureflow`).
- SeaweedFS image: `chrislusf/seaweedfs:4.55`.
- npm dependencies use exact versions in `package.json` and `package-lock.json`, including Express `5.3.0`, pg `8.23.1`, TypeScript `5.9.3`, Vite `8.4.0`, and AWS SDK S3 packages `3.1182.0`.

Version source checks: [Node.js release status](https://nodejs.org/en/about/previous-releases), [official PostgreSQL image tags](https://hub.docker.com/_/postgres/tags?name=18.6), [SeaweedFS 4.55 release](https://github.com/seaweedfs/seaweedfs/releases/tag/4.55), [Express npm package](https://www.npmjs.com/package/express), [Vite npm package](https://www.npmjs.com/package/vite), [TypeScript npm package](https://www.npmjs.com/package/typescript), [AWS SDK S3 client](https://www.npmjs.com/package/%40aws-sdk/client-s3).

These are selected pins, not proof that container images were pulled or that services interoperate. The API and worker use the same Node image; each is a separate Compose process. The worker remains a placeholder; durable job processing is not implemented.

## Commands and results

| Command | Result |
|---|---|
| `npm ci --ignore-scripts --no-audit --no-fund` | Passed; exact workspace lockfile installed (`234` packages). |
| `npm run build` | Passed; API and worker TypeScript builds plus Vite static build. |
| `npm run typecheck` | Passed; TypeScript project-reference build. |
| `npm run lint` | Passed after fixing Node globals in the spike server. |
| `node --check tools/storage-spike/server.mjs` | Passed. |
| Extracted browser module + `node --check` | Passed; this validates syntax only, not Chrome CORS or storage behavior. |
| `docker compose --env-file .env.example -f compose.yaml config --quiet` | Passed; Compose syntax and variable interpolation are valid. This does not access the Docker Engine. |
| `docker compose --env-file .env config --quiet` | Passed after creating the ignored local `.env`; local port mappings are accepted. |
| `git check-ignore .env` | Passed; `.env` is ignored and remains local. |
| Recursive local Markdown link check | Passed; 29 Markdown files, 183 local links, 0 missing. |
| `git diff --check` | Passed. User's existing Git index entries remain staged as before; implementation edits are unstaged. |
| API process on port `3009`; `GET /health/live` | HTTP 200, `{"status":"live"}`. |
| Same API with PostgreSQL deliberately pointed to `127.0.0.1:6543`; `GET /health/ready` | HTTP 503, `{"status":"not_ready","dependencies":{"postgres":"unavailable"}}`. This confirms fail-closed readiness behavior only; no PostgreSQL instance was involved. |
| Same API pointed to host `127.0.0.1:5432` using `.env.example` credentials | HTTP 503. A separate read-only `select 1` probe received PostgreSQL `28P01` for the placeholder password. The host listener is not verified as this project's database. |
| `docker version` (initial attempt) | Blocked on Docker API pipe permission; a later elevated invocation succeeded and reported Docker Desktop `4.90.0`, Engine `29.7.2`. |
| `wsl --status` | Blocked by WSL service access denial, exact error above. |

## Runtime follow-up (2026-12-02)

| Command/check | Result |
|---|---|
| `docker compose --env-file .env up --no-deps -d postgres` | Recreated only videostreaming PostgreSQL as `postgres:18.6`; the API, worker and SeaweedFS containers were already running. |
| `docker exec video-streaming-postgres-1 postgres --version` | `PostgreSQL 18.6`; container health is `healthy`. Existing named volume `video-streaming-postgres-data` was retained during recreation from 18.7 to 18.6. |
| Procureflow and ecommerce PostgreSQL image/version | Both use `postgres:18.6`; procureflow is healthy. Ecommerce container is stopped but retained. |
| `GET /health/live`, `GET /health/ready` at `127.0.0.1:3000` | Both returned HTTP 200; readiness reports PostgreSQL `ready`. |
| Docker cleanup | Removed two created SAM containers for `/var/www/new/r40-api-lambda/src`, unused images, and BuildKit cache older than 30 days. Reclaimed `9.623GB` from image pruning plus `2.091GB` of old build cache. All named volumes belonging to ecommerce, procureflow and videostreaming were retained. One active temporary PostgreSQL/Ryuk pair created by Testcontainers remains. |

## Chrome browser run (2026-12-02, Asia/Bangkok)

| Check | Chrome result |
|---|---|
| Browser | Headless Chrome `158.0.8127.37` driven through its DevTools Protocol against `http://localhost:3100/`; all network requests originated from the browser page. |
| Initial multipart attempt | Correctly failed at part 1 with HTTP 400. SeaweedFS logged a CRC32 mismatch: expected `AAAAAA==`, received `JRTCyQ==`. The browser spike's AWS SDK client was adding an automatic checksum that did not describe the browser's payload. |
| Corrected multipart attempt | Set `requestChecksumCalculation: 'WHEN_REQUIRED'` on the AWS SDK S3 client. All three browser PUTs then succeeded, Chrome exposed every ETag, multipart completion succeeded, and downloaded bytes matched the source at `10,747,904` bytes with SHA-256 `c3b641e0796304495b2813c36ce6f707f58c468280cd5cf7623007f71d7f7692`. This also demonstrates the configured browser CORS rule and ETag exposure. |
| Tampered URL | HTTP `403`, S3 code `SignatureDoesNotMatch`; accepted by the spike as the expected signature rejection. |
| Expired URL | HTTP `403`, S3 code `AccessDenied`, message `Request has expired`; accepted by the spike as the expected expiration rejection. Other HTTP errors, codes, and messages now fail the check. |
| Storage restart/persistence | After `docker compose --env-file .env restart storage`, Chrome read the same object again; `10,747,904` bytes and the expected SHA-256 still matched. |
| Cleanup | The page's scoped cleanup button deleted the one identified spike object successfully. No bucket, volume, or unrelated object was removed. |

The `expectRejected` helper now parses the S3 XML error body and verifies the scenario-specific status/code/message. A generic non-2xx response cannot pass either negative check.

## Acceptance results

Build, typecheck, lint, Compose configuration, API liveness/readiness, real PostgreSQL readiness, multipart/CORS/ETag, byte integrity, tampered/expired URL rejection, and object persistence after SeaweedFS restart all passed. The local environment and storage checks are accepted. Container resource measurement on the target 16 GB machine remains a later capacity check.

## Review follow-up (2026-12-02, Asia/Bangkok)

Reviewer reran `npm run build`, `npm run typecheck` and `npm run lint`: all passed. Read-only health requests to `http://127.0.0.1:3000/health/live` and `/health/ready` returned HTTP 200; readiness reported PostgreSQL ready. `docker compose ps --format '{{.Service}} {{.State}} {{.Health}}'` showed API, worker and storage running, and PostgreSQL running/healthy.

The reviewer inspected the current browser spike: negative tests now require the expected HTTP status and parsed S3 signature/expiry error, rather than any non-2xx response. Storage inspection showed both data and `filerldb2` under the mounted `/data` directory. This read-only inspection is not a new container recreation/persistence test.

Browser multipart, integrity, negative-URL, restart and cleanup results are the recorded Chrome run above, not an independent browser rerun in this review. No blocking environment issue was found. This acceptance does not establish database admission correctness, real application resume, durable worker recovery, or a production-ready upload service; those require separate verification.

## Learner note

`/health/live` reports whether the API process answers. `/health/ready` additionally requires PostgreSQL to answer a bounded query. For upload checks, browser-visible CORS and ETag behavior matter separately from SDK calls. The AWS SDK's automatic checksum must be disabled unless required by the selected S3 operation, so the server does not validate a checksum that was never computed over the uploaded browser bytes.
