# Upload recovery implementation evidence

## Scope and result

The worker now discovers up to five ownerless or lease-expired upload sessions in `CREATING` and `COMPLETING`, then calls the existing initialization and completion reconciliation operations sequentially. Candidate eligibility uses PostgreSQL time. Expired `CREATING` sessions are excluded, and initialization claim/renew/attach writes reject an expired session so retry cannot revive it. The worker polls every five seconds, uses 5/10/20/30-second failure backoff, and awaits active work before closing clients at shutdown.

Expiration is not implemented. The storage-revocation gate has not been run, so no claim is made that SeaweedFS abort revokes signed URLs or an accepted in-flight PUT safely. Process-restart recovery and real PostgreSQL/SeaweedFS behavior are also not accepted yet.

## Environment limits

On 2026-12-10, `docker compose ps` returned:

```text
permission denied while trying to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine
```

TCP connection attempts to `127.0.0.1:5433` (PostgreSQL), `127.0.0.1:8334` (SeaweedFS) and `127.0.0.1:3000` (API) timed out. No Docker services or user data were changed. Therefore the real in-flight PUT/abort check, PostgreSQL candidate/lease tests, browser suite and child-process restart harness could not be run.

## Checks run

| Command | Result |
|---|---|
| `npm run build --workspace @video-streaming/core` | PASS |
| `npm run build --workspace @video-streaming/db` | PASS |
| `npm run build --workspace @video-streaming/worker` | PASS |
| `npm run build` | PASS, full workspace build |
| `npm test --workspace @video-streaming/core` | PASS, 16/16 |
| `npm test --workspace @video-streaming/worker` | PASS, 2/2 |
| `npm run typecheck` | PASS, source and test projects |
| `npm run lint` | PASS |
| `npm run test:upload-recovery` | BLOCKED in its DB stage after core 16/16 passed; 10 PostgreSQL-backed checks failed at `connect ECONNREFUSED 127.0.0.1:5433`, one lease-policy unit check passed; the chained worker stage was not reached (worker suite passed separately) |
| SeaweedFS revocation and process restart | Not run; services unavailable |

The first worker unit run caught a timer-ordering `ReferenceError`; the wait helper was corrected, then the worker suite passed. These unit tests cover finite dispatch, per-session failure visibility, bounded backoff and waiting for active batch settlement. They do not prove SQL locks, storage revocation, lease takeover or process death recovery.

## Learner notes and next checks

`CREATING` and `COMPLETING` already have durable intent and token-guarded operations. The worker only finds eligible rows and hands them to those same operations; it does not invent a second initialization or completion algorithm. The database index supports scanning lease-eligible rows, and the worker storage endpoint in Compose uses the internal service DNS name.

Next, enable PostgreSQL/SeaweedFS and run `npm run test:upload-recovery`. Then run the storage in-flight PUT/abort experiment before implementing expiration. Add the process-restart harness and verify replacement ownership, job/reservation counts, zero processing attempts and an idle execution slot. Keep the browser suite's prior temporary-path fixture acceptance visibly pending until it passes.
