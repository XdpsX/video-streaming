# Current implementation handoff

This file is temporary execution coordination. Durable behavior and technical defaults live in the linked design and decision documents; this handoff can be shortened or retired when M1 is accepted.

## Current assignment: correct and re-review database admission

**Status:** M0 is accepted. M1 remains incomplete because the review reproduced (1) a queued job claim without a waiting reservation and (2) a failed migration rollback (`2BP01`). Do not begin M2 until both findings are corrected and independently checked against PostgreSQL. Preserve the original run and review evidence: [database admission](experiments/database-admission.md) and [review findings](experiments/database-admission-review.md).

Read [AGENTS.md](../../AGENTS.md), the [implementation plan](implementation-plan.md), [data and states](../02-design/data-and-states.md), [API contract](../02-design/api-contract.md), [system design](../02-design/system-design.md), and [current decisions](../04-decisions/technical-decisions.md). The [documentation index](../README.md) explains which source owns each type of information.

### Deliverable and acceptance

- Reject an invalid queued-job claim without a waiting reservation atomically: job/video state unchanged, no attempt created and execution slot idle.
- Use valid claim fixtures where every queued job has its own waiting token within the five-token limit; assert the selected job held a token before claim.
- Remove the cyclic foreign-key dependencies in migration rollback. In an isolated PostgreSQL schema, verify migration up, rollback and up again.
- Re-run the database service suite and record exact commands/results in a domain-named experiment report. Keep the previous findings visible until regression evidence resolves them.
- Update EN/VI design and progress only where the verified behavior changes. A passing test alone does not complete acceptance if either reproduced defect remains.

## After M1 acceptance

The next assignment is M2: implement upload API and the minimal React + TypeScript browser upload/resume flow against the [API contract](../02-design/api-contract.md) and [design defaults](../02-design/data-and-states.md). Acceptance requires real multipart resume, same-file identity validation, and durable completion/recovery evidence. Do not start worker/transcoding behavior before its planned gate.

## Project execution references

- [Implementation plan](implementation-plan.md): milestones, dependencies and acceptance gates.
- [Progress](progress.md): compact current status and evidence links.
- [Local runbook](runbook.md): current environment commands.
- [Project workflow](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session): task scoping, verification, review and closeout.

The API and worker are separate entrypoints in one repository and may share modules and an image. At present, API health endpoints and a worker scaffold are all that run; the browser is a static Vite placeholder. React with TypeScript and Vite is the agreed frontend baseline, but no React dependencies or UI behavior have been implemented. See the [system design](../02-design/system-design.md) and [technology decision](../04-decisions/technical-decisions.md).
