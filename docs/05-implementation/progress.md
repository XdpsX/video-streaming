# Implementation progress and evidence

**Current state:** M0 and M1 accepted on 2026-12-02. M0 passed scaffold, PostgreSQL/API readiness and Chrome SeaweedFS multipart/integrity/signature/expiry/restart checks. M1 passed its fresh PostgreSQL migration and direct idempotency, capacity and slot-claim checks. M2 is ready.

| Milestone | Status | Evidence |
|---|---|---|
| Documentation organization, plan and diagrams | Prepared | [Index](../README.md), [plan](implementation-plan.md), [handoff](luna-handoff.md), [diagrams](../02-design/diagrams.md) |
| Luna read-only design/plan audit | Completed | Findings incorporated: admission, identity, completion recovery, publication and worker fencing; follow-up corrected completion ownership order, M1 service-test scope and SIGKILL supervision diagram. Luna changed no files |
| Documentation preparation checks | Passed | Before implementation: 29 Markdown files; 181 local links resolved; fences/whitespace clean. |
| M0 documentation checks | Passed | 29 Markdown files; 183 local links resolve; `git diff --check` passes after implementation edits. |
| Mermaid syntax checks | Passed | All 7 blocks parsed with Mermaid 11.12.2 and jsdom 26.1.0 through `mermaid.parse`; parser tooling installed only in a temporary directory. Syntax validation is not visual-layout review or application evidence |
| M0 | Complete | [Runbook](runbook.md), [experiment record](experiments/m0-environment.md). Build/typecheck/lint and Compose configuration pass; PostgreSQL `18.6` is healthy; API liveness/readiness return 200. Chrome demonstrated multipart CORS/ETag, exact byte/SHA-256 integrity, `SignatureDoesNotMatch`, expiration `AccessDenied: Request has expired`, persistence after SeaweedFS restart, and scoped cleanup. |
| M0 review | Accepted, 2026-12-02 | Build/typecheck/lint and current API/Compose status independently rechecked; signature helper inspected. Browser gate evidence is the existing recorded Chrome run, not a fresh browser rerun. Corrected stale pending text and malformed command formatting in the experiment/runbook. No blocking M0 finding; later milestone behavior is outside this acceptance. |
| M1 | Complete | [Database experiment](experiments/m1-database.md). Knex migration batch 1 applied to PostgreSQL 18.6; 3 direct service tests passed. Same-key replay returns the existing IDs; changed payload conflicts; 12 concurrent admissions reserve exactly five tokens; eight competing claims produce one attempt/slot and release the waiting token. Build/typecheck/lint pass. OpenAPI draft: [apps/api/openapi.yaml](../../apps/api/openapi.yaml). |
| M2 | Not started | No upload/resume evidence |
| M3 | Not started | No durable runner/validation evidence |
| M4 | Not started | No media/publication evidence |
| M5 | Not started | No browser ABR evidence |
| M6 | Not started | No failure/cleanup evidence |
| M7 | Not started | No clean-start acceptance report |

For each milestone append date, exact revision/worktree state, commands, pass/fail/blocked output summary, fixture/version details, relevant report links, changed decisions and a short learner explanation. Mark simulated results explicitly. Keep secrets/signed URLs out of logs/reports.
