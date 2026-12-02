# Initial multipart upload evidence

Date: 2026-12-02, Asia/Bangkok. Working tree changes are uncommitted; no files were staged or committed for this implementation. The user-provided staged documentation was preserved.

## Scope and setup

This evidence covers the first upload slice only: create/read upload sessions, initialize multipart storage, hash and upload parts from the browser, persist storage-verified receipts, and heartbeat an active session. Resume after reload, completion, job creation, upload recovery worker, media processing and playback were not implemented in this slice.

- Node.js `v24.22.1`, npm `11.19.1`, Chrome `158.0.8127.89` Headless, Docker Compose.
- PostgreSQL `18.6`, SeaweedFS `4.55`, React/React DOM `19.3.1`, Vite `8.4.0`, `js-sha256` `1.0.0`, AWS SDK S3 client and presigner `3.1182.0`.
- API at `http://127.0.0.1:3000`; SeaweedFS browser endpoint on loopback port `8334`; PostgreSQL on loopback port `5433`. Credentials, signed URLs and request query strings are intentionally omitted.
- The API mounts the existing SeaweedFS named volume read-only at `/storage-data` to measure free space. The test observed 993,215,752 KiB available, above the 10 GiB intake reserve. Compose retains the existing PostgreSQL and SeaweedFS named volumes.

## Checks

| Command/check | Result |
|---|---|
| `npm run build` | Pass; all workspaces built, including Vite assets and the browser hash worker. |
| `npm run typecheck` | Pass. |
| `npm run lint` | Pass. |
| `npm run test --workspace packages/storage` | Pass, 1/1; real SeaweedFS multipart upload, listed ETags/sizes, completed-object read and SHA-256 comparison. |
| `npm run test --workspace packages/db` | Pass, 7/7; real PostgreSQL with isolated schemas. |
| `npm run test --workspace packages/core` | Pass, 2/2; real PostgreSQL/SeaweedFS initialization recovery and duplicate reconciliation. |
| `npm run test --workspace apps/api` | Pass, 9/9; real PostgreSQL/SeaweedFS API integration, replay, admission, receipt/state and disk-headroom cases. |
| `npm run test --workspace apps/web` | Pass, 3/3; incremental digest, cancellation and bounded upload concurrency/persistence. |
| `docker compose --env-file .env up --build -d api` | Pass; API image built and API/PostgreSQL healthy. The API container was recreated with the already existing storage volume mounted read-only; no volume was removed. |
| `GET http://127.0.0.1:3000/` | Pass, HTTP 200 and served the React upload page. This check first exposed a bad static path; resolving from `import.meta.url` fixed it. |
| Real Chrome upload check | Pass; details below. |

## Real Chrome upload

Chrome loaded the built page from the API and selected a generated 34,000,000-byte `.mp4` fixture. The UI showed hashing progress while remaining responsive, then uploaded exactly three parts directly from the browser to SeaweedFS. Browser network observation recorded a peak of two in-flight storage PUTs; no completion request was sent. The API accepted three CORS-visible ETags and persisted three verified part receipts.

PostgreSQL inspection before cleanup showed session and video state `UPLOADING`, a session-owned capacity reservation, three receipts totaling 34,000,000 bytes, zero jobs, zero processing attempts and an idle execution slot. The local API readiness endpoint returned HTTP 200. Elapsed browser flow was 1,484 ms in this run; this is an observation, not a performance target.

The test then aborted the exact multipart upload and removed only its UUID-scoped idempotency record, session, video and reservation. Cleanup completed successfully. The generated fixture and isolated Chrome profile were also removed. No unrelated object, database row or volume was deleted.

The browser run exposed two environment wiring defects before passing: Express resolved the frontend directory relative to the API workspace and returned 404; the Compose SeaweedFS volume was attached to PostgreSQL rather than the API. The app now resolves built assets from its module location, and Compose mounts the existing volume read-only on the API. Both corrections were verified by HTTP 200 and a successful real browser upload.

## Limits and next work

This evidence does not verify resume after reload/reselection, rejection of a different file with the same name and size, completion integrity, exactly-once job creation, restart recovery, worker behavior, media checks or playback. The initial upload review found retry/ownership edge cases; their regression tests and corrections are recorded in the [review report](upload-initial-review.md). Those fixes passed targeted PostgreSQL/controller regression suites, but Chrome was not rerun after them. Await review confirmation before starting resume work; completion and recovery remain later tasks.
