# Luna execution brief

**Status:** M0 and M1 are accepted with evidence in [progress](progress.md). M1 added the PostgreSQL schema, transaction scoped admission/claim services and an OpenAPI draft. Continue with M2 only after reading the current [plan](implementation-plan.md), [API contract](../02-design/api-contract.md), [data model](../02-design/data-and-states.md) and [M1 evidence](experiments/m1-database.md), alongside [AGENTS.md](../../AGENTS.md), requirements, stack decisions and diagrams.

## Completed first assignment: M0

M0 scaffold, local PostgreSQL/API readiness, and browser multipart, ETag/CORS, integrity, signed-URL rejection and restart-persistence checks are complete. See [M0 experiment](experiments/m0-environment.md). Do not repeat or broaden this work without new evidence.

## Current assignment: M2

Implement the upload API and minimal browser uploader according to the plan and API contract. Keep route work on top of the M1 transactions; ensure completion ownership and storage reconciliation follow the diagrams. Acceptance requires a real multipart resume test, same-file identity validation, and durable completion/recovery evidence. Do not begin worker/transcoding behavior from M3 early.

Start with repository/status inspection and legitimate Docker/WSL2 access checks. Existing files were staged by the user; preserve the index. Select supported stable version pins from official sources and record them. Add `.env.example` with local placeholder values, not real credentials. A repository-controlled development configuration must bind exposed ports to loopback, use scoped project volumes and never auto-delete volumes.

M0 outputs: Express live/readiness behavior, working DB connection, strict TS/build/lint commands appropriate to scaffold, npm lockfile, Compose/image pins, small reproducible storage spike, and actual runbook/evidence. `/health/live` only confirms the process; `/health/ready` checks bounded essential dependency access. Do not return a fake readiness success before dependencies work.

Use a tiny disposable spike page/script for browser CORS and at least three multipart parts. Keep spike data in an identifiable prefix; avoid allocating a 500 MB file for a multipart smoke test. Include expired/tampered signature rejection and storage restart with the same volume. Document failed checks. This turn's previous Docker permission failure is an unresolved observation, not a prohibition on checking access again.

## Initial implementation defaults

These fill routine technical gaps for implementation and are **initial values pending baseline measurements**, not new product guarantees. Update the relevant EN/VI specs and record deviations/evidence when implementing. Changes to supported input/scope must be explicit.

| Area | Initial rule |
|---|---|
| Sizes | Interpret 500 MB as 500,000,000 bytes; duration <=300 seconds. Part size 16 MiB =16,777,216 bytes; server derives part count, checks nonfinal/final sizes and actual assembled byte size. Never silently raise limit to 500 MiB |
| Browser upload | At most 2 part PUTs concurrently; request URLs in small batches. Use bounded retry/backoff for transport errors, then expose pause/resume |
| File identity | Browser computes incremental full-file SHA-256 off the UI thread; store algorithm/digest with session. On reload user may reselect the file; recompute/compare before resume. Server streams a full-file digest after assembly before transcoding; mismatch is terminal invalid input. Filename/size/mtime alone are insufficient. Do not load all 500 MB into one ArrayBuffer |
| Upload activity | Client API heartbeat about every 30 seconds while actively uploading; confirmed receipts may refresh activity. Reads do not. Expiry is 24h inactivity; reject revival after expiry. Part URLs start at 5 minutes and never exceed current session expiry; URL expiration during PUT must be handled by observed storage behavior/reconciliation |
| Completion | Durable CREATING/COMPLETING intents before storage side effects; owner tokens and operation lease. Acquire conditional completion ownership before the final storage part verification; optional earlier read-only preflight is not authoritative and must be reverified under ownership. Initial operation lease 120s, renew around 20s with bounded storage timeouts. Reconcile object/parts before repeating ambiguous complete/abort |
| Admission | Five durable waiting tokens include uploads still in progress plus queued jobs. Atomically transfer holder session→job→single execution slot; no COUNT-then-insert. Retry waiting retains execution slot. Limit admitted source bytes and check free storage/scratch disk; start with >=10 GiB free headroom and bounded output settings, record measured disk behavior |
| Worker timing | Job lease starts at 30s, renew every 5s; reconciliation/poll around 5s with error backoff. Use DB time. Retry waits 5s then 20s; max 3 execution attempts total, including first. Test time via injected clock rather than long sleeps |
| Process control | Exactly one Compose worker/transcoding runner in MVP. FFmpeg asynchronous spawn, no shell, bounded logs (e.g. 64 KiB stderr tail), initial wall timeout 20 minutes. Container/init/process-group lifecycle must kill/reap old children on termination. On lost lease stop old work; never launch replacement until process termination is verified. If impossible to verify, fail closed and surface intervention instead of claiming safety |
| Retry classes | Invalid/corrupt/unsupported media, declared/actual size mismatch and digest mismatch are terminal. Transient SDK/network failures and process interruption may retry within cap. Deterministic encoder configuration failures are terminal until fixed; storage/DB errors do not justify uncontrolled attempts or hidden loops |
| Input geometry | Normalize rotation/display orientation before validation/scaling. Max displayed long edge 1920 and short edge 1080, preserve aspect ratio. Handle portrait as the rotated equivalent; fixture tests cover it. Reject unsupported HDR/high-bit-depth or unexpected tracks clearly rather than silently producing wrong colors. Exact probe predicates and supported SDR pixel formats must be frozen with fixtures in M3 |
| Renditions | For source short edge >=720: profiles 360 and720. For [360,720): profile360 only. Below360: one source-sized, even-dimension-compatible profile with no upscale. Keep aspect ratio within rounding; portrait profiles use short-edge naming. Audio: zero tracks remains silent; one AAC track supported; reject other/extra content streams explicitly. Profile labels/dimensions must be documented, not guessed from height alone |
| Encoding | Start H.264/AAC, HLS MPEG-TS VOD, aligned keyframes/segments near4s; CPU preset/threads limited and recorded. Initial trial targets: ~800 kbps video for360 and ~2.5 Mbps for720, audio128 kbps if present, with bounded maxrate/buffer. Choose an explicit build with needed encoders; tune based on measured results, not these trial values alone |
| Publication | READY requires successful probe/decode validation, master+variant playlists, VOD termination, every referenced segment present/nonempty, coherent durations/codecs/profile geometry and expected audio. Persist permitted relative media resource list with the attempt; commit READY, published attempt and job success atomically |
| Media reads | Fixed route such as `/media/:videoId/:attemptId/*resource`, exact published-attempt lookup and resource allowlist. Preserve relative playlist URIs, appropriate MIME types, bounded stream/backpressure, cancellation and any required Range behavior. No arbitrary object key, source/staging reads, path traversal or URL rewrites after signing |
| UI polling | About2s visible, slower hidden, backoff on errors. Display stages/errors, not fabricated progress percentages. Polling is not upload heartbeat |
| Cleanup | Manual CLI initially. Expired uploads abort idempotently after conditional ownership; abandoned/failed attempt scratch/output eligible after an initial1h grace and only if inactive/unpublished. Source retained through retries; READY source eligible for manual cleanup after validation; terminal-failure source initial24h retention. Published output retained. Track cleanup progress and do not discard recovery metadata first |
| Idempotency | Same create key+payload resolves to same session; mismatched payload409. Keep mapping/tombstones for the project lifetime unless an explicit scoped reset is requested. Completed session replay must not create another job |

Some defaults depend on measured tool compatibility. M0 validates storage; M3 freezes the precise probe/validator and encoding profile, with documentation/tests. Do not describe these defaults as benchmark-derived or already user-validated edge-case requirements.

## Fixtures and evidence

Generate short deterministic synthetic fixtures using a pinned FFmpeg command, or use licensed source media with recorded provenance. Cover landscape1080p with AAC, silent1080p, portrait, 480p and below360, unsupported codec/extra track, corrupt input and over-limit metadata/duration. Keep fixture generation commands in source control, not large binaries. Exercise 500 MB boundary with streaming fixtures/metadata checks as appropriate, then at least one actual large-upload experiment before final acceptance.

Every milestone updates [progress](progress.md). Save experiment results using the [template](experiment-template.md). Do not use mocks to claim browser behavior, PostgreSQL lock semantics or storage persistence. Review exact test output before reporting success.

## Review checkpoints

M0 feasibility → M1 transactions → M2 storage/database recovery → M3 process ownership → M4 READY/media reads → M5 ABR evidence → M6 injected failures/cleanup → M7 clean-start runbook and learning explanation.

If dependencies block execution, record the condition, complete independent work and leave gates incomplete. Continue routine reversible implementation autonomously within the assigned milestone; ask only for missing user intent, costs, destructive operations or an actual scope change. Do not resolve a failing acceptance check by silently removing the requirement.
