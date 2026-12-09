# Project instructions

## Scope and source of truth

- Read `docs/README.md` and the current design, work plan and evidence linked there before coding.
- User-selected backend is Node.js + TypeScript + Express. Do not substitute Python, NestJS, Fastify or another language/framework without an explicit user scope change.
- This is a local VOD learning project with a two-week maximum, 16 GB RAM and approximately 100 GB disk. Follow agreed acceptance criteria; cache/global CDN and a second input codec are stretch work.
- Existing ADRs contain history. Follow the current accepted stack decision; superseded language/framework rationale is not an implementation instruction.

## AI-assisted SDLC (durable workflow for every session)

This section is the canonical project workflow. Temporary plans and handoffs link here; they do not replace it. Optional agent skills may support this workflow; these rules apply independently of any plugin, model or implementation agent.

1. **Resume from evidence.** Read the documentation index, current work plan/handoff and progress/evidence before coding. Inspect the working tree and index; distinguish existing user changes from new work. Use current specs and ADRs, not chat memory or an obsolete plan. If a handoff has been retired, follow its replacement from the index.
2. **Bound the task.** Work on one bounded deliverable at a time. State the requirement/design references, scope, deliverable and observable acceptance checks. Settle routine choices autonomously; ask for missing intent, scope changes, costs or destructive actions not already authorized. Do not ask the learner to approve each implementation detail.
3. **Implement and investigate.** Implement only the bounded task. For bug fixes and important logic, demonstrate a failing behavioral check before the fix, then verify it passes. Investigate the cause before changing code. Use checks proportionate to the change; prose-only edits do not need application tests.
4. **Verify actual behavior.** Run the relevant commands and inspect their complete results. Use real PostgreSQL, storage or browser checks where acceptance requires them. Record failures, blocked/unrun checks and limitations explicitly; never turn a test omission into a success claim.
5. **Review and repair.** Compare the implementation and evidence with the requirements/design, including races, recovery and ownership where relevant. A passing suite or an implementer's report alone does not establish acceptance. When work is delegated, the coordinating reviewer checks the result; preserve the selected execution method and do not spawn extra agents without authorization. Fix findings and rerun affected checks before closing the task.
6. **Close and hand off.** Update affected EN/VI design docs, ADRs, diagrams and runbook; record status and evidence links in `docs/05-implementation/progress.md`. Explain what changed, how to run/demo it, what the result proves and what remains incomplete. Leave one clear next task. Do not require the learner to personally validate SQL/lease correctness before routine work can continue.

Temporary notes may be removed only after useful decisions, instructions and evidence have been transferred to durable sources and incoming links repaired. Preserve unresolved findings and meaningful experiment evidence. Planning does not authorize staging, commits, merges, deployment or changes to unrelated data.

## Implementation constraints

- Implement one bounded deliverable at a time. Resolve routine details within scope, record reasoning, and preserve prior alternatives in the ADR log.
- Keep API/worker separate processes, one transcoding runner, five waiting reservations and at most three attempts including the first.
- Do not confuse in-memory timers/Promises with durable work. Transactions, ownership checks and storage reconciliation must follow the design.
- Verify real PostgreSQL/storage/browser behavior where required. Never claim SQLite, mocks or SDK-only tests prove PostgreSQL locks, signed URL validation or browser CORS.
- Before installing, choose supported compatible versions from official documentation and pin versions/lockfiles. Do not install floating `latest` as a reproducibility claim.
- Preserve user files and the existing Git index. Do not reset, stage, commit, delete volumes or broadly clean containers unless separately authorized.
- Repository planning does not grant cloud spend, public deployment or destruction of unrelated data. Do not expose local services beyond loopback by default.

## Readability for the learning project

- Optimize for a learner following one upload request across the system. Keep the order and responsibility of each design step visible in names and call sites.
- Prefer a direct import for a stable operation used by one feature when substituting it would not improve ownership, lifecycle or test isolation. Inject infrastructure adapters at a clear composition boundary; do not pass a dependency bag through every helper by default.
- Add short comments where the reason for an order, guard or recovery boundary is not obvious from the code. Explain the relevant system-design invariant; do not narrate syntax or repeat a function name.
- Keep these readability choices subordinate to validation, transaction atomicity, operation ownership, cancellation and error behavior. Do not remove a port or transaction boundary merely to reduce indirection.

## Documentation and reporting

- Write durable docs and code so they remain understandable without task plans, issue trackers or chat history. Name files, modules, tests and headings by domain responsibility or observable behavior, not milestone/issue identifiers, model names or agent names. Explain the actual behavior and rationale instead of saying "as decided in task X" or "implemented by model Y". A traceability link may supplement a complete explanation; it must not carry the explanation.
- Keep execution assignments, task status and model/agent routing in temporary coordination material only. When promoting that material into durable docs, remove those dependencies. Preserve concrete technical identifiers and versions where needed to reproduce behavior; these are different from who implemented it or which planning label was used.
- Keep design EN/VI pairs consistent. Mermaid diagrams live in `docs/02-design/diagrams.md`; update affected diagrams with design changes.
- Record delivery status in `docs/05-implementation/progress.md` with actual commands/results and links to experiment evidence. Unrun/blocked tests remain visibly incomplete.
- Run meaningful checks appropriate to the change. Keep a short learner explanation: what changed, how to run it, what the result demonstrates, and remaining limitations.
- When runtime access fails, record the actual error and continue independent work. Do not disable security controls, invent successful output or silently weaken acceptance criteria.
