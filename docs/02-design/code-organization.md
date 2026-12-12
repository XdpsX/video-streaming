# Code organization and engineering conventions

[Tiếng Việt](code-organization.vi.md) · [System design](system-design.md) · [Dependency diagram](diagrams.md#8-code-responsibilities-and-dependency-direction)

## Purpose and implementation status

Keep each responsibility easy to locate and reusable from HTTP, worker and tests. Use Node.js, TypeScript, Express and React with the existing workspace boundaries. The two-week budget favors explicit functions and small interfaces.

These are conventions for new work and incremental refactoring, not a claim that every existing module already complies. The upload application owns typed ports, domain errors, admission/replay/headroom policy, initialization, completion and recovery orchestration. API bootstrap calls `createUploadService` once with repository, storage and capacity adapters; routes call named service methods with business inputs. The completion service is composed inside that feature. `packages/db/src/upload-repository.ts` adapts atomic database operations. Routes map domain errors to HTTP, while readiness still probes PostgreSQL directly as an infrastructure check. Core has no runtime dependency on DB or storage packages. Completion verifies the streamed source and atomically queues a job; core/API suites cover these operations against the configured local services, while browser completion acceptance remains pending. Upload recovery and expiration run in the separate worker; media job processing has not been implemented.

Core returns a transport-neutral upload session result with camelCase application fields, a closed state union and a `Date`; it does not construct a status URL or serialize the public JSON. The API route owns that presenter, including the existing snake_case response and `/api/v1/upload-sessions/...` link. Real PostgreSQL/SeaweedFS integration tests live with the API composition project, so core policy tests do not add reverse workspace dependencies.

Runtime upload states, recovery kinds, error codes and shared limits are defined in `packages/core/src/uploads/constants.ts`. Core, the DB adapter and worker import these values so one policy change updates every call site. SQL migrations and the HTTP schema still spell out their durable/public contracts; change them alongside the constants when the contract itself changes.

The target is a pragmatic layered application with narrow ports at external boundaries. It does not require a separate domain package, an interface for every function, or a framework change.

## Responsibilities and allowed dependencies

| Location / role | Owns | Keep out |
|---|---|---|
| `apps/api/src/main.ts`, API/worker bootstrap | Read validated configuration, create clients/adapters, compose the upload service once, start and stop processes | Upload rules, SQL, per-request client construction |
| API routes and middleware | Parse HTTP input, validate its shape, map inputs to application calls and results/errors to HTTP/OpenAPI | SQL, direct SDK calls, capacity/lease decisions, retries of mutations |
| `apps/worker` entrypoint | Schedule finite reconciliation batches, pass cancellation, await shutdown | A second copy of upload orchestration or SQL |
| `packages/core` upload service | Close over repository, storage and capacity adapters; coordinate upload/admission/ownership/reconciliation through named methods | Express request/response, HTTP status codes in new domain errors, SDK commands, SQL/query builders |
| Pure policy functions within a core feature | Derive expected part sizes, evaluate input/state rules and retry eligibility using explicit arguments | I/O, environment variables, timers, system clock reads |
| Core-owned ports | Describe the persistence, storage and capacity capabilities actually consumed by an operation | Knex/S3 types, generic CRUD, hidden transactions |
| `packages/db` adapter | SQL, row locking, DB time, guarded mutations and atomic reservation transfers; map rows to plain records | HTTP responses, storage calls, orchestration of the upload workflow |
| `packages/storage` adapter | Translate explicit operations to S3, pagination, streaming, request timeouts and SDK error normalization | Admission policy, state transitions, DB access |
| React components | Render fields, progress and actions | Multipart retries, hashing or storage protocols |
| Feature hook, e.g. `useUpload` | React operation state, cancel/unmount cleanup, connect actions to the controller | PUT scheduling or SQL/storage details |
| Browser upload operations | File identity, saved create-request identity, session orchestration and transfer/retry through direct feature imports | React hook state, DOM rendering, raw fetch outside the HTTP adapter |
| Browser HTTP, hash and persistence adapters | Fetch/PUT, Web Worker hashing, validated local draft storage | Decisions about the entire workflow |

Backend call direction: entrypoint → application operation → port → adapter. API and worker construct concrete adapters at bootstrap. In the browser, the hook calls named upload operations, which import the HTTP/hash/persistence operations they use. Source imports in core point to its own contracts; adapters satisfy those contracts through structural typing or type-only imports. Never create a circular workspace/project-reference dependency. Keep browser contracts free of Node-only imports.

A port is a small TypeScript interface or object of functions. A factory assembles implementations without a DI container. New operations should not receive a Knex instance disguised behind a repository name. Existing concrete imports can remain until their bounded migration is verified; do not describe that interim arrangement as full dependency inversion.

### Readability and dependency construction

Optimize this learning project for a reader tracing one upload from the UI through HTTP, application policy, persistence/storage and back. Keep important steps and their order visible in the call sites. Prefer a direct import for a stable operation used by one feature when replacing it would not improve ownership, lifecycle or test isolation. Inject stateful infrastructure at a clear composition boundary; do not thread a dependency object through every helper just to make it injectable. Keep ports where they protect a real boundary or a meaningful test seam. Comments should explain a non-obvious system-design invariant or ordering constraint, not restate the code.

### Atomicity belongs in the persistence contract

Repository operations expose business-relevant atomic changes, such as `claimInitialization`, `attachStorageUpload` and later `finalizeUpload`. Each implementation checks current ownership and performs all related SQL on one transaction/connection. The application chooses the sequence of operations; the DB adapter guarantees each advertised atomic boundary.

Do not split reservation transfer into independent `saveSession`, `saveJob` and `releaseToken` calls. Do not hide storage calls inside a SQL transaction. A future cross-repository transaction abstraction is justified only by a concrete use case; retain the existing explicit transactions otherwise. Repository interfaces do not prove locking correctness; real PostgreSQL tests remain necessary.

### Input, output, validation and errors

- At HTTP and local-storage boundaries, start with `unknown`, validate required shapes and return typed values. A cast such as `payload as T` does not validate runtime data.
- Keep transport DTOs and domain records distinct where their semantics differ; mapping may be a small function, not a mandatory class. Use explicit request types instead of `Record<string, unknown>` after parsing.
- Use closed unions for known states and discriminated unions for worker messages/results. Validate external states before narrowing; avoid asserting arbitrary strings into the union.
- HTTP validates transport shape; application/persistence guards still enforce invariants for worker and non-HTTP callers. Some checks are intentionally repeated at different trust boundaries. Share pure rules when practical, without making the browser import backend clients.
- Represent expected application failures with domain codes or typed results. Map domain failures to HTTP in the API layer, and to recovery decisions in the worker. During migration preserve the documented HTTP status/code/retry behavior.
- Unexpected `TypeError` is an internal failure, not automatic proof of bad user input. Recognize malformed JSON/body-limit errors explicitly. Log unexpected failures with request/session identifiers; never log credentials or signed URLs.
- Use native SDK input/output inference. Do not use `as never`, `any` or caller-chosen generic responses to bypass type checking. A justified boundary assertion must be local and backed by validation or the library contract.

## SOLID applied to this codebase

SOLID concerns responsibilities and contracts; functions and composition can satisfy it without an inheritance hierarchy.

| Principle | Concrete application | Limit |
|---|---|---|
| Single responsibility | Separate transfer orchestration, part reconciliation, heartbeat lifetime and React state | Split by reason to change, not an arbitrary file/line limit |
| Open/closed | Inject storage/hash/persistence implementations; future changes can replace an adapter | Do not invent a plugin registry for hypothetical providers; changing policy code is legitimate |
| Liskov substitution | Every implementation/fake honors cancellation, error meaning, ownership and mutation guarantees in its interface | The same method signature alone does not establish equivalent behavior |
| Interface segregation | An operation consumes only initialization, part-upload or completion capabilities it needs | Introduce focused interfaces when consumers differ; no interface for each trivial helper |
| Dependency inversion | Application-owned contracts; bootstrap wires concrete DB/storage/capacity implementations | Passing a concrete Knex object is injection, but does not fully invert the dependency |

## Patterns to use and defer

| Pattern / practice | Decision and place | Reason / cost |
|---|---|---|
| Adapter | Use for S3, DB row mapping, browser HTTP/hash/persistence | External API details have one home; partly present already |
| Repository | Use a small upload persistence interface with atomic domain operations when migrating the current core dependency | Makes the contract explicit; avoid `BaseRepository<T>` and generic CRUD layers |
| Factory + composition root | Keep `createApp` and `createUploadStorage`; assemble backend resources at startup. Browser upload/resume/completion are module functions | Explicit lifetime for stateful resources; direct feature calls avoid an unnecessary controller factory |
| Application service / use case | `createUploadService` assembles repository/storage/capacity once and exposes named upload operations | Route calls stay focused on input and HTTP mapping; no per-operation dependency bag |
| State machine | Closed state types, explicit transition guards and ownership-checked DB mutations | Preserve the durable state model; no state-machine library or class per state is required |
| Strategy | Use a function parameter where an interchangeable behavior already exists, e.g. hashing | A second real policy may justify expansion; no new abstraction just to name a pattern |
| Observer / progress callback | Retain bounded progress callbacks from controller to UI | UI notifications are transient; they cannot replace durable job/session state |
| Unit of work | Keep explicit DB transactions inside atomic adapter operations | No generic transaction framework while current operations cover the need |
| CQRS/event sourcing, mediator/event bus, saga engine, abstract factories, singleton service locator | Defer | No demonstrated need; additional indirection and lifecycle/recovery work would compete with the learning scope |

The multi-step upload has recovery concerns, but that does not require adopting a saga framework. Use its already-designed persisted intent, reconciliation and owner checks.

## Naming, layout and review checks

- Group related behavior by feature inside the current packages as it grows; do not reorganize the whole repository into global `controllers/services/repositories` folders. Keep public exports intentional; `index.ts` should mainly assemble/re-export rather than accumulate unrelated implementations.
- Prefer names such as `reconcileStoredParts`, `transferPartBatch`, `upload-admission` and `upload-sessions`. Avoid catch-all `helpers`, `common`, `manager` or `utils` without a domain responsibility.
- Use named constants for policy values with units. Use the validated session's part geometry in browser calculations, or explicitly validate the supported geometry; never silently drift from server configuration. Do not edit historical migrations just to deduplicate constants.
- Extract repeated knowledge/behavior, not every pair of similar lines. Keep cancellation, settle-before-retry, lease ownership and transaction ordering visible when extracting functions.
- React render state comes from state/hooks, not ref mutations alone. Refs can hold abort handles; the hook must also drive visible busy state and release resources on unmount.
- Typecheck tests as well as source without emitting test code into production. Runtime TypeScript execution is not evidence of type safety. Integration fakes complement real DB/storage/browser checks.
- Before accepting a change, trace a request end to end: is HTTP adaptation confined to routes, the decision in core, the atomic mutation in DB, and SDK work in storage? Check imports, side effects and behavior, not folder names alone.

## Alternatives and rationale

1. Keep current files with naming/style cleanup only: cheapest now, but leaves intake policy in routes and concrete database coupling in core. Insufficient for the user's layer-consistency goal.
2. **Selected direction: keep the workspaces, refactor by behavior and add narrow ports at the existing boundaries.** It addresses the observed coupling while preserving explicit transaction/recovery logic and the short project budget. Adopt incrementally with regression checks.
3. Full Clean Architecture/DDD framework, generic repositories and a DI container: stronger formal structure can help a larger product, but adds abstractions without a current requirement. Reconsider only when concrete complexity warrants it. No framework or DBMS change follows from this choice.

This is a project-specific engineering judgment, not a claim that open-source projects uniformly use one architecture.

## Open-source references and limits

Reviewed on 2026-12-03. Links to moving branches are reading references, not reproducible dependency pins. No source was copied or executed.

| Primary source inspected | Observation | Project-specific takeaway |
|---|---|---|
| [Outline architecture](https://github.com/outline/outline/blob/main/docs/ARCHITECTURE.md) and [document creation command](https://github.com/outline/outline/blob/main/server/commands/documentCreator.ts) | Separates routes, commands, policies and presenters; the command still uses context and ORM models | Learn responsibility naming; do not claim it is pure Clean Architecture or copy its Koa/ORM/queue stack |
| [Medusa product HTTP route](https://github.com/medusajs/medusa/blob/develop/packages/medusa/src/api/admin/products/route.ts) and [creation workflow](https://github.com/medusajs/medusa/blob/develop/packages/core/core-flows/src/product/workflows/create-products.ts) | POST calls a separately defined workflow; the workflow composes named steps | Reuse orchestration beyond HTTP; its workflow SDK/container is not needed here |
| [Node.js Best Practices: layers](https://github.com/goldbergyoni/nodebestpractices/blob/master/sections/projectstructre/createlayers.md) | Recommends separating entrypoints, logic and data access; a guide, not a deployed application audit | Supports small layers with plain-data boundaries |
| [Express error handling](https://expressjs.com/en/5x/guide/error-handling/) | Rejected promises returned by Express 5 handlers reach error middleware | Remove forwarding-only catches when touching routes; retain catches that translate or recover |
| [TypeScript narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html) | Runtime checks narrow unknown values and discriminated unions support explicit cases | Validate external values; casts do not establish correctness |

Only the cited files/flows were inspected. Repository popularity is not proof of correctness, and their transaction/recovery designs were not audited. No Procureflow source was supplied or reviewed; this convention does not diagnose that project's implementation.

## Verified browser and error boundaries

The browser component renders state from `useUpload`, which owns Start/Resume/Pause, explicit busy state, overlap prevention and abort on unmount. The controller retains file/draft/session identity orchestration; shared upload progress and create-request types live in `upload/contracts.ts`. `part-transfer` declares only the API operations and storage PUT it consumes, schedules two-part batches, settles sibling requests before reconciliation/retry, centralizes progress reporting, and explicitly starts/stops heartbeat lifetime.

The HTTP adapter parses successful responses from `unknown`, checks session states and part geometry, and uses typed HTTP, network and protocol errors. It preserves aborts while reading a response body, treats an interrupted successful body read as a retryable network error, and treats malformed successful JSON as a protocol error. For a non-2xx response, malformed or unreadable error JSON falls back to the known status, while aborts and unexpected errors still propagate. The create request has an explicit input type, so callers cannot pass arbitrary records. Response validation does not replace the server's PostgreSQL/storage checks; it prevents malformed or unsupported API data from reaching upload scheduling.

Storage calls use native SDK command/output inference and shared timeout options; Node object streams are narrowed with `instanceof Readable`. Source and TypeScript tests are compiler-checked; test projects use `noEmit`. The DB adapter maps known persistence validation, capacity, idempotency and session failures to core domain errors; the API maps those codes to the established HTTP statuses. Unexpected TypeError maps to a generic 500. Parser syntax/size failures retain 400/413; unexpected failures log only request ID and error code. The upload path's application/adapter migration is implemented and has PostgreSQL/SeaweedFS/API evidence for initial upload and resume. Completion has compiler and behavioral test coverage, but its real-service acceptance remains pending; automatic recovery and worker job operations remain later work. See [boundary evidence](../05-implementation/experiments/code-quality.md#backend-application-and-adapter-boundary) and [completion evidence](../05-implementation/experiments/upload-completion.md).
