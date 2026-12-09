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
| ADR-003 | Single-node SeaweedFS local storage | Accepted for tested local configuration; broader storage behavior remains unverified |
| ADR-004 | PostgreSQL jobs versus a separate broker | Selected initial design; admission fixes pass regression checks, independent review pending |
| ADR-005 | Multiple quality levels and ABR | Behavior accepted; tools/protocol open |
| ADR-006 | FFmpeg/ffprobe media processing/inspection | Selected initial tools; processing not yet implemented |
| ADR-007 | HLS and hls.js MVP playback | Selected initial playback design; not yet implemented |
| ADR-008 | Modular backend and separate worker, without microservices | Accepted architecture direction |
| ADR-009 | Upload reservations and retained execution slot during retry | Selected design; reservation claim fix passes regression checks, independent review pending |
| ADR-010 | Separate video, upload, job and attempt lifecycles | Accepted data model direction |
| ADR-011 | HTTP/JSON, polling and safely repeatable mutations | Accepted API direction; routes not implemented |
| ADR-012 | Python/FastAPI, PostgreSQL and initial implementation stack | Superseded by ADR-013; historical rationale retained |
| ADR-013 | Node.js + TypeScript + Express | Accepted backend; database library pins recorded; broad integration work remains |
| ADR-014 | Grouped docs and shared Mermaid | Documentation organization implemented |
| ADR-015 | Durable documentation lifecycle | Accepted |
| ADR-016 | React + TypeScript + Vite frontend baseline | Accepted; the initial uploader and reload/resume UI are implemented, with resume review pending |

Entries preserve alternatives and decisions over time. ADR-012 is historical and superseded; ADR-013 records the backend stack, ADR-015 governs document lifecycle, and ADR-016 records the current frontend choice. Decision status is separate from implementation/evidence status.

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

**Trade-offs:** session management, temporary URLs, CORS and storage/database consistency. Multipart alone does not provide reload recovery. The implementation restores the saved title and request key after a lost create response, validates reselected content with full SHA-256, and reconciles actual storage after an ambiguous part PUT before retry; independent re-review of these corrections is pending.

**Verification:** local Chrome evidence confirms interruption/reload sends only missing parts and storage reconciliation finds a part whose successful PUT response was lost. Lost completion response detection is still unverified. **Reconsider if:** local storage fails requirements or integration exceeds the time budget. [Research and sources](../03-research/technical-research-upload.md) and [resume evidence](../05-implementation/experiments/upload-resume.md).

## ADR-003 — SeaweedFS local evaluation

**Problem:** local media storage must retain data and expose required upload APIs without cloud costs.

**Options reviewed:** LocalStack, SeaweedFS, Adobe S3Mock and Moto.

**Current choice:** single-node SeaweedFS 4.55 with a persistent local volume for this project's local storage. The recorded Chrome checks passed multipart with three parts, ETag/CORS visibility, exact byte/SHA-256 match, tampered/expired signature rejection and persistence after restart. Separate resume evidence covers reload/reselection and part reconciliation on this local configuration; resource limits and every S3 behavior remain unverified. See [storage experiment](../05-implementation/experiments/local-runtime-and-storage.md) and [resume evidence](../05-implementation/experiments/upload-resume.md).

**Why not the others first:** LocalStack's current Hobby matrix excludes local persistence; S3Mock does not validate URL signatures/expiration and does not officially support persisted-data reuse across restarts; Moto persistence remains unverified. Unverified does not establish that Moto cannot support it.

**Trade-offs:** S3 API compatibility is not whole-AWS emulation; another service and measured resource use are required.

**Remaining verification:** independent review of browser resume, abort/recovery behavior and resource measurements. **Reconsider if:** these tests fail or setup exceeds hardware/time constraints. [Research](../03-research/technical-research-upload.md).

## ADR-004 — Proposed PostgreSQL job table

**Problem:** preserve work for worker execution/recovery while limiting duplicate logical work.

**Alternatives considered:** PostgreSQL job tables, RabbitMQ plus a database, SQS plus a database.

**Decision/rationale:** colocate metadata and jobs in PostgreSQL with a separate worker, reducing services and allowing video/job state in one transaction. The two-week budget and small local workload motivate this choice. The admission corrections now pass isolated PostgreSQL regression tests; independent review remains before acceptance.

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

**Selection/rationale:** FFmpeg/ffprobe cover the MVP roles with fewer tools. A separate packager is not required for one protocol, two quality levels and no DRM requirement.

**Trade-offs:** command, resource, timeout and subprocess management; one encoder process can consume many CPU threads. No speed comparison exists yet.

**Verification:** audio/silent fixtures, resolutions, output completeness, kill/retry and CPU/RAM remain unrun. **Reconsider if:** specialized packaging requirements emerge or tests fail. [Comparison, sources and experiments](../03-research/technical-research-media.md). No FFmpeg version is pinned in the media worker because that component is not implemented.

## ADR-007 — Proposed HLS and hls.js

**Problem:** Chrome playback needs multiple quality levels, adaptation and seeking.

**Options:** HLS + hls.js, DASH with a player such as Shaka, both protocols, or custom ABR. Shaka can also play HLS.

**Selection/rationale:** HLS + hls.js uses existing ABR and focuses on one pipeline. Both protocols are unnecessary for current requirements. Shaka remains valid but multi-protocol support is not needed; custom ABR exceeds the current focus.

**Initial proposed settings:** MPEG-TS segments avoid an additional fMP4 initialization resource in the first version; fMP4 remains a valid alternative. Approximately 4-second segments start measurement; bitrates remain open. No format performance conclusion is claimed.

**Trade-offs:** DASH implementation deferred; browser/library dependencies; correct segment preparation and CORS/distribution still required.

**Verification:** Chrome, seeking, fast/slow network, actually played quality and buffering remain unrun. **Reconsider if:** platforms/protocols expand or tests fail. [Sources and experiments](../03-research/technical-research-media.md). hls.js has not been added to the frontend.

## ADR-008 — Modular backend and separate worker

**Problem:** isolate CPU-intensive work from requests while fitting a two-week implementation/learning budget.

**Options:** one process; separate API/worker sharing codebase/modules; independent upload/video/job microservices.

**Decision/rationale:** the middle option preserves responsibility boundaries with less communication/operational setup. API and worker are separate processes in one repository, can share modules/image, and share machine CPU/RAM. Independent process restart helps recovery exercises but requires durable ownership and child-process supervision. Language/DBMS are recorded in later decisions.

**Trade-offs:** shared code/schema require discipline; full microservices deployment is deferred. **Verification:** worker failure preserves jobs and resource-limited API remains responsive. **Reconsider if:** independent deployment/scale/team requirements emerge. [System design](../02-design/system-design.md).

## ADR-009 — Upload reservations and retry slot retention

**Problem:** concurrent upload completion must not exceed five waiting jobs; failed active work must not overflow an already full queue.

**Options:** count only at session creation; reject at completion despite earlier acceptance; or reserve capacity durably at admission.

**Decision/rationale:** reserve from five waiting-capacity tokens, then transfer the holder from session to job without additional capacity. Starting execution moves to the single execution slot; retain that slot during retry waiting to preserve queue limits. The current implementation has a reproduced defect: it can claim an unreserved queued job. Fix and regression-check the invariant before accepting the implementation.

**Trade-offs:** slow uploads hold reservations and retries delay subsequent work; expiration and atomic capacity updates are necessary. Retry-slot retention is the selected design, but retry behavior has not been implemented or validated.

**Verification:** concurrent creation/completion, failed active job with five waiting tokens occupied, restart and cleanup without reservation/slot leaks. **Reconsider if:** fairness/throughput requirements grow; revisit retry capacity or admission. [Details](../02-design/system-design.md).

## ADR-010 — Separate video, upload and processing lifecycles

**Problem:** uploaded videos may still be invalid, require repeated execution or leave partial output; recovery must preserve one user-visible video.

**Options:** a combined record/state, or linked video/session/job/attempt groups.

**Proposal/rationale:** separate lifecycles, one logical job per video/version, recorded attempts and a publication pointer to validated output. Preserve execution history and distinguish failures.

**Trade-offs:** more records/transitions and atomic coordination rules. Logical groups do not imply separate databases; the current physical schema uses PostgreSQL. Splitting coordination stores requires a consistency redesign.

**Verification:** initial physical schema/admission tests ran on PostgreSQL; review found an unreserved-job claim and failed rollback. Repeated completion, retry cap, stale-owner rejection and READY publication remain unimplemented/unverified. **Reconsider if:** replacement/reprocessing requirements change or model complexity exceeds scope. See [data model](../02-design/data-and-states.md), [initial database evidence](../05-implementation/experiments/database-admission.md) and [review](../05-implementation/experiments/database-admission-review.md).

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

**Decision:** Node.js/TypeScript/Express API and a separate Node.js/TypeScript worker. Use PostgreSQL jobs, SeaweedFS in the tested local configuration, FFmpeg/ffprobe, HLS/hls.js and Compose. Supporting versions are pinned in the manifests/lockfile where selected; broad integration and media validation remain incomplete. No benchmark.

**Supporting libraries:** Express 5 and Knex/pg are in the current project; Knex migrations use its programmatic API. The AWS SDK for JavaScript v3 is the planned storage client. Vitest/Playwright are testing candidates, not installed dependencies. Do not silently substitute NestJS/Fastify. Avoid an initial ORM so job/recovery transactions and locks remain explicit.

**Alternatives/change rationale:** Python/FastAPI withdrawn for user preference; Java/Spring does not provide the desired change; Go/Rust remain technically possible but were not preferred. No general language superiority claim; upload/jobs/media do not require Python.

**Trade-offs:** explicit Express validation/error/OpenAPI setup; TypeScript does not replace runtime validation. Avoid event-loop blocking, implement stream backpressure and manage FFmpeg processes. Promises/async do not replace persisted work.

**Verification:** same-connection transactions, claims/races/retries, SDK multipart/presign/CORS, streaming, subprocess/heartbeat and existing spikes/acceptance. **Reconsider if:** integration/resource evidence requires adjustments; do not change language against the user choice. [Updated baseline and sources](technology-selection.md).

## ADR-014 — Documentation organization and implementation handoff

**Problem:** many root documents, unresolved implementation details and a learner needing diagrams/evidence for later review.

**Options:** flat files and whole-project delegation, or grouped context/design/research/decisions/implementation docs with index and gated milestones.

**Decision/rationale:** grouped docs, moved/relinked EN/VI pairs, one shared in-repo Mermaid source versioned with code instead of separate Figma/manual images. The implementation plan specifies outputs/dependencies/gates and evidence is reviewed before acceptance.

**Trade-offs:** old paths change; internal links should resolve through the documentation index. Mermaid requires a supporting viewer; EN/VI pairs need synchronization. Durable technical defaults belong in the relevant design documents; temporary handoffs point there rather than owning the only explanation.

**Verification:** documentation links and Mermaid syntax were checked; actual runtime evidence is kept in the experiment reports. **Reconsider if:** individual ADR files improve navigation or unsupported viewers need SVG exports. [Index](../README.md), [plan](../05-implementation/implementation-plan.md), [handoff](../05-implementation/implementation-handoff.md).

## ADR-015 — Durable documentation lifecycle

**Problem:** durable design must remain understandable after temporary plans, issues or agent assignments are removed.

**Decision:** project context, design/API, decisions, research and run instructions live with the codebase and explain current behavior, rationale, evidence and limitations. Plans/handoffs coordinate bounded work and point to durable sources; progress stores status and links; experiments preserve reproducible results, including failures and unresolved findings. Name durable files/headings by domain or behavior, not milestone, issue or implementer. The repository [AI-assisted SDLC](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session) is the canonical workflow.

**Trade-offs:** some material appears in both EN and VI, so paired edits and link checks are required. Historical evidence remains separate from current design; ADRs summarize decisions and link to research instead of duplicating it.

**Verification:** documentation index describes ownership/lifecycle; EN/VI links and local links are checked when documents change. Temporary coordination files can be retired only after their unique decisions/evidence have durable homes and incoming links are repaired.

## ADR-016 — React + TypeScript + Vite frontend

**Problem:** organize upload state, status and playback UI while keeping the browser implementation learnable and bounded.

**Decision:** use React + TypeScript + Vite for the frontend. Build static assets for Express to serve; use Vite's dev server during development. Keep display components separate from upload/resume, incremental file-hashing and player lifecycle modules. Use hls.js when playback is implemented. This adds no runtime service.

**Alternatives and rationale:** vanilla TypeScript has fewer dependencies but requires more manual DOM/state coordination; Vue is also suitable; Angular has no separate learning target in this project. React's component/state model fits the expected upload and status screens. This is a fit assessment, not a benchmark or claim of universal superiority. Do not add Next.js/SSR, Redux or a UI component suite without a demonstrated need.

**Status and verification:** decision accepted; no React dependencies or UI flow are currently implemented. Add supported, compatible pinned versions and update the lockfile only after the preceding database gate is accepted. Verify upload hashing stays off the UI thread with bounded memory and that player resources are cleaned up during lifecycle changes.

## ADR-017 — Explicit layer responsibilities and incremental dependency inversion

**Problem:** the workspace split is useful, but intake policy in routes, concrete DB dependencies and HTTP-shaped errors in core, type-erasing wrappers and combined browser orchestration make responsibilities less consistent. The user requests open-source-informed conventions and practical SOLID/pattern use.

**Decision:** retain the current stack and workspaces. Define responsibilities and allowed dependencies in [code organization](../02-design/code-organization.md), and incrementally isolate application operations behind narrow, application-owned persistence/storage/capacity contracts. Wire adapters at bootstrap. Apply SRP, contract substitution, interface segregation and dependency inversion with functions/composition; preserve existing factories and adapters. Use domain-specific atomic repository operations and typed state transitions.

**Alternatives and rationale:** style-only cleanup leaves observed coupling; a full DDD/Clean Architecture framework, generic CRUD base classes and a DI container add complexity without a concrete requirement. A small layered approach addresses the observed boundaries within the two-week scope. [Inspected primary sources and their limits](../02-design/code-organization.md#open-source-references-and-limits) inform this project-specific judgment; they are not a template to copy wholesale.

**Trade-offs:** some contracts/mapping and regression work are added. Keep transaction/ownership rules explicit; a repository must not fragment atomic reservation changes or hide storage I/O in transactions. No CQRS/event-sourcing/saga framework, new DBMS, framework substitution or extra runtime service follows from this decision.

**Status and verification:** the upload boundary is implemented with core-owned repository/storage/capacity ports. API bootstrap composes adapters once through `createUploadService`; the DB adapter retains ownership and transaction rules. Core tests pass 12/12 and API integration/contract tests pass 24/24 against configured PostgreSQL and storage; typecheck passes. Browser end-to-end verification after the readability refactor remains open. This refactor does not implement worker recovery or job processing. ADR-018 narrows how dependency injection is applied while preserving these layer boundaries.

## ADR-018 — Readable dependency construction

**Problem:** applying dependency inversion everywhere can make a learner trace bags of function-valued dependencies through helpers that have no independent lifecycle or substitution need. The layer boundaries still need explicit adapters and testable ownership.

**Decision:** keep ADR-017's workspace, layer, port and atomicity direction. Clarify its default: prefer a direct import for a stable, feature-local operation when replacement adds no meaningful isolation or lifecycle control. Inject stateful infrastructure and policies that genuinely vary at the composition boundary. Do not require every operation to accept a dependency object. Explain non-obvious system-design ordering and invariants with short comments. Keep validation, transaction ownership and recovery boundaries intact.

**Alternatives and rationale:** mandatory injection makes simple call paths harder to follow without adding a useful seam; removing all injection would couple infrastructure lifetimes and weaken focused tests. A selective approach keeps the boundaries that protect real behavior while reducing incidental indirection for learners.

**Trade-offs:** some stable leaf operations will be less replaceable in isolation. If a real second implementation, lifecycle need or difficult behavioral test appears, introduce an explicit seam at that boundary rather than restoring dependency bags by default. No change to stack, API, data model or runtime behavior is authorized by this decision.

**Status and verification:** accepted as the readability guideline. Browser upload/resume/completion use module functions and direct feature imports; backend upload operations use a service that closes over adapters once. Web and core tests pass 30/30 and 12/12; API integration tests pass 24/24, and typecheck passes. The API suite exercises configured PostgreSQL and storage. Browser end-to-end acceptance after the refactor remains open. Preserve ADR-017's layer direction and apply this narrower rule where a real replacement or lifecycle need does not justify injection.
