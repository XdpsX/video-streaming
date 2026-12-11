# Implementation plan

**Status:** Local environment, database admission, initial upload and resume are accepted within the limits recorded in [progress](progress.md). Browser and upload-backend boundary corrections passed independent re-review. The next bounded deliverable is completion, followed by a separate recovery review gate; see the [current handoff](implementation-handoff.md) and [remaining upload plan](upload-implementation-plan.md). Completion, recovery, media processing and playback remain unimplemented. The original day allocation below is a planning target, not a record of elapsed time.

[Vietnamese plan](implementation-plan.vi.md) · [Current execution handoff](implementation-handoff.md) · [Progress/evidence](progress.md) · [Diagrams](../02-design/diagrams.md).

## 1. Objective and approach

Deliver the agreed local upload → durable processing → ABR playback flow within a maximum two-week project window. Daily hours are unknown; days below are an allocation target, not a completion guarantee or measured estimate. Day 1 means first implementation day, not a fixed calendar date.

Use a Node.js/TypeScript/Express API and a separate TypeScript worker process in one repository, PostgreSQL jobs, SeaweedFS, FFmpeg/ffprobe, HLS/hls.js and a React + TypeScript + Vite frontend. The API coordinates HTTP operations; the worker reads durable jobs, controls media processes and recovers work. Both processes share the same machine resources and may share modules and a container image. Build the frontend as static assets served by Express; use Vite's dev server only during development. Keep implementation sequential, bounded and evidence-led. See [system design](../02-design/system-design.md), [technology selection](../04-decisions/technology-selection.md) and [project workflow](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session).

## 2. Milestones

| ID / budget | Deliverables | Gate / acceptance | Dependencies |
|---|---|---|---|
| M0 / day 1 | Root npm workspace, strict TS, `apps/api`, `apps/worker`, `apps/web`, small shared modules; Express health endpoint; 4-service Compose; environment example; pinned compatible versions and lockfile | Typecheck/build pass; API health and DB connection verified; document Docker access, actual versions and startup. Storage spike proves signed multipart with at least 3 parts, ETag/CORS in Chrome, expiration/tamper rejection and restart persistence | None |
| M1 / day 2 | Correct and verify PostgreSQL migrations, session admission, reservation ownership and execution-slot claim | Migration up/rollback/up succeeds in an isolated schema; unreserved jobs are rejected atomically; valid competing admissions/claims stay within five waiting tokens and one execution slot. Existing review findings are resolved with regression evidence before proceeding | M0 accepted |
| M2 / days 3–4 | Upload API and a minimal React + TypeScript browser uploader, request-key persistence, part receipts, incremental file identity, heartbeat, durable completion/reconciliation | 3+ part upload byte-identical to source; interrupt/reload/reselect same file resumes without confirmed-part retransmission; wrong file rejected; lost complete response/restart yields one video/job; no premature content-valid claim | M0 storage passes, M1 |
| M3 / day 5 | Job runner, atomic claim/attempt, heartbeat/fencing/retry schedule; input probe/validator; process supervision; terminal errors | Valid input accepted; invalid/oversized/overlong input fails before transcoding, no invalid-input retry; job survives restart; counters increment atomically and cap at 3; placeholder work never marked production READY | M1, M2 job creation |
| M4 / days 6–7 | FFmpeg processing, attempt prefixes, complete-output validation, publication-checked streaming route and one-playable-output vertical slice; then two levels | Short clip plays/seeks via API route; private staging/source cannot be read; READY/job/publication commit atomically; add two valid levels for 1080p and lower-resolution no-upscale behavior before completing milestone | M3, M0 media tool availability |
| M5 / day 8 | React status/player UI using hls.js, video list/status/failure, silent/AAC fixtures, observable playback stats | Real Chrome network fast → slow → fast changes actual played/fetched quality; distinguish prebuffer/cache; seeking works; record startup/buffering, not just quality buttons | M4 |
| M6 / days 9–11 | Failure injection/recovery, expired uploads, manual cleanup, admission/disk checks | SIGTERM/SIGKILL worker and stale-owner tests; no overlapping old/new FFmpeg; duplicate completion, complete-vs-expire and cleanup-vs-publish races; attempt cap and capacity reclaim; cleanup preserves active/READY data | M2–M5 |
| M7 / days 12–14 | Clean-start acceptance, resource/1–3 viewer measurements, runbook, learner walkthrough and experiment reports | Every required FR has linked passing evidence or remains explicitly incomplete; startup instructions reproduced; update designs/ADRs/diagrams with actual implementation and limitations | M6 |

M0 combined scaffold and feasibility work, not a requirement to build all four services' business behavior on day 1. It is accepted; its browser evidence is linked from [progress](progress.md). Do not implement the whole app to discover the storage/browser baseline cannot work.

## 3. Feasibility and time controls

- Check Docker access first. The prior API permission error is evidence of an unresolved environment condition, not proof Docker is stopped. Use legitimate access/approval paths; do not modify host security.
- Timebox initial storage investigation to M0/day 1. Verify the selected version/configuration and one narrowly justified fix if necessary. If still failing, record evidence and a replacement S3-compatible candidate in an ADR; preserve multipart, direct upload, persistence and signed-URL criteria. Do not silently fall back to backend whole-file upload or an emulator that ignores signatures.
- Continue independent schema/API-contract work while runtime verification is blocked, but mark dependent gates blocked, never passed.
- No paid trial, cloud spend or application scope reduction is implicit. If a blocker requires one of those, show the concrete options and reason a user decision is needed.
- At day 7, assess completion against measured progress. Cut stretch work and extra abstraction first. Resume, ABR, recovery, idempotency, publication correctness and cleanup remain mandatory; any reduction must be explicit.
- A single-rendition vertical slice is intermediate only. Cache/CDN simulation, second codec, authentication, elaborate UI and more DBMSs/brokers are outside the required delivery.

## 4. Planned code organization

```text
apps/api/src/              Express routes, middleware, static UI and media read route
apps/worker/src/           Runner, reconciliation loop, heartbeat and CLI cleanup entrypoint
apps/web/src/              React views, upload session state, hashing, status and player lifecycle
packages/core/src/         Domain/state rules and coordination services
packages/db/               Knex configuration, repositories and migrations
packages/storage/src/      S3 adapter and endpoint/signing configuration
packages/media/src/        Probe, encoder arguments, process supervision and output validation
tests/integration/         Real PostgreSQL/storage concurrency and fault tests
tests/e2e/                 Chrome upload/resume/playback flows
scripts/                   Fixture generation and reproducible experiment commands
```

Create only modules needed for the current milestone; these are ownership boundaries, not a demand for a generic framework or dozens of packages. Shared API/worker image is allowed; static UI build served by API. Keep heartbeat/reconciliation responsive while FFmpeg runs as an asynchronous child process.

## 5. Evidence and review per milestone

For each milestone: record changed files, exact commands, environment/version pins, pass/fail/blocked results, fixture details and learner explanation in [progress](progress.md) and a report based on the [experiment template](experiment-template.md). Use real results; simulations/mocks must be labeled and do not replace required integration checks.

Reviewer priorities: transaction boundaries, repeatable create/complete, owner fencing, no source/staging exposure, bounded memory/process cleanup and preservation of data. Run tests proportionate to these behaviors; do not add tests that only mirror implementation syntax.

Before calling a milestone done, align EN/VI design/API docs and affected diagrams with implemented behavior, retain decision history, and state material gaps. Do not stage/commit user work automatically.

## 6. Project closeout

After final acceptance, shorten or retire the milestone plan and current handoff once their coordination role ends. Keep one learner walkthrough with the actual architecture, API, runbook, verification links and known limitations. Do not write a completion summary before the required work and evidence exist.
