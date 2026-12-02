# Technology Selection for the Initial Implementation

**Date:** 2026-12-01; M1 implementation update 2026-12-02. **Status:** updated to the user's explicit Node.js + TypeScript + Express choice. ADR-013 supersedes the Python baseline preserved in ADR-012. M0 pins and M1 database pins are exact; broad integration validation and benchmarks remain incomplete.

[Design](../02-design/system-design.md) · [API](../02-design/api-contract.md) · [Decisions](technical-decisions.md) · [Vietnamese version](technology-selection.vi.md).

## 1. Initial stack

### M0 initial pins

These exact pins were selected from supported stable release lines and written into the manifests/lockfile. They have not all been runtime exercised. Node 24 remains an LTS line and matches the local Node 24.22.1 installation. Compose image tags are version pins, not image-digest verification.

| Component | Initial pin |
|---|---|
| Node | `24.22.1` (`node:24.22.1-bookworm-slim`) |
| PostgreSQL | `postgres:18.6` |
| SeaweedFS | `chrislusf/seaweedfs:4.55` |
| Express | `5.3.0` |
| TypeScript / TSX | `5.9.3` / `4.23.0` |
| pg / @types/pg | `8.23.1` / `8.23.1` |
| Vite | `8.4.0` |
| ESLint / typescript-eslint | `10.16.0` / `8.74.0` |
| AWS SDK S3 / presigner | `3.1182.0` / `3.1182.0` |

`package-lock.json` is the exact transitive dependency record. See the [M0 runbook](../05-implementation/runbook.md) and [experiment](../05-implementation/experiments/m0-environment.md) for commands and verification boundaries.

### M1 database pins

- Knex `3.3.0` and pg `8.23.1`, pinned in `packages/db/package.json` and `package-lock.json`.
- The migration runner calls Knex's programmatic migration API. The CLI's ESM loader failed under the selected Node 24 runtime during M1; the actual failure and replacement are recorded in the [M1 experiment](../05-implementation/experiments/m1-database.md).

| Role | Selection | Purpose |
|---|---|---|
| Backend API | Node.js + TypeScript + Express 5; Zod request validation | HTTP/JSON, routing, validation and error middleware; declare/validate OpenAPI separately |
| Coordination database | PostgreSQL | Transactional video/session/part/job/attempt/reservation/idempotency records |
| Database access | Knex + pg; Knex migrations | Explicit queries/SQL, transactions and schema history; no ORM initially |
| Work queue | PostgreSQL job table | Share metadata transactions without another broker |
| Worker | Separate Node.js/TypeScript process sharing business modules | Claim, heartbeat, retry, reconciliation and media subprocess control |
| Object storage | Single-node SeaweedFS with a volume | Previously selected evaluation candidate; primary adoption conditional on S3 multipart/presigned/persistence checks |
| Storage SDK | AWS SDK for JavaScript v3: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` | S3 operations/signing; verify SeaweedFS endpoint behavior |
| Media processing | FFmpeg + ffprobe | Inspection, transcoding, packaging and output validation |
| Playback | HLS VOD + hls.js, H.264/AAC, initially MPEG-TS | One two-level ABR pipeline on Chrome |
| UI | HTML/CSS + TypeScript with Vite, no initial UI framework | Minimal upload/resume/status/playback and static builds |
| Local runtime | Docker Compose on Docker/WSL2 | Reproducible API/worker/PostgreSQL/storage configuration |
| Observability | Structured logs with request/video/job/attempt IDs and timing/resource measurements | Investigate failures and record experiments before adding a monitoring stack |

Plan Vitest for meaningful logic/integration checks and Playwright for Chrome flows. Protect behavior/races/recovery rather than writing superficial tests for every document detail.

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
- React/Vue/Next.js: minimal screens do not currently need them; modular vanilla TypeScript still separates upload/state/player responsibilities.
- Nginx/CDN/cache: defer. Initially serve published media through a publication-checked API read route streaming from private storage, validating the local 1–3-viewer target. Measure bandwidth/resource overhead; this is not a production distribution claim.
- Kubernetes, Kafka, Elasticsearch and a dedicated monitoring stack: no required role yet.

Media routes bind published video/attempt and permitted resources; private storage prevents direct browser GET of source/staging output. API can serve the static frontend build. Stream media with bounded memory, required headers and cancellation handling rather than buffering entire files.

## 5. Local packaging

Four runtime services: `api`, `worker`, `postgres`, `storage`. API/worker share codebase and potentially an image with different commands. Build frontend assets for API serving; use Vite dev server only during UI development.

Separate database/storage volumes and worker scratch space; startup must not delete volumes. Publish only needed API/storage ports on host loopback. Browser signing uses a host-reachable endpoint, worker storage calls use the internal endpoint; never arbitrarily rewrite signed hostnames.

Prefer containers over installing every tool directly into Windows. Check Docker access before spikes: the earlier Docker API read was denied, so runtime availability remains unknown. No containers or host settings were changed in this selection step.

## 6. Verification gates

1. Choose a supported Node LTS and compatible stable versions; pin Node/Express/TypeScript/PostgreSQL/SeaweedFS/FFmpeg and libraries with lockfiles and image tags/digests. Documentation version labels and `latest` are not reproducible configuration.
2. Storage spike: at least three parts, signed PUT, browser CORS/ETag, expiry/tampering, restart persistence, abort and resources.
3. Database spike: transactions/uniqueness, competing claims, reservation/slot transfers and durable restart. Use real local PostgreSQL rather than assuming SQLite proves PostgreSQL locking behavior.
4. Media spike: short audio/silent fixtures, two levels, HLS/Chrome, seeking/throttling and measured resources/encoder settings.
5. Once foundations pass, build upload → job → playback and incrementally verify recovery/races/cleanup.

If a spike fails, record evidence, alternatives and rationale before changing the baseline. Selection does not prove correctness.
