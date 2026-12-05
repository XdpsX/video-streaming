# Current implementation handoff

Temporary coordination only. Follow [AGENTS.md](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session); durable behavior belongs to design, code, runbook and evidence.

## Current assignment: complete an uploaded source safely

Read the [documentation index](../README.md), [progress](progress.md), [remaining upload plan](upload-implementation-plan.md) / [Vietnamese version](upload-implementation-plan.vi.md), [API contract](../02-design/api-contract.md), [data/states](../02-design/data-and-states.md), [code conventions](../02-design/code-organization.md) and current accepted [stack decisions](../04-decisions/technology-selection.md).

Initial upload, resume and the scoped browser/backend corrections are accepted. Do not reopen obsolete review gates: see [resume confirmation](experiments/upload-resume-review.md) and [backend confirmation](experiments/code-quality.md#independent-confirmation-of-backend-boundary-corrections). A passing upload review does not establish whole-project completion.

## Deliverable and stop

Execute **Completion** in the remaining upload plan, inline in the implementation session using `superpowers:executing-plans` when available. Do not spawn additional agents, stage or commit. Preserve existing changes and index; temporary plans are not automatic commit targets.

- Persist completion intent before storage effects; verify assembled size and streamed SHA-256 before QUEUED.
- Repeated/concurrent completion must produce one logical job and atomically transfer its waiting reservation. Leave the execution slot idle and attempt count zero.
- Keep routes/presenters in API, orchestration and narrow ports in core, atomic SQL in DB and SDK translation in storage. No reverse core imports, HTTP DTOs in core or new workspace cycles.
- Run the real PostgreSQL/SeaweedFS and browser checks assigned to Completion; record actual failures, blocked checks and limits in `experiments/upload-completion.md`, then update progress/runbook and affected paired design documents.
- **Stop for review after Completion.** Automatic recovery and expiration are the next separate deliverable. Do not claim API/process-death recovery is accepted at this first stop. Do not start transcoding, playback or general cleanup.

## Following assignment, after completion review

Implement **Recovery** from the same plan in the existing worker process. Acceptance includes restart without a live API/browser, stale-owner rejection, safe expiration and capacity release, with evidence in `experiments/upload-recovery.md`. Then stop for review before the media job runner.

## Lifecycle

The remaining upload plan replaces the obsolete initial-upload/resume checklists in this handoff. Historical findings and test results remain in linked experiment reports. Retire temporary coordination only after useful instructions/evidence have durable homes and incoming links are repaired.
