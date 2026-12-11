# Current implementation handoff

Temporary coordination only. Follow [AGENTS.md](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session); durable behavior belongs to design, code, runbook and evidence.

## Current assignment: finish upload recovery and expiration

Read the [documentation index](../README.md), [progress](progress.md), [remaining upload plan](upload-implementation-plan.md) / [Vietnamese version](upload-implementation-plan.vi.md), [API contract](../02-design/api-contract.md), [data/states](../02-design/data-and-states.md), [code conventions](../02-design/code-organization.md) and current accepted [stack decisions](../04-decisions/technology-selection.md).

Bounded worker recovery for `CREATING`/`COMPLETING` is implemented and core/worker unit tests pass. The DB candidate tests could not connect to `127.0.0.1:5433`; Docker API access was denied and SeaweedFS at `127.0.0.1:8334` is unavailable. Safe expiration and process-restart acceptance are not implemented. See [recovery evidence](experiments/upload-recovery.md) and [latest completion/setup evidence](experiments/upload-completion.md#e2e-setup-cleanup-failure-path-hardening).

## Deliverable and stop

Continue the [detailed recovery and expiration plan](upload-recovery-plan.md) in order. The storage revocation experiment is the gate before expiration finalization. Before acceptance, run the PostgreSQL/storage suites, add and run process-restart checks, then rerun `npm run test:upload-browser` with PostgreSQL/SeaweedFS available and verify cleanup. A blocked/unrun check remains incomplete. Do not stage or commit. Preserve existing changes and index; temporary plans are not automatic commit targets.

- Reuse the existing worker process and completion reconciliation. Persist/claim ownership before storage effects; reject stale owners and keep storage calls outside long database transactions.
- Recover interrupted creation/completion without a live API/browser, preserving one logical zero-attempt queued job and atomic reservation transfer. Leave the execution slot idle. Current code has only unit-test evidence; process restart is still required.
- Expire abandoned uploads through guarded ownership and storage reconciliation before releasing only their capacity. Do not renew expiration merely by reading or recovering a session.
- Keep routes/presenters in API, orchestration and narrow ports in core, atomic SQL in DB and SDK translation in storage. Preserve the direct call flow and short invariant comments documented in AGENTS.md.
- Demonstrate real PostgreSQL/SeaweedFS revocation, restart/takeover, stale-owner rejection, expiration and capacity-release behavior. Record actual commands, failures and limits in `experiments/upload-recovery.md`, then update progress/runbook and affected paired design documents/diagrams.
- **Stop for review after Recovery.** Do not start the media job runner, transcoding, playback or general cleanup.

## Following assignment, after recovery review

Plan the media job runner against the accepted validation/transcoding design. Recovery acceptance alone does not establish media validity, playable output or publication safety.

## Lifecycle

The remaining upload plan replaces the obsolete initial-upload/resume checklists in this handoff. Historical findings and test results remain in linked experiment reports. Retire temporary coordination only after useful instructions/evidence have durable homes and incoming links are repaired.
