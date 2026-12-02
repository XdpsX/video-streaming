# Initial PostgreSQL admission test evidence

**Date:** 2026-12-02  
**Status:** Historical initial test run passed. Independent [review](database-admission-review.md) on 2026-12-02 reproduced two gaps. The database admission implementation remains unaccepted until both are corrected with regression evidence.
**Environment:** Windows PowerShell, Node.js 24.22.1, PostgreSQL image `postgres:18.6`, Knex 3.3.0, pg 8.23.1. `DB_HOST_URL` points to loopback port 5433; credentials and connection strings are intentionally omitted.

## Scope implemented

- Added the first Knex migration for videos, upload sessions/parts, jobs/attempts, five durable capacity tokens, one execution slot and idempotency records.
- Added transaction scoped create/replay/conflict, reservation transfer and single slot claim services in `packages/db/src/index.ts`.
- Added a draft OpenAPI document at `apps/api/openapi.yaml`. Upload and video routes are not implemented.
- Changed API readiness to use the shared Knex connection pool and close it during shutdown.

## Commands and results

| Command | Result |
|---|---|
| `npm run test --workspace @video-streaming/db` | Pass. Applied fresh migration batch 1 (`001_initial_schema.mjs`); 3 tests passed, 0 failed. |
| `npm run build` | Pass after the initial database implementation. |
| `npm run typecheck` | Pass after the initial database implementation. |
| `npm run lint` | Pass after the initial database implementation. |
| `docker compose --env-file .env up -d --build api` | Pass. The image force-builds the DB workspace so host `tsbuildinfo` cannot cause a missing `dist` package inside Docker. |
| `GET /health/live`, `GET /health/ready` | Both returned HTTP 200 from the rebuilt API container; readiness reported PostgreSQL ready. |

The direct PostgreSQL service tests demonstrated:

1. Repeating an identical create request returns the same video/session IDs with `replayed: true`; a changed payload with the same key raises `IDEMPOTENCY_CONFLICT`.
2. Twelve concurrent create calls yield five admissions and seven `CAPACITY_FULL` errors; exactly five capacity-token rows are occupied.
3. Eight concurrent claim calls against six queued jobs yield one claim, one attempt, one running job, one occupied execution slot, and release the claimed job's waiting token.

An initial run failed because the Docker named pipe was inaccessible from the restricted process and host connection timed out. Running the same migration/test command with approved access reached the healthy local container and passed. Knex CLI's ESM loader also failed on Node 24 with its `--esm` option; `migrate:latest` now calls Knex's migration API directly from a small ESM script. The first API image build exposed a stale TypeScript build-info file that masked the DB package output; Docker now excludes build-info files and force-builds the DB package. The rebuilt API's live/readiness endpoints both returned 200. No SQLite or mock database was used.

## Learner explanation and limits

Each create operation holds the idempotency row and a free capacity-token row in one database transaction. PostgreSQL row locks serialize contenders, so a COUNT-then-insert race cannot exceed five. The worker claim locks the one execution-slot row before selecting a queued job; job, video, attempt and slot changes commit together. This database admission implementation does not include HTTP upload routes, upload/storage reconciliation, retries, heartbeats, or worker execution; the OpenAPI file is a draft contract, not evidence of live endpoints.
