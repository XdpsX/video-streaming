# Media source runner

The test-invoked worker runner receives an existing processing claim, renews it before work and uses the completed upload's source key, declared size and SHA-256. It checks storage HEAD, enforces a byte ceiling while downloading, verifies the final digest and invokes local inspection. The encoder callback stays inside the heartbeat scope. The attempt workspace is removed before errors are recorded through the guarded failure operation.

The default worker remains an upload recovery loop. Successful inspection does not mark a job successful or publish a video. The encoder callback is the explicit integration boundary for the next deliverable.

## Verification

## Independent failure-outcome review (2026-12-14)

No new findings were identified in the failure-outcome correction. The PostgreSQL failure suite and heartbeat tests passed 10/10. Worker test typecheck and lint of the runner, failure tests and integration test passed.

```powershell
node --env-file-if-exists=.env --import tsx --test apps/worker/test/media-failure.test.ts apps/worker/test/processing-lease.test.ts
node node_modules/typescript/bin/tsc -p apps/worker/tsconfig.test.json
node node_modules/eslint/bin/eslint.js apps/worker/src/media-job-runner.ts apps/worker/test/media-failure.test.ts apps/worker/test/media-job-runner.test.ts
```

Two additional independent PostgreSQL checks passed for successful commits followed by a lost acknowledgement. A temporary copy of the existing configuration/timeout cases wrapped db.transaction: it awaited the original transaction and threw a sentinel error after the second transaction completed (initial renewal is first, failure recording is second). Assertions verified that recordingError preserved the sentinel, reconciliationError was absent, and snapshot/transition resolved to FAILED for tool unavailability or RETRY_WAIT for timeout. The existing state and slot assertions also passed. This injects an acknowledgement error after a real commit, rather than interrupting a network socket during COMMIT. The temporary script and its UUID schemas were cleaned up.

The review did not rerun SeaweedFS/Linux integration or the Docker image build. The implementation's 7/7 bind-mounted Linux result remains recorded separately, including the image export failure. The historical intermittent assertion remains unattributed. No production code or index changes were made during review.

## Unexpected input-state investigation (2026-12-14)

An additional Linux PostgreSQL/SeaweedFS integration rerun passed 5/5 without skips. Investigation could not recover the missing exception from the first historical state-mismatch run. PostgreSQL fault injection independently reproduced a reporting defect: failure-recording rollback replaces MEDIA_UNSUPPORTED or MEDIA_TOOL_UNAVAILABLE with P0001 without a cause. Job/attempt remain RUNNING, video remains PROCESSING and the slot remains held. Retaining ownership state after the rejected transaction is expected. Losing the original exception prevents diagnosis. The reproducible recipe, limits and bounded implementation assignment are in the [temporary handoff](../runner-failure-handoff.md). No production fix was made during this investigation.

## Guarded runner kill and takeover (2026-12-14)

The Linux integration test now starts the actual runMediaJob in a separate Node process under infra/worker-entrypoint.sh. The worker downloads its MP4 from SeaweedFS, verifies identity and completes real inspection. At the encoder handoff it runs a real-time, looping FFmpeg decode through runMediaProcess. Progress output establishes that FFmpeg is active before the parent test sends signals.

The test stops FFmpeg with SIGSTOP and kills Node with SIGKILL while keeping the container PID namespace alive under Docker init. The orphan remains present and retains descriptor 3. The test forces job/slot lease timestamps into the past instead of waiting 30 seconds. A competing guarded startup still exits 75 and no additional attempt exists. After SIGKILL to the orphan, the test polls until its PID no longer exists. Only then does it start the replacement under the same guard.

The replacement uses recoverStoppedAttempt and waits for the real five-second retry schedule before claimDueRetry. Assertions establish the same job/video, exactly attempt 2 with a new attempt ID/token, the old attempt ABANDONED, a single logical job, the slot owned by the new token and no published output. The old PID remains absent when the new FFmpeg reports progress. Calls using the old owner cannot renew or fail the job. SIGTERM to the replacement waits for its FFmpeg to exit and leaves RETRY_WAIT. The killed attempt's isolated directory remains until test teardown because SIGKILL cannot execute finally.

Two successive complete Linux runs passed 5/5 without skips, including the existing concurrent upload-recovery and error-policy cases. The integration test took about 21 and 29 seconds. Host worker test typecheck and lint of the changed test and new fixture passed.

```powershell
docker run --rm --init --tmpfs /run/media --network video-streaming_default --mount "type=bind,source=C:\Users\DungNC\Desktop\video-streaming\apps\worker\test,target=/workspace/apps/worker/test,readonly" --mount "type=bind,source=C:\Users\DungNC\Desktop\video-streaming\tests\media,target=/workspace/tests/media,readonly" -e DATABASE_URL=postgres://video_streaming:local-postgres-change-me@postgres:5432/video_streaming -e S3_INTERNAL_ENDPOINT=http://storage:8333 -e S3_BROWSER_ENDPOINT=http://storage:8333 video-streaming-runner-acceptance npm run test:media --workspace @video-streaming/worker
node node_modules/typescript/bin/tsc -p apps/worker/tsconfig.test.json
node node_modules/eslint/bin/eslint.js apps/worker/test/media-job-runner.test.ts tests/media/runner-worker.mjs
```

The first attempt at this expanded suite failed in an earlier invalid-input assertion: video PROCESSING rather than FAILED. It did not reach the restart scenario. That assertion accepted any thrown error and did not retain its cause, so the cause cannot be established from that run. It now verifies the expected integrity/unsupported error before checking the DB state. Two subsequent runs passed. No production behavior was changed to obtain these results.

This closes the local input-to-encoder restart gate. Lease expiry is accelerated in the test, while retry delay is real. Termination is explicitly verified by the test coordinator before the replacement receives the stopped attempt ID. This exercises the runtime/DB protocol, not automatic recovery in the default worker. Playable output and end-to-end FR-06 recovery still require HLS/publication. The test creates no persistent Docker volume. Its container uses --rm and its guard directory is tmpfs. Existing project services and the previously built acceptance image are retained.

## Linux integration and concurrent upload recovery (2026-12-14)

The pinned Dockerfile image was rebuilt from the current working tree. The worker media suite passed **5/5**, with no skips, in a disposable Linux container using the existing PostgreSQL and SeaweedFS services. The current integration test was mounted read-only into the image. It starts upload recovery while the media runner holds a valid source at the encoder handoff: a real abandoned `CREATING` session reaches `UPLOADING`, receives a SeaweedFS multipart upload, and the execution slot remains assigned to the running media job. The test aborts its multipart upload during teardown. The runner then remains active long enough to observe a heartbeat and is cancelled. The four error-classification and cleanup regressions also passed. Worker test typechecking and lint for the changed test passed on the host.

```powershell
docker build -t video-streaming-runner-acceptance .
docker run --rm --network video-streaming_default --mount "type=bind,source=C:\Users\DungNC\Desktop\video-streaming\apps\worker\test\media-job-runner.test.ts,target=/workspace/apps/worker/test/media-job-runner.test.ts,readonly" -e DATABASE_URL=postgres://video_streaming:local-postgres-change-me@postgres:5432/video_streaming -e S3_INTERNAL_ENDPOINT=http://storage:8333 -e S3_BROWSER_ENDPOINT=http://storage:8333 video-streaming-runner-acceptance npm run test:media --workspace @video-streaming/worker
node_modules/.bin/tsc.cmd -p apps/worker/tsconfig.test.json
node node_modules/eslint/bin/eslint.js apps/worker/test/media-job-runner.test.ts
```

The simultaneous case holds the runner at its encoder callback, rather than during a running media child. It verifies recovery progress and slot ownership within the same Node process; it does not establish process restart safety. Integrated kill/restart with a live media child and the runtime guard remains unrun and section 4 remains open. The image tag remains available locally; the test container exited and was removed by `--rm`.

## Error classification and cleanup correction (2026-12-14)

The PostgreSQL regression suite initially failed 3/4 checks. Tool unavailability and timeout were stored as PROCESSING_INTERRUPTED, and cleanup replaced the unsupported-input error. After the fix, 4/4 checks passed. Job and attempt retain MEDIA_TOOL_UNAVAILABLE with terminal FAILED and a released slot, while MEDIA_TIMEOUT retains its code in RETRY_WAIT with the slot held. Simultaneous unsupported input and cleanup failure preserves the original error object and MEDIA_UNSUPPORTED. Cleanup alone still fails the operation. A controlled diagnostic callback verifies the workspace path and cleanup error and deliberately throws to ensure reporting cannot mask processing failure.

The test uses real PostgreSQL UUID schemas, controlled inspection errors and an in-memory source stream. It verifies classification and cleanup handling rather than binary launching or storage compatibility. Worker regression tests also passed 7/7.

```powershell
node --env-file-if-exists=.env --import tsx --test apps/worker/test/media-failure.test.ts
npm.cmd test --workspace @video-streaming/worker
```

The failure suite is included in the worker test:media entrypoint. Default cleanup diagnostics emit media_workspace_cleanup_failed with the workspace path and error message to stderr. Failed cleanup may leave that directory behind for later cleanup.

Root build and typecheck passed. Full lint initially found no-unsafe-finally at the cleanup rethrow. Cleanup failure now propagates after finally only when processing succeeded. The four regressions passed again, followed by worker build, worker test typecheck and lint of both changed TypeScript files. The earlier source-storage and Linux suites were not rerun for this error-policy correction.

### Earlier source integration results

The final Linux media and worker regression run passed 28/28 with no skips. The integration container used --rm. The runner-check image tag was removed after testing. No project services or volumes were deleted.

The pinned Linux image video-streaming-runner-check built successfully. The integration suite passed 1/1 with no skips against the existing local PostgreSQL and SeaweedFS services. FFmpeg generated the valid fixture and the real inspection decoded it. The run took about 17 seconds. Docker was invoked with --rm and the test source mounted read-only. Environment URLs were mapped from loopback to host.docker.internal inside the container.

Host build, typecheck and lint passed on 2026-12-13. The integration suite requires FFmpeg, ffprobe, PostgreSQL and SeaweedFS. It creates an isolated schema and source keys under runner-tests with UUIDs, then cleans them. Run from the repository root after a build.

```powershell
npm.cmd run test:media --workspace @video-streaming/worker
```

The valid source is held at the encoder handoff beyond one heartbeat, then cancelled. Assertions cover PROCESSING without publication, renewed lease, RETRY_WAIT and removed workspace. Wrong SHA-256 and invalid MP4 are terminal and retain their source objects. A controlled replacement body tests growth beyond the declared size while using real storage HEAD. This controlled case does not establish storage corruption behavior.

At this stage, kill/restart of this runner with the shared runtime guard and concurrent upload recovery were still open. The later guarded-runner and failure-outcome runs below close those checks within their recorded scope.

## Failure outcome reporting correction (2026-12-14)

`runMediaJob` now throws `ProcessingFailureOutcomeError` for processing failures. It carries the original processing error and code, job/attempt IDs, and a machine-readable transition: `FAILED`, `RETRY_WAIT`, `NOT_APPLIED` or `UNCERTAIN`. If guarded persistence throws, the runner reads the same attempt by ID. It marks the transition confirmed only when persisted job/attempt state and failure code agree; otherwise it keeps the outcome uncertain and retains the database exception, reconciliation snapshot and any diagnostic error. It never releases a slot itself, bypasses ownership or reruns processing.

The new PostgreSQL regression was run before the fix with the trigger rejecting `processing_attempts` updates. It failed as expected: caller saw the injected P0001 instead of the original `MediaInputError`. After the fix, the worker failure suite passed 6/6 on host PostgreSQL. The trigger cases confirm both errors and IDs remain inspectable, while rollback leaves job/attempt `RUNNING`, video `PROCESSING` and the execution slot held. A separate injected reconciliation-query failure remains attached without masking either original error. Normal tool-unavailable, unsupported-input and timeout cases retain their media codes and expected `FAILED`/`RETRY_WAIT` outcomes. Unexpected integration assertions include original error name/code/cause plus job, video, attempt and slot snapshots; a snapshot query failure is represented alongside the first error.

Worker test typecheck and lint passed. The pinned Linux image ran the complete PostgreSQL/SeaweedFS media suite, including guarded kill/restart and concurrent upload recovery, **7/7 without skips**. It used a disposable `--rm --init` container, tmpfs guard, and read-only bind mounts for current worker source, tests and fixture helper; no project service was stopped or its volume deleted. The run took about 23 seconds. `docker build -t video-streaming-runner-acceptance .` completed compilation but reported a BuildKit parent-snapshot error during export; the subsequent Linux run used the available acceptance image with the current source and tests bind-mounted read-only.

The exact historical cause of the earlier intermittent PROCESSING-versus-FAILED assertion remains unknown. The new regression proves a separate failure-reporting defect and does not retroactively attribute that event.

```powershell
node --env-file-if-exists=.env --import tsx --test apps/worker/test/media-failure.test.ts
node_modules/.bin/tsc.cmd -p apps/worker/tsconfig.test.json
node node_modules/eslint/bin/eslint.js apps/worker/src/media-job-runner.ts apps/worker/test/media-failure.test.ts apps/worker/test/media-job-runner.test.ts
docker run --rm --init --tmpfs /run/media --network video-streaming_default --mount "type=bind,source=C:\Users\DungNC\Desktop\video-streaming\apps\worker\src,target=/workspace/apps/worker/src,readonly" --mount "type=bind,source=C:\Users\DungNC\Desktop\video-streaming\apps\worker\test,target=/workspace/apps/worker/test,readonly" --mount "type=bind,source=C:\Users\DungNC\Desktop\video-streaming\tests\media,target=/workspace/tests/media,readonly" -e DATABASE_URL=postgres://video_streaming:local-postgres-change-me@postgres:5432/video_streaming -e S3_INTERNAL_ENDPOINT=http://storage:8333 -e S3_BROWSER_ENDPOINT=http://storage:8333 video-streaming-runner-acceptance npm run test:media --workspace @video-streaming/worker
```

