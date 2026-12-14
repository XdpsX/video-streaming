# Documentation map / Chỉ mục tài liệu

This index identifies the current design, operating instructions and evidence. English files are the implementation reference; `.vi.md` files explain the same decisions for Vietnamese learners. Mermaid diagrams have one shared source.

## Start here

1. [Requirements](01-context/requirements-and-constraints.md): scope, acceptance requirements and machine limits.
2. [System design](02-design/system-design.md), [data and states](02-design/data-and-states.md), [API contract](02-design/api-contract.md) and [diagrams](02-design/diagrams.md): intended behavior and architecture.
   [Code organization](02-design/code-organization.md) / [quy ước tổ chức code](02-design/code-organization.vi.md): layer responsibilities, SOLID, patterns, alternatives and inspected open-source references. Browser and upload-backend boundary corrections have passed independent review within the recorded scope; see progress for remaining features.
3. [Code-reading guide](05-implementation/code-reading-guide.md) / [hướng dẫn lần theo code](05-implementation/code-reading-guide.vi.md): trace upload creation and completion from the browser through PostgreSQL and storage.
4. [Technology decisions](04-decisions/technical-decisions.md) and [technology selection](04-decisions/technology-selection.md): current choices, alternatives and trade-offs.
5. [Local runbook](05-implementation/runbook.md): how to start the current environment.
6. [Implementation plan](05-implementation/implementation-plan.md) and [progress](05-implementation/progress.md): current execution order and evidence-backed status.

Vietnamese entry points: [yêu cầu](01-context/requirements-and-constraints.vi.md), [thiết kế](02-design/system-design.vi.md), [kế hoạch](05-implementation/implementation-plan.vi.md) and [quyết định](04-decisions/technical-decisions.vi.md).

## Source of truth and document lifecycle

| Document type | Source of truth | Lifecycle and contents |
|---|---|---|
| Project context | `01-context/` | Requirements, constraints and unresolved product needs live with the project. Keep requirement IDs and acceptance conditions. |
| Design and API | `02-design/` and `apps/api/openapi.yaml` | Intended architecture, state semantics, recovery behavior and HTTP schema. OpenAPI is the detailed HTTP schema; Markdown explains behavior and recovery. Label unimplemented behavior as intended. |
| Decisions | `04-decisions/` | ADRs preserve alternatives, rationale, trade-offs and superseded history. Current choices are marked separately from historical proposals. |
| Research | `03-research/` | Keep source analysis and measurements that remain useful. ADRs summarize the choice and link here instead of copying the full research rationale. |
| Run instructions | `05-implementation/runbook.md` | Commands that work for the current local setup and their demonstrated limits. |
| Plans and handoffs | `05-implementation/implementation-plan*.md` | Temporary coordination: order, scope, dependencies and acceptance gates. They point to durable design rather than owning technical defaults. Retire or shorten them when the work ends. |
| Progress | `05-implementation/progress.md` | Compact status and links only. Do not duplicate test output. |
| Experiments | `05-implementation/experiments/` | Preserve reproducible commands, actual outputs, failures, environment and limits that inform later decisions. Findings remain until corrected by new evidence. |

The session workflow is maintained in [AGENTS.md](../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session). It applies to every task; this index and the plan link to it instead of maintaining another checklist.

## Catalog

| Area | English / shared | Tiếng Việt |
|---|---|---|
| Problem and requirements | [Problem definition](01-context/problem-definition.md); [requirements](01-context/requirements-and-constraints.md) | [Bài toán](01-context/problem-definition.vi.md); [yêu cầu](01-context/requirements-and-constraints.vi.md) |
| Architecture and behavior | [System design](02-design/system-design.md); [data and states](02-design/data-and-states.md); [API contract](02-design/api-contract.md); [shared Mermaid diagrams](02-design/diagrams.md) | [Thiết kế hệ thống](02-design/system-design.vi.md); [dữ liệu và trạng thái](02-design/data-and-states.vi.md); [hợp đồng API](02-design/api-contract.vi.md) |
| Code conventions | [Code organization, SOLID and patterns](02-design/code-organization.md) | [Tổ chức code, SOLID và pattern](02-design/code-organization.vi.md) |
| Reading the code | [Upload flow guide](05-implementation/code-reading-guide.md) | [Hướng dẫn luồng upload](05-implementation/code-reading-guide.vi.md) |
| Research | [Upload](03-research/technical-research-upload.md); [jobs](03-research/technical-research-jobs.md); [media](03-research/technical-research-media.md) | [Upload](03-research/technical-research-upload.vi.md); [job](03-research/technical-research-jobs.vi.md); [media](03-research/technical-research-media.vi.md) |
| Decisions | [ADR log](04-decisions/technical-decisions.md); [technology selection](04-decisions/technology-selection.md) | [Nhật ký ADR](04-decisions/technical-decisions.vi.md); [lựa chọn công nghệ](04-decisions/technology-selection.vi.md) |
| Execution coordination | [Implementation plan](05-implementation/implementation-plan.md); [upload recovery plan](05-implementation/upload-recovery-plan.md); [current handoff](05-implementation/implementation-handoff.md); [progress](05-implementation/progress.md) | [Kế hoạch tổng thể](05-implementation/implementation-plan.vi.md); [job runner và kiểm tra đầu vào](05-implementation/media-job-runner-plan.md) |
| Running and evidence | [Runbook](05-implementation/runbook.md); [experiment template](05-implementation/experiment-template.md); [local runtime/storage](05-implementation/experiments/local-runtime-and-storage.md); [database admission](05-implementation/experiments/database-admission.md); [database review findings](05-implementation/experiments/database-admission-review.md); [database corrections](05-implementation/experiments/database-admission-corrections.md); [initial upload](05-implementation/experiments/upload-initial-upload.md); [initial upload review](05-implementation/experiments/upload-initial-review.md); [upload resume](05-implementation/experiments/upload-resume.md); [upload resume review](05-implementation/experiments/upload-resume-review.md); [upload completion](05-implementation/experiments/upload-completion.md); [media inspection acceptance](05-implementation/experiments/media-job-runner.md#local-file-inspection-acceptance-2026-12-13); [worker source and failure outcomes](05-implementation/experiments/media-source-runner.md#failure-outcome-reporting-correction-2026-12-14); [code-quality review and corrections](05-implementation/experiments/code-quality.md); [OpenAPI](../apps/api/openapi.yaml) | [Runbook](05-implementation/runbook.md) |

## File inventory and maintenance

| Files | Purpose and lifecycle | Action |
|---|---|---|
| `01-context/problem-definition{,.vi}.md` | Problem history, discussion register and scope questions | Keep context; update when requirements or assumptions change |
| `01-context/requirements-and-constraints{,.vi}.md` | Requirement IDs, acceptance criteria and local constraints | Keep authoritative for scope; preserve IDs and evidence conditions |
| `02-design/system-design{,.vi}.md` | Roles, boundaries, recovery and implementation/design distinction | Keep paired; update when architecture changes |
| `02-design/data-and-states{,.vi}.md` | Data model, lifecycle transitions and durable technical defaults | Keep paired; align API, schema and recovery rules |
| `02-design/api-contract{,.vi}.md` and `apps/api/openapi.yaml` | HTTP semantics plus detailed schemas for implemented upload routes and later design routes | Keep paired; complete OpenAPI before implementing each remaining route |
| `02-design/diagrams.md` | Shared Mermaid architecture, flows and ERD | Keep one source; update affected diagrams with design changes |
| `03-research/technical-research-{upload,jobs,media}{,.vi}.md` | Source analysis, alternatives and experiment questions | Keep useful research; link from ADRs instead of copying detailed rationale |
| `04-decisions/technical-decisions{,.vi}.md` | ADR history, current decisions, alternatives and trade-offs | Append decisions; retain superseded history with clear status |
| `04-decisions/technology-selection{,.vi}.md` | Current stack, exact pins and role-fit rationale | Keep paired; update versions with supporting evidence and lockfile |
| `05-implementation/implementation-plan{,.vi}.md` | Temporary milestone order, dependencies and acceptance gates | Coordinate work; trim/retire when done without moving design ownership here |
| `05-implementation/implementation-handoff.md` | Temporary current assignment and entry conditions | Update per bounded task; retire when no longer needed |
| `05-implementation/upload-recovery-plan.md` | Recovery/expiration task order, storage-revocation gate and acceptance | Keep status synchronized with the experiment; retire after transferring durable evidence |
| `05-implementation/progress.md` | Compact status and evidence links | Keep status/link only; experiment reports own details |
| `05-implementation/runbook.md` | Commands and current local runtime behavior | Keep runnable instructions and limits current |
| `05-implementation/experiment-template.md` | Fields for reproducible experiment evidence | Keep reusable template; IDs here are traceability metadata |
| `05-implementation/experiments/local-runtime-and-storage.md` | Recorded scaffold and browser storage checks, including limits | Preserve as evidence; not a general plan |
| `05-implementation/experiments/database-admission.md` | Initial real-PostgreSQL run and three tests | Preserve as historical evidence, not current acceptance |
| `05-implementation/experiments/database-admission-review.md` and `database-admission-corrections.md` | Original reproduced failures and regression evidence for their corrections | Keep both; correction evidence includes independent review |
| `05-implementation/experiments/upload-initial-upload.md` | Real PostgreSQL, SeaweedFS and Chrome evidence for the initial upload slice | Keep as evidence; resume/completion/recovery are not covered |
| `05-implementation/experiments/upload-initial-review.md` | Reproduced findings and regression evidence for initial upload retry and ownership fixes | Preserve findings and verification limits until review confirmation |
| `05-implementation/experiments/upload-resume.md` | Local Chrome/PostgreSQL/SeaweedFS resume and file-identity evidence, including review corrections | Keep independent re-review gate and stated limits visible |
| `05-implementation/experiments/upload-recovery.md` | Recovery implementation checks, storage-revocation gate and restart evidence | Keep browser acceptance limits visible |

## Current implementation status

Browser code-quality findings are closed after [independent re-review](05-implementation/experiments/code-quality.md#independent-confirmation-of-browser-review-fixes). Both backend findings are also closed after [independent confirmation](05-implementation/experiments/code-quality.md#independent-confirmation-of-backend-boundary-corrections): typed core results, API presentation, acyclic workspace dependencies and retained integration checks. Earlier upload recovery checks passed before the current late-initializer and in-flight PUT review corrections; current core/worker tests pass 25/25 and typecheck/lint pass, while PostgreSQL/SeaweedFS runtime reruns were blocked by refused local connections. The previously deferred browser run remains open. Worker job execution, playback and the whole codebase are not declared complete. Durable conventions and research references live in the code-organization documents above; temporary local coordination notes are not required to understand these results.

Initial upload, resume and completion have historical passing evidence within the recorded local test limits, including two consecutive Chrome runs (4/4) and PostgreSQL/SeaweedFS API checks (24/24). The latest cleanup-hardening rerun could not connect to PostgreSQL, so the path-based completion fixture remains unverified in Chrome. The current recovery corrections still need PostgreSQL/SeaweedFS runtime reruns and process-restart verification; local endpoints refused connections during this run. See [completion evidence](05-implementation/experiments/upload-completion.md#e2e-setup-cleanup-failure-path-hardening), [recovery evidence](05-implementation/experiments/upload-recovery.md) and [progress](05-implementation/progress.md). Local-file media inspection is accepted; durable media job execution and playback remain unimplemented.
