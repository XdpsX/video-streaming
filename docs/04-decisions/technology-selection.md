# Technology Selection for the Initial Implementation

**Status:** Node.js + TypeScript + Express is the accepted backend baseline (ADR-013); React + TypeScript + Vite is the accepted frontend baseline (ADR-016). Runtime, database and storage versions are pinned. Environment/storage and initial-upload checks are recorded; database admission corrections passed isolated regression tests and independent review. Resume has local evidence and awaits independent review; completion/recovery, broad media integration and benchmarks remain incomplete.

[Design](../02-design/system-design.md) · [API](../02-design/api-contract.md) · [Decisions](technical-decisions.md) · [Vietnamese version](technology-selection.vi.md).

## 1. Initial stack

### Base runtime, storage and tool pins

These exact pins were selected from supported stable release lines and written into the manifests/lockfile. They have not all been runtime exercised. Node 24 remains an LTS line and matches the local Node 24.22.1 installation. Compose image tags are version pins, not image-digest verification.

| Component | Initial pin |
|---|---|
| Node | `24.22.1` (`node:24.22.1-bookworm-slim`) |
| FFmpeg / ffprobe | Debian Bookworm package `ffmpeg=7:5.1.9-0+deb12u1` for both tools |
| PostgreSQL | `postgres:18.6` |
| SeaweedFS | `chrislusf/seaweedfs:4.55` |
| Express | `5.3.0` |
| TypeScript / TSX | `5.9.3` / `4.23.0` |
| pg / @types/pg | `8.23.1` / `8.23.1` |
| Vite | `8.4.0` |
| ESLint / typescript-eslint | `10.16.0` / `8.74.0` |
| AWS SDK S3 / presigner | `3.1182.0` / `3.1182.0` |
| React / React DOM | `19.3.1` / `19.3.1` |
| React type definitions | `@types/react` `19.3.3`; `@types/react-dom` `19.3.0` |
| Incremental browser SHA-256 | `js-sha256` `1.0.0` |

`package-lock.json` is the exact transitive dependency record. See the [local runbook](../05-implementation/runbook.md) and [experiment](../05-implementation/experiments/local-runtime-and-storage.md) for commands and verification boundaries.

The shared API/worker Dockerfile pins the Node image to digest `sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c` and installs both media tools from the same Debian package. This reuses the existing Bookworm runtime and its packaged H.264/AAC support. `infra/debian.sources` fixes the Debian and Debian Security archive indexes at `20261211T000000Z`, including Bookworm updates, so package resolution uses retained indexes and package files. The pinned base fixes packages already installed in the image. Builds require archive and npm registry access. [Debian package](https://packages.debian.org/bookworm/ffmpeg), [FFmpeg distribution guidance](https://ffmpeg.org/download.html), [Debian Snapshot](https://snapshot.debian.org/).

The base image has no system CA bundle, so apt uses HTTP with Debian Release signatures and package hashes verified through `debian-archive-keyring.gpg`. `Check-Valid-Until: no` applies only to the two frozen source entries because archived Release metadata expires. Signature verification remains enabled. Update the snapshot timestamp, tool pin and recorded evidence together when deliberately refreshing media dependencies. [Snapshot apt instructions](https://snapshot.debian.org/#usage).

### Database library pins

- Knex `3.3.0` and pg `8.23.1`, pinned in `packages/db/package.json` and `package-lock.json`.
- The migration runner calls Knex's programmatic migration API. The CLI's ESM loader failed under the selected Node 24 runtime during the initial database integration; the actual failure and replacement are recorded in the [database integration experiment](../05-implementation/experiments/database-admission.md).

| Role | Selection | Purpose |
|---|---|---|
| Backend API | Node.js + TypeScript + Express 5; Zod request validation | HTTP/JSON, routing, validation and error middleware; declare/validate OpenAPI separately |
| Coordination database | PostgreSQL | Transactional video/session/part/job/attempt/reservation/idempotency records |
| Database access | Knex + pg; Knex migrations | Explicit queries/SQL, transactions and schema history; no ORM initially |
| Work queue | PostgreSQL job table | Share metadata transactions without another broker |
| Worker | Separate Node.js/TypeScript process sharing business modules | Claim, heartbeat, retry, reconciliation and media subprocess control |
| Object storage | Single-node SeaweedFS with persistent volume | Tested local configuration passed Chrome multipart, CORS/ETag, signature/expiry, restart-persistence and resume reconciliation checks; independent resume review and resource measurements remain pending |
| Storage SDK | AWS SDK for JavaScript v3: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` | S3 operations/signing; verify SeaweedFS endpoint behavior |
| Media processing | FFmpeg + ffprobe | Inspection, transcoding, packaging and output validation |
| Playback | HLS VOD + hls.js, H.264/AAC, initially MPEG-TS | One two-level ABR pipeline on Chrome |
| UI | React + TypeScript + Vite | Direct uploader and reload/resume are implemented and served as static assets from Express; resume review is pending and completion remains incomplete |
| Local runtime | Docker Compose on Docker/WSL2 | Reproducible API/worker/PostgreSQL/storage configuration |
| Observability | Structured logs with request/video/job/attempt IDs and timing/resource measurements | Investigate failures and record experiments before adding a monitoring stack |

Workspace suites use Node's built-in test runner with isolated PostgreSQL schemas and real SeaweedFS where integration behavior requires it. The initial upload was also checked in real Chrome through a temporary DevTools session; no Playwright dependency is installed. Protect behavior, races and recovery rather than writing superficial tests for every document detail.

Tool capability sources: [Express 5](https://expressjs.com/en/5x/api.html), [Zod](https://zod.dev/), [Knex transactions](https://knexjs.org/guide/transactions.html), [Knex migrations](https://knexjs.org/guide/migrations.html), [pg transactions](https://node-postgres.com/features/transactions), [AWS SDK JS v3](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/javascript_s3_code_examples.html), [Vitest](https://vitest.dev/guide/), [Vite](https://vite.dev/guide/), [Compose](https://docs.docker.com/compose/). Project fit is a design assessment, not a performance measurement.

## 2. Backend alternatives

| Option | Consideration | Current rationale |
|---|---|---|
| Python/FastAPI | Previous API/orchestration baseline | Withdrawn because the user dislikes Python; initial selection missed learning preference |
| Java/Spring Boot | Appropriate when Java/Spring learning is a primary objective | User wants a change from Java |
| Node.js/TypeScript/Express | Explicit user choice; TypeScript across API/worker/frontend | Current baseline aligned with learning motivation and designed roles |
| Go | Binary deployment and its concurrency model | No measured performance/deployment need requires it |

Use Express as requested, without silently substituting NestJS/Fastify. No benchmark establishes language/framework superiority. FFmpeg performs encoding separately; measure with controlled settings rather than backend language.

Use asynchronous I/O; avoid synchronous process creation, full-file buffering and long CPU work in the event loop. Keep every transaction on one connection/transaction handle rather than mixing pooled queries. Knex provides queries/migrations, with explicit SQL for claim/locking/conditional updates; no initial ORM obscures these learning mechanisms. Express requires explicit validation/error middleware and OpenAPI declarations, not FastAPI-specific automatic behavior.

Promises/timers/in-memory tasks do not replace durable jobs. A separate worker entrypoint coordinates from persisted records. Use `child_process.spawn` with an argument array and no shell, timeouts, bounded logs and Linux process-group cleanup. Maintain heartbeat while waiting for media. [Node child process](https://nodejs.org/api/child_process.html).

## 3. One PostgreSQL initially

| Option | Current assessment |
|---|---|
| PostgreSQL | Selected for metadata/jobs and transactional locking/constraints |
| SQLite | Useful for simpler local applications; this project practices separate API/worker writers and server-database job claims |
| Another server RDBMS such as MySQL | Valid alternative; no ecosystem constraint or measurement motivates switching; no performance comparison performed |
| Additional document DB, Redis or search engine | No independent document, measured cache or search requirement currently justifies another service |

PostgreSQL documents `SKIP LOCKED` for queue-like tables; SQLite emphasizes embedded/local usage and has concurrent-write limits. [PostgreSQL](https://www.postgresql.org/docs/current/sql-select.html), [SQLite](https://www.sqlite.org/whentouse.html).

One DBMS is an initial choice, not a prohibition on several. Object storage holds a different role; the queue role is fulfilled by a job table. Any added store/broker needs explicit data ownership, source of truth and cross-system write recovery.

## 4. Deferred components and delivery

- RabbitMQ/SQS/Redis queues/Celery: retain researched alternatives, but implement the designed job table first; revisit brokers/outbox if learning priorities or requirements change.
- Vue: also suitable, but React is the accepted project baseline. Vanilla TypeScript is a smaller-dependency alternative, with more manual DOM/state coordination. Angular, Next.js/SSR, Redux and UI suites have no current demonstrated need.
- Nginx/CDN/cache: defer. Initially serve published media through a publication-checked API read route streaming from private storage, validating the local 1–3-viewer target. Measure bandwidth/resource overhead; this is not a production distribution claim.
- Kubernetes, Kafka, Elasticsearch and a dedicated monitoring stack: no required role yet.

Media routes bind published video/attempt and permitted resources; private storage prevents direct browser GET of source/staging output. API can serve the static frontend build. Stream media with bounded memory, required headers and cancellation handling rather than buffering entire files.

## 5. Local packaging

Four runtime services: `api`, `worker`, `postgres`, `storage`. API/worker are separate processes in one codebase and may share an image with different commands; they still share local CPU/RAM and require durable ownership and subprocess supervision. React adds no runtime service. Build frontend assets for Express to serve; use Vite dev server only during UI development.

Separate database/storage volumes and worker scratch space; startup must not delete volumes. Publish only needed API/storage ports on host loopback. Browser signing uses a host-reachable endpoint, worker storage calls use the internal endpoint; never arbitrarily rewrite signed hostnames.

Prefer containers over installing every tool directly into Windows. The local Compose setup and browser storage behavior have been verified; see the [runbook](../05-implementation/runbook.md) and [storage evidence](../05-implementation/experiments/local-runtime-and-storage.md). This does not establish media processing or resource limits.

## 6. Verification gates

1. Pin supported stable versions and record exact runtime/image versions. Local environment, PostgreSQL readiness and browser storage checks are recorded as passed; see the runbook and experiment evidence.
2. Independently review the database corrections: reject claim without reservation atomically; safely roll back the migration; confirm up/rollback/up and regression tests against an isolated real PostgreSQL schema.
3. Before media implementation, test short audio/silent fixtures, two levels, HLS/Chrome, seeking/throttling and measured resources/encoder settings.
4. After the database gate passes, build upload → job → playback and incrementally verify recovery/races/cleanup.

If a spike fails, record evidence, alternatives and rationale before changing the baseline. Selection does not prove correctness.
