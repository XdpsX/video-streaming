# Technical Decision Log

Preserve the reasons behind decisions for later study after implementation provides practical context. [Vietnamese version](technical-decisions.vi.md).

## 1. Recording convention

For each significant technical or technology decision, record the problem, context/constraints, alternatives considered, choice and rationale, trade-offs, verification and reconsideration triggers. Start with a plain-language explanation; link implementation and experiment results when available.

- **Accepted:** an agreed direction or policy, with its scope specified.
- **Selected for evaluation:** an approved candidate, not proven to satisfy requirements.
- **Proposed:** preferred but not yet decided.
- **Open:** no choice made.
- **Selected for initial implementation:** agent-selected within the assigned scope, not yet validated.
- **Superseded:** retain the old decision and link its replacement with the reason for change.

Decision status and verification evidence are separate. Accepted does not mean implemented or tested. Preserve the old rationale when changing direction and append new evidence/history. Distinguish an option unsuitable for current constraints from an inherently wrong option.

The agent owns research, recommendations, implementation and verification within the assigned scope. Do not require the owner to approve unfamiliar technical mechanics; ask for goals, user experience, cost or scope decisions when needed. The number of DBMSs remains undecided; each added component needs a concrete role and benefit.

## 2. Index

| ID | Topic | Status |
|---|---|---|
| ADR-001 | Asynchronous video processing | Accepted direction |
| ADR-002 | Direct multipart upload and resume | Accepted direction |
| ADR-003 | Single-node SeaweedFS local evaluation | Selected for evaluation |
| ADR-004 | PostgreSQL jobs versus a separate broker | Proposed |
| ADR-005 | Multiple quality levels and ABR | Behavior accepted; tools/protocol open |
| ADR-006 | FFmpeg/ffprobe media processing/inspection | Proposed |
| ADR-007 | HLS and hls.js MVP playback | Proposed |
| ADR-008 | Modular backend and separate worker, without microservices | Proposed |
| ADR-009 | Upload reservations and retained execution slot during retry | Proposed |
| ADR-010 | Separate video, upload, job and attempt lifecycles | Proposed |
| ADR-011 | HTTP/JSON, polling and safely repeatable mutations | Proposed |
| ADR-012 | Python/FastAPI, PostgreSQL and initial implementation stack | Superseded by ADR-013; historical rationale retained |
| ADR-013 | User-selected Node.js + TypeScript + Express | Backend accepted; supporting libraries selected pending verification |
| ADR-014 | Grouped docs, shared Mermaid and milestone handoff | Documentation implemented; application coding not started |

Entries record discussion on 2026-12-01. ADR-001 through ADR-012 preserve initial reasoning; ADR-013 updates the baseline to the user's Node.js/TypeScript/Express choice while inheriting applicable components. No prototype/benchmark exists; selection is not evidence of working behavior.

## ADR-001 — Asynchronous video processing

**Problem:** uploading should not hold a request open while preparing playback; failed preparation must be recoverable.

**Context:** 16 GB RAM, one active transcoding job and a two-week budget, with recovery as a learning goal.

**Alternatives:** processing within the upload request, or recording work for asynchronous execution.

**Decision/rationale:** asynchronous processing separates upload time from processing and supports bounded execution. Users see status and open playback when ready.

**Trade-offs:** job/state management and recovery are required. Asynchrony does not make encoding faster or eliminate backlog overload. The job mechanism remains open.

**Verification:** upload does not wait for transcoding; accepted work survives worker restart. **Reconsider if:** scope changes to serving preprocessed files without processing requirements.

## ADR-002 — Direct multipart upload and resume

**Problem:** interruption should not require resending the entire file; the backend need not relay all video bytes.

**Alternatives considered:** whole-file upload through the backend baseline, custom chunk APIs, tus, or direct multipart upload to object storage.

**Decision/rationale:** the last option using S3-style APIs supports part retries, session-management practice and separation of data transfer from backend control, aligned with AWS integration learning.

**Why not the others now:** the baseline lacks required resume; custom APIs require protocol design; tus is a valid resumable option, but storage multipart is the current learning priority. No performance comparison has been run.

**Trade-offs:** session management, temporary URLs, CORS and storage/database consistency. Multipart alone does not provide reload recovery. File reselection and identity checks remain open.

**Verification:** interruption/reload sends only missing parts; lost completion response still permits detection of the completed object. **Reconsider if:** local storage fails requirements or integration exceeds the time budget. [Research and sources](../03-research/technical-research-upload.md).

## ADR-003 — SeaweedFS local evaluation

**Problem:** local media storage must retain data and expose required upload APIs without cloud costs.

**Options reviewed:** LocalStack, SeaweedFS, Adobe S3Mock and Moto.

**Current choice:** single-node SeaweedFS for evaluation, not verified primary-storage adoption. Documented local volumes, multipart and CORS make it a candidate worth testing.

**Why not the others first:** LocalStack's current Hobby matrix excludes local persistence; S3Mock does not validate URL signatures/expiration and does not officially support persisted-data reuse across restarts; Moto persistence remains unverified. Unverified does not establish that Moto cannot support it.

**Trade-offs:** S3 API compatibility is not whole-AWS emulation; another service and measured resource use are required.

**Verification:** multipart, resume, CORS, temporary URLs, restart persistence, abort and resources. **Reconsider if:** tests fail or setup exceeds hardware/time constraints. [Evidence and sources](../03-research/technical-research-upload.md).

## ADR-004 — Proposed PostgreSQL job table

**Problem:** preserve work for worker execution/recovery while limiting duplicate logical work.

**Alternatives considered:** PostgreSQL job tables, RabbitMQ plus a database, SQS plus a database.

**Proposal/rationale:** colocate metadata and jobs in PostgreSQL with a separate worker, reducing services and allowing video/job state in one transaction. The two-week budget and small local workload motivate this proposal.

**Why not a broker first:** more configuration/validation and a database/message dual-write gap, potentially requiring outbox. A broker remains useful if messaging becomes the learning priority or delivery needs become more complex.

**Trade-offs:** implement claims, leases, heartbeat, retries and transcoding process control. PostgreSQL alone is not a complete job system. This does not establish that one DBMS meets every future data need.

**Verification:** crash/restart, duplicate work, lease loss, returning stale workers and correct READY publication. **Reconsider if:** broker learning takes priority, multiple consumers/routing are needed, or custom queue management becomes unsuitable. [Draft design and sources](../03-research/technical-research-jobs.md).

## ADR-005 — Multiple quality levels and ABR

**Problem:** a high-quality, heavy video may not suit a weak network; playback should adapt to changing conditions.

**Directions discussed:** a compatible single MP4 baseline, or multiple quality levels packaged for adaptive playback.

**Decision/rationale:** multiple quality levels and ABR are agreed behavior for media-streaming practice. Validate 360p/720p with a 1080p fixture; do not upscale lower-resolution sources.

**Trade-offs:** additional CPU, disk and processing time, plus output preparation suitable for quality switching. A single MP4 remains valid under simpler requirements but does not meet this project's ABR learning goal.

**Open:** choices proposed in ADR-006/007, bitrate and segment duration. Four seconds is an initial experiment setting, not a fixed requirement. [Media research](../03-research/technical-research-media.md).

**Verification:** playback/seeking, automatic switching under network throttling and recorded buffering. **Reconsider if:** local measurements force scope reduction; explicitly record the changed requirements. [Related requirements](../01-context/requirements-and-constraints.md).

## ADR-006 — Proposed FFmpeg and ffprobe

**Problem:** prepare media and inspect actual input/output characteristics.

**Options:** FFmpeg for encoding/packaging with ffprobe inspection, or add Shaka Packager after encoding.

**Proposal/rationale:** FFmpeg/ffprobe cover the MVP roles with fewer tools. A separate packager is not required for one protocol, two quality levels and no DRM requirement.

**Trade-offs:** command, resource, timeout and subprocess management; one encoder process can consume many CPU threads. No speed comparison exists yet.

**Verification:** audio/silent fixtures, resolutions, output completeness, kill/retry and CPU/RAM. **Reconsider if:** specialized packaging requirements emerge or tests fail. [Comparison, sources and experiments](../03-research/technical-research-media.md). Proposed only, not version-pinned or executed.

## ADR-007 — Proposed HLS and hls.js

**Problem:** Chrome playback needs multiple quality levels, adaptation and seeking.

**Options:** HLS + hls.js, DASH with a player such as Shaka, both protocols, or custom ABR. Shaka can also play HLS.

**Proposal/rationale:** HLS + hls.js using existing ABR, focusing on one validated pipeline. Both protocols are unnecessary for current requirements. Shaka remains valid but multi-protocol support is not needed; custom ABR exceeds the current focus.

**Initial proposed settings:** MPEG-TS segments avoid an additional fMP4 initialization resource in the first version; fMP4 remains a valid alternative. Approximately 4-second segments start measurement; bitrates remain open. No format performance conclusion is claimed.

**Trade-offs:** DASH implementation deferred; browser/library dependencies; correct segment preparation and CORS/distribution still required.

**Verification:** Chrome, seeking, fast/slow network, actually played quality and buffering. **Reconsider if:** platforms/protocols expand or tests fail. [Sources and experiments](../03-research/technical-research-media.md). Proposed only, not version-pinned or executed.

## ADR-008 — Modular backend and separate worker

**Problem:** isolate CPU-intensive work from requests while fitting a two-week implementation/learning budget.

**Options:** one process; separate API/worker sharing codebase/modules; independent upload/video/job microservices.

**Proposal/rationale:** the middle option preserves responsibility boundaries with less communication/operational setup. Worker restart is independent; language and DBMS count remain open.

**Trade-offs:** shared code/schema require discipline; full microservices deployment is deferred. **Verification:** worker failure preserves jobs and resource-limited API remains responsive. **Reconsider if:** independent deployment/scale/team requirements emerge. [System design](../02-design/system-design.md).

## ADR-009 — Upload reservations and retry slot retention

**Problem:** concurrent upload completion must not exceed five waiting jobs; failed active work must not overflow an already full queue.

**Options:** count only at session creation; reject at completion despite earlier acceptance; or reserve capacity durably at admission.

**Proposal/rationale:** reserve from five waiting-capacity tokens, then convert to a job without additional capacity. Starting execution moves to the single execution slot; retain that slot during retry waiting to preserve queue limits.

**Trade-offs:** slow uploads hold reservations and retries delay subsequent work; expiration and atomic capacity updates are necessary. Retry-slot retention is a proposed design refinement, not validated behavior.

**Verification:** concurrent creation/completion, failed active job with five waiting tokens occupied, restart and cleanup without reservation/slot leaks. **Reconsider if:** fairness/throughput requirements grow; revisit retry capacity or admission. [Details](../02-design/system-design.md).

## ADR-010 — Separate video, upload and processing lifecycles

**Problem:** uploaded videos may still be invalid, require repeated execution or leave partial output; recovery must preserve one user-visible video.

**Options:** a combined record/state, or linked video/session/job/attempt groups.

**Proposal/rationale:** separate lifecycles, one logical job per video/version, recorded attempts and a publication pointer to validated output. Preserve execution history and distinguish failures.

**Trade-offs:** more records/transitions and atomic coordination rules. Logical groups do not imply separate databases; splitting coordination stores requires a consistency redesign.

**Verification:** repeated completion, three-attempt limit, stale-owner rejection and no READY pointers to partial/deleted output. **Reconsider if:** replacement/reprocessing requirements change or model complexity exceeds scope. [Detailed model](../02-design/data-and-states.md). No physical schema/runtime verification yet.

## ADR-011 — HTTP/JSON coordination and polling

**Problem:** browser controls upload/status and recovers lost responses without duplicate work.

**Options:** HTTP/JSON polling, HTTP with server-sent events, or bidirectional WebSockets. Creation recovery may create again after timeout or use a durable request key to rediscover the same result.

**Proposal/rationale:** HTTP/JSON polling, durable creation keys and session-idempotent completion. Commit completion intent before returning `202`; background coordination continues. Fits local upload/processing status without persistent update connections.

**Trade-offs:** more requests and delayed updates; key/intermediate-state/recovery correctness remains necessary. Consider SSE for immediate updates later; no separate bidirectional requirement motivates WebSockets now.

**Verification:** lost responses/reload, matching/conflicting keys, completion after tab closure and no GET-based expiration renewal. **Reconsider if:** client count, update latency or polling load require it. [Contract, HTTP sources and experiments](../02-design/api-contract.md). No endpoints implemented.

## ADR-012 — Initial implementation stack

**History:** superseded by ADR-013 after the user rejected Python and selected Node.js + TypeScript + Express. Preserve the rationale below as history, not the current baseline.

**Problem:** realize the designed roles within 16 GB RAM/100 GB disk and two weeks, balancing backend/media learning through experiments rather than requiring owner approval of every product.

**Selection:** Python/FastAPI; PostgreSQL metadata/jobs; SQLAlchemy/Psycopg/Alembic; separate Python worker; SeaweedFS pending validation; Boto3; FFmpeg/ffprobe; HLS/hls.js; vanilla TypeScript/Vite; Docker Compose. Publication-checked media reads and static frontend through API. Versions unpinned.

**Alternatives:** Java/Spring, Node/TypeScript or Go; SQLite/other server RDBMS/multiple DBMSs; dedicated broker; frontend frameworks; direct media reads/reverse proxy. [Comparison and sources](technology-selection.md).

**Rationale:** prioritize integration/correctness within the time budget. One coordination store keeps metadata/job transactions together; FFmpeg handles media. No requirement currently mandates a second DBMS/broker.

**Trade-offs:** application-managed queue/recovery; Spring/Go/messaging frameworks deferred; API media delivery consumes resources and needs bounded streaming. Not a universal Python/PostgreSQL superiority claim.

**Verification:** version-pinned storage/database/media/browser spikes and resource measurements, followed by end-to-end/failure acceptance. **Reconsider if:** integration fails or learning/resource/time constraints change. Preserve ADR-004/006/007/008/009/010/011 as history rather than deleting alternatives. This is an agent implementation choice, not a claim that the user individually approved every product.

## ADR-013 — Node.js + TypeScript + Express

**Context/problem:** language preference supports motivation in a learning project. The user dislikes Python, wants a change from Java and explicitly selected Node.js + TypeScript + Express. Initial selection missed that constraint.

**Decision:** Node.js/TypeScript/Express API and a separate Node.js/TypeScript worker. Inherit PostgreSQL jobs, SeaweedFS pending verification, FFmpeg/ffprobe, HLS/hls.js and Compose. Versions unpinned; no benchmark.

**Agent-selected supporting libraries:** Express 5 + Zod, Knex/pg with Knex migrations, AWS SDK for JavaScript v3, Vitest/Playwright and `child_process.spawn`. Do not silently substitute NestJS/Fastify. Avoid an initial ORM so job/recovery transactions and locks remain explicit.

**Alternatives/change rationale:** Python/FastAPI withdrawn for user preference; Java/Spring does not provide the desired change; Go/Rust remain technically possible but were not preferred. No general language superiority claim; upload/jobs/media do not require Python.

**Trade-offs:** explicit Express validation/error/OpenAPI setup; TypeScript does not replace runtime validation. Avoid event-loop blocking, implement stream backpressure and manage FFmpeg processes. Promises/async do not replace persisted work.

**Verification:** same-connection transactions, claims/races/retries, SDK multipart/presign/CORS, streaming, subprocess/heartbeat and existing spikes/acceptance. **Reconsider if:** integration/resource evidence requires adjustments; do not change language against the user choice. [Updated baseline and sources](technology-selection.md).

## ADR-014 — Documentation organization and Luna handoff

**Problem:** many root documents, unresolved implementation details and a learner needing diagrams/evidence for later review.

**Options:** flat files and whole-project delegation, or grouped context/design/research/decisions/implementation docs with index and gated milestones.

**Decision/rationale:** grouped docs, moved/relinked EN/VI pairs, one shared in-repo Mermaid source versioned with code instead of separate Figma/manual images. M0–M7 specify outputs/dependencies/gates; Luna performed a read-only audit, reviewer checks implementation evidence.

**Trade-offs:** old paths change; internal links repaired, external references should move to the index. Mermaid requires a supporting viewer; EN/VI still require synchronization. Handoff timing/bitrate/part-size values are initial engineering defaults, not measurements or individually user-approved requirements.

**Verification:** local link and Mermaid parser checks; runtime gates unrun. **Reconsider if:** individual ADR files improve navigation or unsupported viewers need SVG exports. [Index](../README.md), [plan](../05-implementation/implementation-plan.md), [handoff](../05-implementation/luna-handoff.md).
