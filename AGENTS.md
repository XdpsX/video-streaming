# Project instructions

## Scope and source of truth

- Read `docs/README.md`, `docs/05-implementation/luna-handoff.md` and the milestone in `docs/05-implementation/implementation-plan.md` before coding.
- User-selected backend is Node.js + TypeScript + Express. Do not substitute Python, NestJS, Fastify or another language/framework without an explicit user scope change.
- This is a local VOD learning project with a two-week maximum, 16 GB RAM and approximately 100 GB disk. Follow agreed acceptance criteria; cache/global CDN and a second input codec are stretch work.
- Existing ADRs contain history. ADR-013 is the current language/stack update; superseded Python rationale is not an implementation instruction.

## Implementation workflow

- Implement one milestone at a time. Resolve routine details within scope, record reasoning, and preserve prior alternatives in the ADR log.
- Keep API/worker separate processes, one transcoding runner, five waiting reservations and at most three attempts including the first.
- Do not confuse in-memory timers/Promises with durable work. Transactions, ownership checks and storage reconciliation must follow the design.
- Verify real PostgreSQL/storage/browser behavior where required. Never claim SQLite, mocks or SDK-only tests prove PostgreSQL locks, signed URL validation or browser CORS.
- Before installing, choose supported compatible versions from official documentation and pin versions/lockfiles. Do not install floating `latest` as a reproducibility claim.
- Preserve user files and the existing Git index. Do not reset, stage, commit, delete volumes or broadly clean containers unless separately authorized.
- Repository planning does not grant cloud spend, public deployment or destruction of unrelated data. Do not expose local services beyond loopback by default.

## Documentation and reporting

- Keep design EN/VI pairs consistent. Mermaid diagrams live in `docs/02-design/diagrams.md`; update affected diagrams with design changes.
- Record milestone status in `docs/05-implementation/progress.md` with actual commands/results and links to experiment evidence. Unrun/blocked tests remain visibly incomplete.
- Run meaningful checks appropriate to the change. Keep a short learner explanation: what changed, how to run it, what the result demonstrates, and remaining limitations.
- When runtime access fails, record the actual error and continue independent work. Do not disable security controls, invent successful output or silently weaken acceptance criteria.
