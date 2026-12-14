# Runner failure investigation handoff

Completed on 2026-12-14. Follow AGENTS.md and preserve the existing index. The durable behavior and evidence are now in [data and state design](../02-design/data-and-states.md#jobs-and-attempts) and [runner evidence](experiments/media-source-runner.md#failure-outcome-reporting-correction-2026-12-14). The exact historical cause remains unresolved.

## Confirmed finding

P2 at apps/worker/src/media-job-runner.ts, line 151. If failProcessingAttempt throws, its exception replaces the processing exception. The line that rethrows the original error is never reached. The caller loses the media code and original cause. A rejected database transaction correctly leaves job/attempt RUNNING, video PROCESSING and the execution slot held. Those retained states must not be forcibly changed or released when ownership or commit outcome is uncertain.

The old integration assertion accepted any rejection and then expected FAILED. This could accept a storage, renewal or failure-persistence exception and subsequently report only the state mismatch. It now checks the input error first, but does not report a structured DB snapshot or preserve both errors if persistence fails.

## Evidence from 2026-12-14

- Linux integration rerun against PostgreSQL and SeaweedFS passed 5/5, no skips. The previous guarded restart investigation also recorded two consecutive passing runs.
- A separate UUID-schema PostgreSQL experiment forced failure persistence to roll back. It reproduced loss of the original error and the same PROCESSING assertion symptom twice, once with MEDIA_TOOL_UNAVAILABLE and once with MEDIA_UNSUPPORTED.
- This is a verified diagnostic defect and a possible explanation for the historical state mismatch. It does not establish what caused the historical failure. Its original exception was not captured.

Actual diagnostic output:

```text
PROOF original=MEDIA_TOOL_UNAVAILABLE observed=P0001 cause=absent job=RUNNING video=PROCESSING slot=held
PROOF original=MEDIA_UNSUPPORTED observed=P0001 cause=absent job=RUNNING video=PROCESSING slot=held
```

## Reproduction

Use the isolated-schema setup and source stream from apps/worker/test/media-failure.test.ts. Run only the configuration case, or supply MediaInputError('MEDIA_UNSUPPORTED', 'bad input') through the inspection adapter. After claim and before runMediaJob, install these objects in that test schema:

```typescript
await db.raw("CREATE FUNCTION reject_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected persistence failure'; END $$");
await db.raw("CREATE TRIGGER reject_failure BEFORE UPDATE ON processing_attempts FOR EACH ROW EXECUTE FUNCTION reject_failure()");
```

Capture the rejected error rather than using the normal error-identity assertion. Current behavior is an exception with code P0001, a message containing injected persistence failure and no cause. It differs from the original media exception. Query jobs, videos, processing_attempts and execution_slots to observe the states in the output above.

The investigation ran this setup in a disposable .tmp test with:

```powershell
node --env-file-if-exists=.env --import tsx --test .tmp/media-failure-diagnostic.ts
```

The temporary test was removed after transferring the recipe here. Its isolated schema and workspace were removed by teardown. The test used a controlled inspection exception and in-memory source stream, not a storage outage or interrupted COMMIT.

## Requested fix and acceptance

1. Preserve both the processing failure and failure-recording failure in an inspectable result, error type or diagnostic. Include job and attempt IDs. A caller must distinguish a confirmed terminal transition from an uncertain or failed transition without parsing messages.
2. Preserve fail-closed behavior. Do not release the slot, bypass ownership, suppress the persistence error or blindly repeat processing. Reconcile ambiguous outcomes by attempt identity before further work.
3. Improve the integration failure diagnostic to capture original error name/code/cause and a job/attempt/slot snapshot on unexpected failure. Never turn an unexpected exception into an accepted terminal-input result. A diagnostic query failing must not hide the first error.
4. Add a regression that fails before the fix using the PostgreSQL trigger above. Assert both errors are available, rollback leaves the slot held, and the normal terminal-input and retry cases still preserve their media codes. Add diagnostic-failure coverage.
5. Run the focused PostgreSQL regression, worker typecheck/lint and the Linux integration suite including guarded kill/restart and concurrent upload recovery. Record actual results and remaining limits. Do not declare the historical cause confirmed without new direct evidence.

Keep the earlier cleanup fixes intact. The PostgreSQL failure-reporting fix preserves processing and persistence errors, reconciles by attempt identity, and fails closed. Focused failure, diagnostic-query, worker typecheck/lint and Linux integration acceptance results are recorded in the linked evidence. No historical-cause claim is made.
