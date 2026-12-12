# Media job runner evidence

## Initial child-process utility and Windows checks (2026-12-12)

The initial `packages/media/src/process.ts` starts a child without a shell, retains a bounded stderr tail, requests termination on timeout or cancellation, escalates to SIGKILL and waits for `close` before returning. Review found that stdout was discarded, the Node timer upper bound was not enforced, and the timeout/cancellation tests did not establish that a SIGTERM-ignoring process had exited.

The utility now collects stdout up to a required byte limit, reports an output-limit error after termination when that bound is exceeded, and rejects timeouts above Node's `2_147_483_647` ms timer maximum. Review found startup and escalation gaps in the Linux termination tests. Each SIGTERM-ignoring child installs its handler and sends `SIGUSR1` to the test process as a ready handshake. Cancellation begins only after readiness. For timeout, `node:test` mock timers remain paused through startup; after readiness the test advances the timeout by 100 ms, verifies the child remains alive through the SIGTERM period and 999 ms of the escalation delay, advances the final millisecond to trigger SIGKILL, then verifies the child is gone when the utility rejects. Both Linux tests share a real-time watchdog in a separate worker thread. The utility exposes the spawned child handle to the test, which uses that exact handle for forced cleanup; teardown bounds waiting for the utility promise by the watchdog deadline before stopping the watchdog. Errors are not mutated to attach stdout; a frozen-error regression checks that a throwing spawn observer rejects with the original error. The focused suite on Windows passed 6 tests and skipped the 2 Linux-only process-death checks. Command: `node --import tsx --test packages/media/test/process.test.ts` with the documented temporary username preload; focused TypeScript command passed: `node_modules/.bin/tsc.cmd --noEmit --strict --skipLibCheck --target ES2022 --module NodeNext --moduleResolution NodeNext packages/media/src/process.ts packages/media/test/process.test.ts`. An unassisted test invocation failed before test startup with `uv_os_get_passwd returned ENOMEM`. `wsl.exe --status` was blocked with `Wsl/EnumerateDistros/Service/E_ACCESSDENIED`, so that Windows run could not verify Linux behavior. FFmpeg and ffprobe were absent from this environment's PATH. The utility is still not connected to the workspace or worker and does not establish process-tree termination after worker death; automatic reclaim must remain disabled.

## Linux direct-child termination checks (2026-12-12)

Docker Desktop ran the suite twice in a Linux container using the Node 24.22.1 image selected by the project Dockerfile. Both runs exited successfully with 8 passed, 0 failed and 0 skipped. The timeout test confirmed that the child survived `SIGTERM` through the first 999 ms of the simulated grace period and that its PID was gone when the utility rejected after `SIGKILL`. The cancellation test also confirmed that its child PID was gone when the utility rejected.

The second run used the image digest below, disabled container networking and mounted only `packages/media` read-only. Run this command from the repository root in PowerShell. The loader maps the test's TypeScript source import to the source file so the container can use Node's built-in TypeScript support without installing workspace dependencies.

```powershell
$mediaTestRoot = (Resolve-Path -LiteralPath 'packages/media').Path
$mediaTestLoader = @'
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../src/process.js') return nextResolve('../src/process.ts', context);
    return nextResolve(specifier, context);
  },
});
'@
$mediaTestImport = 'data:text/javascript;base64,' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($mediaTestLoader))
$mediaTestImage = 'node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c'
docker run --rm --network none --mount "type=bind,source=$mediaTestRoot,target=/media,readonly" $mediaTestImage node --import $mediaTestImport --test /media/test/process.test.ts
```

These checks exercise direct-child termination while the parent remains alive. Worker-death and process-tree verification, FFmpeg/ffprobe validation and runner integration remain open.
