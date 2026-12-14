# Media job runner evidence

## Initial child-process utility and Windows checks (2026-12-12)

## Local-file inspection and Linux fixture checks

`inspectLocalMedia` now accepts a regular file under an explicit workspace, checks MP4 `ftyp`, bounded source size, supported container/track topology, H.264 8-bit 4:2:0 video, optional AAC, duration, rotation-adjusted display geometry and HDR indicators. It runs ffprobe and then full decode with explicit stream maps. Both tools receive `-protocol_whitelist file`; MOV demuxer external references are disabled. Stable inspection/input error codes are exported from `@video-streaming/media`.

`npm run test:media` in `video-streaming-media-check` (Node `24.22.1-bookworm-slim` base digest `sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c`, FFmpeg/ffprobe Debian package `7:5.1.9-0+deb12u1`) passed 10/10, no skips. This includes generated H.264/AAC and silent fixtures, unsupported container, outside-workspace rejection, size/duration limits, malformed MP4, local-only probe and decode against a local HTTP playlist (listener observed zero requests), and Linux child timeout/cancellation cleanup.

Follow-up per-stream check: before the combined full decode, FFmpeg now maps video alone to `framecrc` and requires a frame record, then maps audio alone to bounded 20 ms signed 16-bit PCM and requires nonempty samples. The combined decode still checks the complete selected streams with `-xerror -abort_on empty_output_stream`. The pinned Linux suite passed 10/10 again after this change. Dedicated empty-video/audio and corruption fixtures are still outstanding, so empty-stream rejection has not yet been demonstrated by fixture.

Expanded fixture rerun passed 10/10 on the pinned Linux image. It now generates SAR 2:1 and rotation metadata clips, H.264 High 10, BT.2020/PQ HDR metadata and an explicitly mapped two-audio-track MP4. SAR is normalized into display width; high10, HDR and multiple audio tracks are rejected. The test also accepts the exact observed source byte size and rejects a smaller cap. One initial run showed the two-audio generator had only encoded the default first audio stream; explicit `-map 1:a -map 2:a` fixed the fixture, and the rerun passed. Root `npm.cmd run build`, `npm.cmd run typecheck` and `npm.cmd run lint` completed successfully.

Review correction rerun: local-file path and workspace are now canonicalized with `realpath` before containment, video stream duration is checked independently from movie duration, the MP4 major brand rejects QuickTime `qt  `, attached-picture streams count toward the unsupported topology, display rotation swaps dimensions after SAR is applied, and signaled tool exits map to `MEDIA_TOOL_SIGNAL` at probe, frame, sample and full-decode stages. Regression fixtures now include an actual stream-copied rotation matrix, outside-workspace symlink, SAR geometry and exact/over-byte-boundary checks. Pinned Linux suite passed 10/10. The malformed short `ftyp` test expectation was corrected to the earlier major-brand rejection (`MEDIA_UNSUPPORTED`).

Still open: explicit 301-second stream vs shortened movie-header regression, QuickTime-brand and attached-picture fixtures, and empty/corrupt video/audio fixtures. These are not claimed as accepted by the above suite.

Four additional review corrections were applied: duration policy now checks every selected video/audio stream independently; parsed JSON must be a non-null object before field access; ENOENT/EACCES from the final decode launch retains `MEDIA_TOOL_UNAVAILABLE`; and the standalone generator now creates rotation by stream-copy remux so the MP4 track header carries display-matrix metadata. After these changes, the pinned Linux media suite passed 10/10 and the root build/typecheck/lint command ran through all three stages. Dedicated regressions for 301-second AAC, JSON `null`, disappearing decoder, and ffprobe-confirmed generator rotation remain to be added; prior reviewer reproductions motivate the fixes, but are not counted as suite coverage.

The test first exposed an incorrect outside-workspace expectation (the chosen workspace was actually the parent containing the fixture). It was corrected to an unrelated temporary directory, and the Linux suite then passed. The test used the already-built pinned image with the current `packages/media` mounted read-only. The media suite runs fixture generation at test time; `scripts/generate-media-fixtures.mjs` provides a standalone recipe for valid, silent, rotated and wrong-container files.

Limit: frame/sample production is currently inferred from FFmpeg's selected-stream mapping plus `-xerror -abort_on empty_output_stream`; the generated fixtures exercise nonempty streams, but a dedicated valid-video-plus-empty-audio fixture and explicit frame/sample counters are still needed to prove each selected stream's output independently. The current metadata tests also do not yet cover the complete HDR/rotation/SAR/boundary matrix from the plan. Do not claim full B–D acceptance until these gaps and host build/typecheck/lint results are recorded.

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

## Media workspace integration and tool selection (2026-12-12)

The initial integration results below are historical. Follow the later review-correction section for the current ESLint project assignment and Debian Snapshot sources.

The media package now has a manifest, public exports, strict TypeScript build/test configurations, a root build reference and the root `test:media` command. Root test typechecking and ESLint include the existing process suite. The npm lockfile adds only the media workspace and its link. The initial command `npm.cmd run test --workspace @video-streaming/media` failed with `No workspaces found` before this integration. After an offline npm install, a built-package import of `runMediaProcess` through `@video-streaming/media` successfully ran a Node child and captured `42` with exit code 0.

The shared Dockerfile now uses the existing Node 24.22.1 base with digest `sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c` and installs `ffmpeg=7:5.1.9-0+deb12u1`. Both binaries come from that package and share its matching codec libraries. This follows the existing Debian Bookworm runtime. The Debian package index and `apt-cache policy ffmpeg` in the base container agreed on the exact candidate before installation. Other OS dependencies resolve at build time, so the Dockerfile does not capture an archived dependency snapshot. [Debian package](https://packages.debian.org/bookworm/ffmpeg), [FFmpeg distributions](https://ffmpeg.org/download.html).

Commands used to update workspace links and verify the host build were run from the repository root.

```powershell
npm.cmd install --package-lock-only --ignore-scripts --offline --cache .tmp/npm-cache
npm.cmd install --ignore-scripts --offline --cache .tmp/npm-cache
npm.cmd run build
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run test:media
```

Build and typecheck passed. Initial lint exposed a redundant PID initialization in the newly included media test and the default-project cap of 26 test files. The test now declares the PID at its first use, and ESLint admits the additional file with a cap of 27. Lint passed after these corrections. A temporary runtime-check script also initially lacked its `console` global declaration; its lint failure was corrected before the passing run.

The sandboxed Windows test command failed before test startup with `uv_os_get_passwd returned ENOMEM` in tsx. The original command then ran through the permitted elevated execution path with 6 passed, 0 failed and 2 Linux-only skips, without the earlier username preload. The production process implementation was unchanged by workspace integration.

The local-only protocol, per-stream nonempty decode and stable inspection error criteria from review are recorded in the [current plan](../media-job-runner-plan.md). Their implementation and fixture acceptance belong to the next input-inspection work. Upload browser acceptance and worker-death/process-tree checks remain open.

### Linux workspace and real-tool results

`docker build -t video-streaming-media-check .` passed, including a clean `npm ci` and root workspace build. The tested local image ID reported by `docker image inspect` was `sha256:9d4e4b616e33b4c73e813a1027ceb76b98dede482ce246b9553b93234bb4cedb`. The current host test directory was mounted read-only over the image's test directory to include the PID declaration correction made while the initial image build ran.

```powershell
$mediaTestDirectory = (Resolve-Path -LiteralPath 'packages/media/test').Path
docker run --rm --network none --mount "type=bind,source=$mediaTestDirectory,target=/workspace/packages/media/test,readonly" video-streaming-media-check npm run test:media
```

The Linux workspace command exited 0 with 8 passed, 0 failed and 0 skipped. Both SIGTERM-ignoring child tests ran. The workspace entrypoint used the image's normal tsx installation.

The real-tool smoke check printed the following output and exited 0.

```text
ffmpeg version 5.1.9-0+deb12u1 Copyright (c) 2000-2026 the FFmpeg developers
ffprobe version 5.1.9-0+deb12u1 Copyright (c) 2007-2026 the FFmpeg developers
H.264/AAC generation, restricted-input probe and decode passed
```

The check imported the built public package, verified MOV demuxer options in both tools, generated a one-second H.264/AAC clip using libx264 and the AAC encoder, observed both codec names through ffprobe, then decoded both selected streams using `-xerror -abort_on empty_output_stream`, `-protocol_whitelist file`, `-enable_drefs 0` and `-use_absolute_path 0`. It removed its own temporary fixture in `finally`. Networking was disabled for this smoke check. That smoke check proves tool availability and command compatibility for valid media. The listener-zero-request, malformed-media and empty-stream fixtures remain pending in the inspection deliverable.

The initial smoke script hit the process stdout cap while capturing FFmpeg's full help, which exceeds 1 MiB. Its help-only cap was raised to 4 MiB; probe output kept its 1 MiB bound. A subsequent help-text assertion expected the value `empty_output_stream` to be listed, but this tool prints only the `-abort_on` option name there. The corrected check verifies option names in help and verifies the value by executing the actual decode command. Both initial failures remain recorded here and precede the successful result above.

To reproduce, save the JavaScript below as `.tmp/media-runtime-check.mjs` and run it from a root PowerShell session with Docker access.

```powershell
$mediaRuntimeScript = (Resolve-Path -LiteralPath '.tmp/media-runtime-check.mjs').Path
docker run --rm --network none --mount "type=bind,source=$mediaRuntimeScript,target=/workspace/.tmp/media-runtime-check.mjs,readonly" video-streaming-media-check node /workspace/.tmp/media-runtime-check.mjs
```

```javascript
/* global console */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMediaProcess } from '@video-streaming/media';

const limits = { timeoutMs: 30000, stdoutLimit: 1024 * 1024, stderrLimit: 65536 };
async function run(tool, args, stdoutLimit = limits.stdoutLimit) {
  const result = await runMediaProcess(tool, args, { ...limits, stdoutLimit });
  assert.equal(result.code, 0, `${tool} failed\n${result.stderr}`);
  return result.stdout;
}
for (const tool of ['ffmpeg', 'ffprobe']) {
  const version = await run(tool, ['-version']);
  console.log(version.split('\n')[0]);
  assert.match(version, /5\.1\.9-0\+deb12u1/);
  const help = await run(tool, ['-hide_banner', '-h', 'demuxer=mov']);
  assert.match(help, /enable_drefs/);
  assert.match(help, /use_absolute_path/);
}
const fullHelp = await run('ffmpeg', ['-hide_banner', '-h', 'full'], 4 * 1024 * 1024);
assert.ok(fullHelp.includes('-xerror'), 'xerror must be supported');
assert.ok(fullHelp.includes('-abort_on'), 'abort_on must be supported');
const directory = await mkdtemp(join(tmpdir(), 'media-runtime-'));
try {
  const file = join(directory, 'clip with spaces.mp4');
  await run('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=10', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', file]);
  const inputOptions = ['-protocol_whitelist', 'file', '-enable_drefs', '0', '-use_absolute_path', '0'];
  const metadata = JSON.parse(await run('ffprobe', ['-v', 'error', ...inputOptions, '-show_streams', '-show_format', '-of', 'json', file]));
  assert.deepEqual(metadata.streams.map((stream) => stream.codec_name), ['h264', 'aac']);
  await run('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-xerror', '-abort_on', 'empty_output_stream', ...inputOptions, '-i', file, '-map', '0:0', '-map', '0:1', '-threads', '1', '-f', 'null', '-']);
  console.log('H.264/AAC generation, restricted-input probe and decode passed');
} finally {
  await rm(directory, { recursive: true, force: true });
}

```

## Media lint growth and archived package sources (2026-12-12)

Review reproduced a media test growth failure. Before editing ESLint, a temporary `packages/media/test/lint-capacity-probe.test.ts` containing only `export {};` made `npm.cmd run lint` exit 1 with `Too many files (>27) have matched the default project` at `tests/recovery/upload-restart.test.ts`. The media test glob had consumed the last available default-project slot.

The media test override in `eslint.config.js` now sets `projectService: false` and `project: './packages/media/tsconfig.test.json'`. Media tests are removed from `allowDefaultProject`; the existing cap is restored to 26 for the remaining files. The root `tsconfigRootDir` still anchors resolution. With the temporary additional media file present, the same full lint command exited 0. An `ESLint.calculateConfigForFile` check on the actual process test returned the expected explicit project and disabled project service. The temporary probe file was then removed. This verifies the growing media suite uses its own TypeScript project. The other workspaces keep their existing configuration. [Parser project options](https://typescript-eslint.io/packages/parser/#project), [project service options](https://typescript-eslint.io/packages/parser/#projectservice).

The original Dockerfile resolved FFmpeg and OS dependencies using live Debian indexes. The current Dockerfile replaces the base image's only apt source file with `infra/debian.sources`, fixing Debian main/updates and Debian Security to snapshot time `20261211T000000Z`. The exact FFmpeg pin remains `7:5.1.9-0+deb12u1`. Debian Snapshot's binary API returned the amd64 package identity `9f02391b0cedc36426a73c46f4c3c6445af6e095`, first observed in Debian Security at `20260515T212054Z` and Debian at `20260517T024156Z`. The selected archive Release endpoints returned 200 before the build was started. Host HTTP access failed with `Unable to connect to the remote server`; the same archive checks succeeded through a short-lived Node container. [Snapshot binary metadata](https://snapshot.debian.org/mr/binary/ffmpeg/7%3A5.1.9-0%2Bdeb12u1/binfiles), [file provenance](https://snapshot.debian.org/mr/file/9f02391b0cedc36426a73c46f4c3c6445af6e095/info).

The base image has no `/etc/ssl/certs/ca-certificates.crt`, so the source entries use HTTP. Apt verifies signed Release metadata and package hashes using the base's Debian archive keyring. `Check-Valid-Until: no` is set on the frozen source entries because archived Release files expire. The configuration keeps signature verification enabled and adds no trusted/unauthenticated override. The base digest fixes already-installed packages; snapshot indexes fix package resolution for the media-tool installation. Rebuilding still requires access to Debian Snapshot and the npm registry. [Debian Snapshot usage](https://snapshot.debian.org/#usage).

The clean-build acceptance command is run from the repository root. It targets a local validation image and leaves existing service containers and data volumes in place.

```powershell
docker build --no-cache --progress plain -t video-streaming-media-snapshot-check .
```

### Clean-build and new-image verification results

The `--no-cache` command completed with exit 0. Apt retrieved all three configured indexes from the timestamped snapshot sources, installed FFmpeg and its codec libraries, and the image completed a fresh `npm ci` followed by the root workspace build. The base layer reused its pinned content-addressed image; the package-installation and application-build layers executed in this run.

The resulting image ID is `sha256:df994db616e953eae216150ce986fd67b6ff7442df47616de1b1e2e1b9bc6dcd`. Runtime checks with networking disabled verified that `/etc/apt/sources.list.d` contains only `debian.sources` and that its bytes match the host file's SHA-256 `130999f5a8c334e2126f91796437e637ceb7584f3aec7ad2d035ce66c752e607`. A public-package import ran both tools successfully, and both printed version `5.1.9-0+deb12u1`.

```powershell
docker image inspect video-streaming-media-snapshot-check --format '{{.Id}}'
docker run --rm --network none video-streaming-media-snapshot-check dpkg-query -W ffmpeg libavcodec59 libavformat59 libavutil57
Get-FileHash -Algorithm SHA256 -LiteralPath 'infra/debian.sources'
docker run --rm --network none video-streaming-media-snapshot-check node --input-type=module -e "import assert from 'node:assert/strict'; import { readFileSync, readdirSync } from 'node:fs'; import { createHash } from 'node:crypto'; import { runMediaProcess } from '@video-streaming/media'; assert.deepEqual(readdirSync('/etc/apt/sources.list.d'), ['debian.sources']); const sources = readFileSync('/etc/apt/sources.list.d/debian.sources'); const hash = createHash('sha256').update(sources).digest('hex'); assert.equal(hash, '130999f5a8c334e2126f91796437e637ceb7584f3aec7ad2d035ce66c752e607'); console.log('snapshot sources SHA256 ' + hash); for (const tool of ['ffmpeg', 'ffprobe']) { const result = await runMediaProcess(tool, ['-version'], { timeoutMs: 5000, stdoutLimit: 65536, stderrLimit: 65536 }); assert.equal(result.code, 0); assert.ok(result.stdout.includes('5.1.9-0+deb12u1')); console.log(result.stdout.split('\n')[0]); }"
```

Installed package versions reported by `dpkg-query` were as follows.

```text
ffmpeg                 7:5.1.9-0+deb12u1
libavcodec59:amd64      7:5.1.9-0+deb12u1
libavformat59:amd64     7:5.1.9-0+deb12u1
libavutil57:amd64       7:5.1.9-0+deb12u1
```

The process suite ran on the new image with the current host test directory mounted read-only. This selects the current suite after the temporary lint-growth file was removed while the image build was running.

```powershell
$mediaTestDirectory = (Resolve-Path -LiteralPath 'packages/media/test').Path
docker run --rm --network none --mount "type=bind,source=$mediaTestDirectory,target=/workspace/packages/media/test,readonly" video-streaming-media-snapshot-check npm run test:media
```

The command exited 0 with 8 passed, 0 failed and 0 skipped, including both SIGTERM-ignoring Linux child termination checks. `git diff --check` passed. The two review findings have correction evidence within this scope. Metadata fixtures, local-file inspection and worker-death/process-tree acceptance remain open; continue with input-validation step B. Refreshing the frozen OS dependencies requires an intentional snapshot/tool update and a new verification run.

## Independent local-file inspection review (2026-12-12)

This review checked the current working tree, including the expanded inspection test changes that were still unstaged. The production source and Git index were preserved. Fixtures were generated in a unique container temporary directory and removed in `finally`; the source package was mounted read-only.

`npm.cmd run typecheck` exited 1 with `packages/media/test/input-validation.test.ts(30,80): error TS2322: Type 'Promise<number>' is not assignable to type 'number'`. The exact-byte test awaits the dynamic import but passes the unresolved `stat(...).then(...)` result as `sizeLimit`. At runtime the comparison with that Promise becomes a comparison against NaN, so the byte check does not exercise the intended equality boundary.

The current Linux media suite passed 10/10 with 0 skips. Its passing result coexists with the typecheck failure and the behavioral findings below.

```powershell
$mediaReviewRoot = (Resolve-Path -LiteralPath 'packages/media').Path
docker run --rm --network none --mount "type=bind,source=$mediaReviewRoot,target=/workspace/packages/media,readonly" video-streaming-media-snapshot-check npm run test:media
```

| Priority | Reproduced behavior | Required correction |
|---|---|---|
| P1 | A symlink under the workspace pointing to an MP4 outside the workspace was accepted and decoded | Resolve file/workspace real paths and enforce containment plus regular-file checks before tool execution |
| P1 | A 301-second, 16x16, 1 fps H.264 fixture remained a 301-second video stream after only its version-zero `mvhd` duration was shortened to 100 seconds. ffprobe reported format duration 100 and stream duration 301. Inspection accepted it under the default 300-second cap and returned 100 | Reconcile container and selected-stream timing conservatively and reject over-limit stream duration |
| P2 | The exact-byte boundary test fails root typechecking and silently bypasses its intended numeric size comparison | Await file stat before passing its numeric size |
| P2 | A 640x360 video with SAR 2:1 and an actual 90-degree display matrix returned 1280x360, while the normalized display geometry is 360x1280 | Apply SAR and rotation in the correct order, handle all accepted right-angle rotations and assert exact fixture dimensions |
| P2 | An explicitly muxed QuickTime MOV with `major_brand` equal to `qt  ` was accepted | Freeze and validate MP4 identification within the shared MOV/MP4 demuxer family |
| P2 | An MP4 with one H.264 video plus an MJPEG `attached_pic` stream was accepted because that stream was filtered out before validation | Validate the complete track topology and reject unexpected attached pictures as required by the plan |
| P2 | A tool wrapper that terminated itself with SIGKILL produced `MEDIA_PROBE_FAILED` when used as ffprobe and `MEDIA_DECODE_FAILED` when used as FFmpeg | Inspect the child's returned signal, preserve it and return `MEDIA_TOOL_SIGNAL` for runtime interruption |

The rotation recipe in the current test, which sets `rotate=90` while encoding, produced no display matrix in the pinned tool version. Its assertion checks only positive dimensions. The review fixture creates rotation by remuxing and verifies the actual ffprobe side data. A delayed AAC positive control, offset by 250 ms, decoded PCM and passed inspection; it is outside the findings above.

The existing outstanding empty-stream, individual corruption and malformed-metadata acceptance checks remain open. The seven findings above require repair and affected verification before B–D can be accepted.

To reproduce the behavioral checks, save the JavaScript below as `.tmp/media-inspection-review.mjs`, then run the following from the repository root. The `--duration-only` argument selects the default-cap regression by itself.

```powershell
$mediaReviewRoot = (Resolve-Path -LiteralPath 'packages/media').Path
$mediaReviewScript = (Resolve-Path -LiteralPath '.tmp/media-inspection-review.mjs').Path
docker run --rm --network none --mount "type=bind,source=$mediaReviewRoot,target=/workspace/packages/media,readonly" --mount "type=bind,source=$mediaReviewScript,target=/workspace/media-inspection-review.mjs,readonly" video-streaming-media-snapshot-check node --import tsx /workspace/media-inspection-review.mjs
docker run --rm --network none --mount "type=bind,source=$mediaReviewRoot,target=/workspace/packages/media,readonly" --mount "type=bind,source=$mediaReviewScript,target=/workspace/media-inspection-review.mjs,readonly" video-streaming-media-snapshot-check node --import tsx /workspace/media-inspection-review.mjs --duration-only
```

```javascript
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspectLocalMedia } from '/workspace/packages/media/src/probe.ts';

const root = await mkdtemp(path.join(tmpdir(), 'inspection-review-'));
const workspace = path.join(root, 'workspace');
const outside = path.join(root, 'outside');
await mkdir(workspace);
await mkdir(outside);
function tool(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command}: ${result.stderr}`);
  return result.stdout;
}
function encode(args, destination) {
  tool('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', ...args, destination]);
}
function probe(file) {
  return JSON.parse(tool('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
}
async function observe(name, file, options = {}) {
  try {
    const result = await inspectLocalMedia(file, { workspace, ...options });
    process.stdout.write(JSON.stringify({ name, accepted: true, result }) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ name, accepted: false, code: error.code, message: error.message }) + '\n');
  }
}
try {
  const source = ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=10:duration=1'];
  const base = path.join(workspace, 'base.mp4');
  encode([...source, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1'], base);

  if (!process.argv.includes('--duration-only')) {
  const external = path.join(outside, 'external.mp4');
  await writeFile(external, await readFile(base));
  const link = path.join(workspace, 'linked.mp4');
  await symlink(external, link);
  await observe('symlink pointing outside workspace', link);

  const sar = path.join(workspace, 'sar.mp4');
  encode([...source, '-vf', 'setsar=2/1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1'], sar);
  const rotated = path.join(workspace, 'rotated.mp4');
  encode(['-i', sar, '-c', 'copy', '-metadata:s:v:0', 'rotate=90'], rotated);
  process.stdout.write(JSON.stringify({ name: 'actual rotation metadata', streams: probe(rotated).streams.map(({ width, height, sample_aspect_ratio, side_data_list }) => ({ width, height, sample_aspect_ratio, side_data_list })) }) + '\n');
  await observe('rotation 90 and SAR 2:1, expected display 360x1280', rotated);

  const encodedRotation = path.join(workspace, 'encoded-rotation.mp4');
  encode([...source, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-metadata:s:v:0', 'rotate=90'], encodedRotation);
  process.stdout.write(JSON.stringify({ name: 'rotation recipe used by current test', rotation: probe(encodedRotation).streams[0].side_data_list ?? null }) + '\n');

  const mov = path.join(workspace, 'quicktime.mov');
  encode(['-i', base, '-c', 'copy', '-f', 'mov'], mov);
  process.stdout.write(JSON.stringify({ name: 'QuickTime brand', brand: probe(mov).format.tags.major_brand }) + '\n');
  await observe('QuickTime MOV instead of MP4', mov);

  const picture = path.join(workspace, 'cover.jpg');
  encode(['-i', base, '-frames:v', '1', '-c:v', 'mjpeg', '-threads', '1', '-update', '1'], picture);
  const covered = path.join(workspace, 'with-cover.mp4');
  encode(['-i', base, '-i', picture, '-map', '0:v:0', '-map', '1:v:0', '-c', 'copy', '-disposition:v:1', 'attached_pic'], covered);
  process.stdout.write(JSON.stringify({ name: 'attached-picture topology', streams: probe(covered).streams.map(({ codec_name, disposition }) => ({ codec_name, attached_pic: disposition.attached_pic })) }) + '\n');
  await observe('unexpected attached picture track', covered);

  const killedTool = path.join(workspace, 'killed-tool');
  await writeFile(killedTool, '#!/usr/bin/env node\nprocess.kill(process.pid, "SIGKILL");\n');
  await chmod(killedTool, 0o755);
  await observe('ffprobe killed by signal, expected MEDIA_TOOL_SIGNAL', base, { ffprobePath: killedTool });
  await observe('ffmpeg killed by signal, expected MEDIA_TOOL_SIGNAL', base, { ffmpegPath: killedTool });

  const delayedAudio = path.join(workspace, 'delayed-audio.mp4');
  encode(['-i', base, '-itsoffset', '0.25', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac'], delayedAudio);
  const pcm = tool('ffmpeg', ['-nostdin', '-v', 'error', '-i', delayedAudio, '-map', '0:1', '-f', 's16le', '-']);
  process.stdout.write(JSON.stringify({ name: 'valid delayed AAC', streams: probe(delayedAudio).streams.map(({ codec_name, start_time, duration }) => ({ codec_name, start_time, duration })), decodedPcmLength: pcm.length }) + '\n');
  await observe('valid AAC starts after 250 ms', delayedAudio);
  }

  const longVideo = path.join(workspace, '301-seconds.mp4');
  encode(['-f', 'lavfi', '-i', 'testsrc2=size=16x16:rate=1:duration=301', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1'], longVideo);
  const shortenedMovie = path.join(workspace, 'short-movie-header.mp4');
  const bytes = await readFile(longVideo);
  const movieHeader = bytes.indexOf(Buffer.from('mvhd'));
  if (movieHeader < 0 || bytes[movieHeader + 4] !== 0) throw new Error('Expected version-zero movie header');
  const timescale = bytes.readUInt32BE(movieHeader + 16);
  bytes.writeUInt32BE(timescale * 100, movieHeader + 20);
  await writeFile(shortenedMovie, bytes);
  const durations = probe(shortenedMovie);
  process.stdout.write(JSON.stringify({ name: 'movie versus stream duration', formatDuration: durations.format.duration, streamDurations: durations.streams.map(stream => stream.duration) }) + '\n');
  await observe('301-second video accepted under default 300-second cap with short movie header', shortenedMovie);
} finally {
  await rm(root, { recursive: true, force: true });
}

```

## Processing ownership and retries

On 2026-12-13 the initial PostgreSQL regression failed because two calls to clock_timestamp() gave the job and slot different deadlines. The slot now copies the stored job value. The isolated schema tests compare timestamps inside PostgreSQL at full precision.

```powershell
npm.cmd run test --workspace @video-streaming/db --workspace @video-streaming/worker
npm.cmd run test --workspace @video-streaming/db
npm.cmd run build
npm.cmd run typecheck
npm.cmd run lint
```

The combined run passed 18 database and 7 worker tests. After adding a rollback check and synchronizing two distinct PostgreSQL backend PIDs before claim, the DB rerun passed 19/19. Root checks passed, as did focused typecheck and lint on the final DB tests. Tests create and remove UUID schemas using DB_HOST_URL or DATABASE_URL.

The tests discard claim responses and rediscover attempts by preallocated UUID. They check the 5 and 20 second schedules against database timestamps, then move the test deadlines into the past. Two claimers obtain a single retry. A different job remains queued, the old token cannot renew or report failure, and the third failed attempt releases the slot. An invalid video state rolls back terminal changes. Heartbeat and recovery compete before and after forced lease expiry. Worker tests use controlled timers to verify cancellation on refusal, disconnection or a stalled renewal, including waiting for cleanup.

Lost acknowledgements are modeled by discarding results, without cutting a socket during COMMIT. The runtime must verify process termination before supplying a stopped attempt ID. The worker tests exercise cooperative cancellation separately from the Linux FFmpeg checks below. No storage download, automatic takeover or publication is enabled.

## Worker process lifetime

On 2026-12-13 the isolated Compose suite used PostgreSQL 18.6 and a real-time FFmpeg color source. Before forwarding the lock descriptor, killing Node left FFmpeg alive and the competing startup returned 0 instead of 75. With descriptor 3 inherited, all three cases passed. SIGTERM and terminating the fixture's PostgreSQL backend aborted the media operation and the child PID disappeared before replacement. For SIGKILL the test kept the namespace alive and stopped FFmpeg with SIGSTOP. A competing startup returned 75 until the test killed the orphan and init reaped it. A separate crash run placed Node directly under container init. It printed the FFmpeg PID, exited abnormally and a fresh container acquired the lock without manual child cleanup.

Run from the repository root with an isolated project name. The crash command intentionally exits nonzero. The last startup should print 123 and return zero.

```powershell
docker build -t video-streaming-media-snapshot-check .
docker compose -p media-check-38192 -f tests/media/compose.yaml up --exit-code-from check --abort-on-container-exit --no-attach postgres
docker compose -p media-check-38192 -f tests/media/compose.yaml run --rm -T check sh infra/worker-entrypoint.sh node --import tsx tests/media/worker.mjs --crash
docker compose -p media-check-38192 -f tests/media/compose.yaml run --rm -T --no-deps check sh infra/worker-entrypoint.sh node -e "console.log(123)"
docker compose -p media-check-38192 -f tests/media/compose.yaml down
```

The run reused the pinned local image with source and entrypoint mounted read-only. The worker fixture translates a real connection error into cancellation. It does not implement job heartbeats or simulate a committed lease transition. An expired lease cannot override the kernel lock. This requires a single Docker host, the same volume and direct media tools retaining the descriptor. The default worker still runs upload recovery only. PostgreSQL claim, stale-owner rejection and retry remain separate checks.

## Presentation timeline duration correction (2026-12-13)

The P1 finding was first run as a regression against the prior implementation on the pinned image. The test failed with “Missing expected rejection”: inspection accepted an MP4 whose AAC stream began at 298.872 seconds, lasted 2.128 seconds and ended at 301 seconds, while the movie header had been shortened to 100 seconds.

`inspectLocalMedia` now validates container/stream `start_time` values, combines each start with its duration to calculate endpoints, includes the container interval, and measures the common span from the earliest timestamp or zero through the latest endpoint. It rejects a non-finite start time and rejects a timeline span above 300 seconds. The returned `durationSeconds` is this verified timeline span, rather than the movie header duration.

Regression coverage uses real shifted AAC fixtures with their movie headers shortened to 100 seconds. At offset 298 seconds, ffprobe reports the selected AAC endpoint at 300 seconds; inspection succeeds and reports 300 seconds. At offset 299 seconds, ffprobe reports the endpoint beyond 300 seconds; inspection returns `MEDIA_UNSUPPORTED` before decode. Additional controlled metadata cases cover negative stream start, positive container start and malformed start-time values. The original 298.872s–301s reviewer reproduction is the over-limit fixture.

Final verification after this correction:

- Pinned Linux `npm run test:media`: **21 passed, 0 failed, 0 skipped**.
- `npm.cmd run build`: exit 0.
- `npm.cmd run typecheck`: exit 0, including test TypeScript configurations.
- `npm.cmd run lint`: exit 0.
- `git diff --check`: exit 0; only Git line-ending normalization notices were printed.

The root media test command remains unavailable on this Windows host because tsx previously exited before tests with `uv_os_get_passwd returned ENOMEM`; the pinned Linux suite above is the passing media result. The pinned image/tool versions, fixture generator command and full suite invocation are recorded in [local-file inspection acceptance](#local-file-inspection-acceptance-2026-12-13). No runner/storage/ownership/HLS behavior is included in this inspection acceptance.

## Local-file inspection acceptance (2026-12-13)

The three metadata findings from this checkpoint are fixed and have regression coverage. Probe JSON is validated as unknown before stream access: null entries, missing index/type, a numeric SAR and malformed container fields return stable inspection errors. SAR components must be safe positive integers, display dimensions must be finite positive integers, and contradictory rotation metadata is rejected. At this checkpoint, duration used the maximum of container duration and stream lengths; the later timeline-start P1 and correction are recorded above. The actual 1-second video/2-second AAC fixture with a 0.5-second movie header reports at least 2 seconds. A real 301-second AAC stream with a shortened 100-second movie header is rejected.

The fixture generator creates short assets in a caller-provided temporary directory. The generated set covers H.264/AAC, silent video, 480p, below 360p, real 90-degree display matrix with SAR 2:1, unsupported container/codec, HDR, 10-bit, multiple audio/video tracks, subtitle, attached picture, empty video, AAC track with an empty sample table and independently corrupted video/audio payloads. It prints the directory and fixture names; tests remove only their own temporary directories.

The standalone generator was run in `video-streaming-media-snapshot-check`, then every relevant fixture was passed through `inspectLocalMedia`. Valid AV, silent, 480p, below-360p and rotated/SAR fixtures were accepted. Rotation metadata was 90 degrees, SAR was `2:1`, and the display result was 360×1280. Wrong container/codec, HDR, high10, multiple tracks, subtitle, attached picture and empty video were rejected as `MEDIA_UNSUPPORTED`; empty AAC samples and corrupt video/audio were rejected as `MEDIA_DECODE_FAILED`.

The generator can be run without network access in its own ephemeral container; the output directory is private to that container and removed with it:

```powershell
$mediaGenerator = (Resolve-Path -LiteralPath 'scripts/generate-media-fixtures.mjs').Path
docker run --rm --network none --mount "type=bind,source=$mediaGenerator,target=/workspace/media-generator.mjs,readonly" video-streaming-media-snapshot-check node /workspace/media-generator.mjs /tmp/media-fixtures
```

Additional regressions cover exact default source-size limit (500,000,000 bytes accepted; 500,000,001 rejected using sparse MP4 `free` boxes), exact 300-second and 1920×1080 landscape/portrait boundaries, immediately-over-limit values, negative/zero/NaN/Infinity duration metadata, stream-duration caps, malformed JSON and conflicting/unsupported rotation. A real external MP4 `url ` data-reference fixture was inspected while a loopback HTTP listener observed zero requests. The existing local playlist test exercises both ffprobe and direct FFmpeg decode; the listener also observes exactly zero requests. A path containing spaces, brackets and `#` is accepted inside its workspace; an escaping symlink is rejected.

The inspector checks a selected video stream emits a frame and selected AAC emits PCM samples before successful full decode. Empty-video, empty-audio and corrupted-stream fixtures are rejected. `-xerror`, `-abort_on empty_output_stream`, `framecrc`, PCM output and null full-decode output were exercised with the pinned toolchain. Inspection-level tests cover root JSON `null`, a tool disappearing after frame/sample checks, nonzero probe exit, signal termination, stdout overflow, cancellation and a 30-second probe timeout. The timeout child deliberately ignores SIGTERM; the inspection returned `MEDIA_TIMEOUT` only after escalation and confirmed the child PID was gone. Cancellation likewise returned after its child had been reaped.

Pinned Linux suite at this earlier acceptance checkpoint, before the timeline-start finding: **20 passed, 0 failed, 0 skipped**. The image is `video-streaming-media-snapshot-check`; its pinned Node base digest and FFmpeg/ffprobe version remain recorded above (`5.1.9-0+deb12u1`). The suite command was:

```powershell
$mediaTestDirectory = (Resolve-Path -LiteralPath 'packages/media/test').Path
$mediaSrcDirectory = (Resolve-Path -LiteralPath 'packages/media/src').Path
docker run --rm --network none --mount "type=bind,source=$mediaTestDirectory,target=/workspace/packages/media/test,readonly" --mount "type=bind,source=$mediaSrcDirectory,target=/workspace/packages/media/src,readonly" video-streaming-media-snapshot-check npm run test:media
```

`npm.cmd run build`, `npm.cmd run typecheck` (including test tsconfigs) and `npm.cmd run lint` each exited 0 after the final test additions. A Windows `npm.cmd run test --workspace @video-streaming/media` attempt exited before tests started because Node 24.22.1/tsx received `uv_os_get_passwd returned ENOMEM`; the pinned Linux run is the successful media-suite result. No containers or volumes other than ephemeral `docker run --rm` test containers were changed.

The local-file inspection boundary is accepted. This does not implement worker job ownership/retry, storage download/attempt workspace integration, HLS publication or playback; those remain later deliverables.

## Independent re-review of inspection corrections (2026-12-12)

The current code was checked against the prior reproduction recipe and additional duration/error cases. The Linux suite passed 10/10, with no skips. Root build and typecheck completed successfully. The original failing examples now reject the outside-workspace symlink, the 301-second video with a shortened movie header, QuickTime MOV and the attached picture. The 90-degree SAR 2:1 fixture returns 360x1280, and SIGKILL at probe/frame stages returns `MEDIA_TOOL_SIGNAL`. A remux requesting 270 degrees was normalized by ffprobe to -90 degrees and also returned the expected geometry.

Four findings remain open.

| Priority | Reproduction | Actual behavior | Required behavior |
|---|---|---|---|
| P1 | MP4 with 1-second H.264, 301-second AAC, and only the `mvhd` duration shortened to 100 seconds | ffprobe reports format 100, video 1 and audio 301 seconds. Inspection accepts it and returns duration 100 under the default cap | Validate the duration of every selected stream and derive a conservative verified duration |
| P2 | A configured probe wrapper exits successfully and outputs JSON `null` | A native `TypeError` escapes while accessing `doc.streams`, with no stable error code | Validate the parsed JSON shape before property access and return `MEDIA_PROBE_OUTPUT_INVALID` |
| P2 | A configured FFmpeg wrapper successfully completes the first-frame check and removes itself, so spawning full decode fails with ENOENT | Inspection returns terminal `MediaInputError` with `MEDIA_DECODE_FAILED`; its cause contains ENOENT | Preserve the launcher/runtime classification `MEDIA_TOOL_UNAVAILABLE` at every tool invocation |
| P2 | The standalone `scripts/generate-media-fixtures.mjs` generates `rotated.mp4` by setting rotate metadata during encoding | ffprobe reports 640x360 with no `side_data_list`, so the generated fixture carries no display rotation | Generate rotation by stream-copy remux and verify the actual display matrix in the standalone recipe |

These cases were run in the pinned Linux image with source and review scripts mounted read-only. Each recipe creates and removes a unique container temporary directory. The existing empty-stream and per-stream corruption fixture acceptance remains open. The AAC-duration case shows that the earlier duration finding was repaired for video while its full selected-stream invariant still needs correction.

The first root lint attempt overlapped with the temporary prior-reproduction script and reported undefined `process`/`Buffer` globals in that review scratch file. That diagnostic belongs to the review artifact. Both scratch scripts were removed after their useful reproduction instructions were transferred here, and root lint was rerun on the resulting repository tree. Its final result is recorded below.

The prior seven examples can be rerun using the recipe in the previous review section. For the additional cases, save the JavaScript below as `.tmp/media-inspection-edge-review.mjs` and run from the repository root.

```powershell
$mediaRecheckRoot = (Resolve-Path -LiteralPath 'packages/media').Path
$mediaEdgeReview = (Resolve-Path -LiteralPath '.tmp/media-inspection-edge-review.mjs').Path
docker run --rm --network none --mount "type=bind,source=$mediaRecheckRoot,target=/workspace/packages/media,readonly" --mount "type=bind,source=$mediaEdgeReview,target=/workspace/media-edge-review.mjs,readonly" video-streaming-media-snapshot-check node --import tsx /workspace/media-edge-review.mjs
```

The ancillary SAR experiment in the script changes a `pasp` box, but ffprobe still reports the H.264 bitstream's SAR 2:1. It established no additional SAR finding.

```javascript
/* eslint-disable */
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspectLocalMedia } from '/workspace/packages/media/src/probe.ts';

const root = await mkdtemp(path.join(tmpdir(), 'media-edge-review-'));
function command(tool, args) {
  const result = spawnSync(tool, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
}
function ffmpeg(args) {
  command('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', ...args]);
}
function metadata(file) {
  return JSON.parse(command('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]));
}
async function observe(name, file, options = {}) {
  try {
    const result = await inspectLocalMedia(file, { workspace: root, ...options });
    process.stdout.write(JSON.stringify({ name, accepted: true, result }) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ name, accepted: false, errorName: error.name, code: error.code, causeCode: error.cause?.code, message: error.message }) + '\n');
  }
}
try {
  const base = path.join(root, 'base.mp4');
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=10:duration=1', '-vf', 'setsar=2/1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', base]);
  const rotated = path.join(root, 'rotation-270.mp4');
  ffmpeg(['-i', base, '-c', 'copy', '-metadata:s:v:0', 'rotate=270', rotated]);
  process.stdout.write(JSON.stringify({ name: '270-degree fixture metadata', streams: metadata(rotated).streams.map(({ width, height, sample_aspect_ratio, side_data_list }) => ({ width, height, sample_aspect_ratio, side_data_list })) }) + '\n');
  await observe('270-degree rotation should display 360x1280', rotated);

  const audioLong = path.join(root, 'long-audio.mp4');
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=16x16:rate=1:duration=1', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=301', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', audioLong]);
  const bytes = await readFile(audioLong);
  const movieHeader = bytes.indexOf(Buffer.from('mvhd'));
  if (movieHeader < 0 || bytes[movieHeader + 4] !== 0) throw new Error('Expected version-zero movie header');
  const timescale = bytes.readUInt32BE(movieHeader + 16);
  bytes.writeUInt32BE(timescale * 100, movieHeader + 20);
  const shortHeader = path.join(root, 'short-movie-long-audio.mp4');
  await writeFile(shortHeader, bytes);
  const durationInfo = metadata(shortHeader);
  process.stdout.write(JSON.stringify({ name: 'audio duration metadata', formatDuration: durationInfo.format.duration, streams: durationInfo.streams.map(({ codec_type, duration }) => ({ codec_type, duration })) }) + '\n');
  await observe('301-second AAC should fail default 300-second cap', shortHeader);

  const nullProbe = path.join(root, 'null-probe');
  await writeFile(nullProbe, '#!/usr/bin/env node\nprocess.stdout.write("null");\n');
  await chmod(nullProbe, 0o755);
  await observe('JSON null should return stable probe-output error', base, { ffprobePath: nullProbe });

  const oneUseTool = path.join(root, 'one-use-ffmpeg');
  await writeFile(oneUseTool, '#!/usr/bin/env node\nconst fs = require("node:fs"); const {spawnSync} = require("node:child_process"); fs.unlinkSync(process.argv[1]); const result = spawnSync("/usr/bin/ffmpeg", process.argv.slice(2), {stdio:"inherit"}); process.exit(result.status ?? 1);\n');
  await chmod(oneUseTool, 0o755);
  await observe('ffmpeg disappears before full decode should return tool-unavailable', base, { ffmpegPath: oneUseTool });

  const badSar = path.join(root, 'zero-sar.mp4');
  const sarBytes = await readFile(base);
  const pasp = sarBytes.indexOf(Buffer.from('pasp'));
  if (pasp >= 0) {
    sarBytes.writeUInt32BE(0, pasp + 4);
    sarBytes.writeUInt32BE(0, pasp + 8);
    await writeFile(badSar, sarBytes);
    process.stdout.write(JSON.stringify({ name: 'zero SAR metadata', sar: metadata(badSar).streams[0].sample_aspect_ratio }) + '\n');
    await observe('zero SAR metadata', badSar);
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

```

### Final command results and standalone generator check

The sequential root command run completed `npm.cmd run build` and `npm.cmd run typecheck` successfully. After removing the two temporary review scripts that affected the first lint attempt, `npm.cmd run lint` was rerun and exited 0. Linux media suite remained 10 passed, 0 failed and 0 skipped. These checks establish the recorded command results; the four behavioral findings above remain open.

The standalone fixture generator was separately mounted read-only and invoked in the pinned image. Its output named `rotated.mp4`, while ffprobe returned `[{"width":640,"height":360,"side_data_list":null}]`. The test-suite remux correction has not been applied to the standalone recipe. The exact generator check can be repeated from the repository root.

```powershell
$mediaGeneratorReview = (Resolve-Path -LiteralPath 'scripts/generate-media-fixtures.mjs').Path
docker run --rm --network none --mount "type=bind,source=$mediaGeneratorReview,target=/workspace/media-generator.mjs,readonly" video-streaming-media-snapshot-check node --input-type=module -e "import { execFileSync } from 'node:child_process'; import { mkdtemp, rm } from 'node:fs/promises'; import { tmpdir } from 'node:os'; import path from 'node:path'; const dir = await mkdtemp(path.join(tmpdir(), 'media-generator-review-')); try { const generated = execFileSync(process.execPath, ['/workspace/media-generator.mjs', dir], { encoding: 'utf8', timeout: 30000 }); console.log(generated.trim()); const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path.join(dir, 'rotated.mp4')], { encoding: 'utf8' })); console.log(JSON.stringify(probe.streams.map(({width, height, side_data_list}) => ({width, height, side_data_list: side_data_list ?? null})))); } finally { await rm(dir, {recursive: true, force: true}); }"
```

## Metadata validation and completion re-review (2026-12-12)

The four most recent concrete reproductions now behave as expected. The 301-second AAC case is rejected, JSON null at the root returns `MEDIA_PROBE_OUTPUT_INVALID`, loss of the binary before full decode returns `MEDIA_TOOL_UNAVAILABLE`, and the standalone generator produces a 90-degree display matrix. The current source was mounted read-only in the pinned Linux image. Root build, typecheck and lint all completed with exit 0; the Linux suite passed 10/10 with no skips.

B–D remain open. The review reproduced three remaining metadata problems within the existing validation/error contract.

| Priority | Trigger | Actual result | Expected behavior |
|---|---|---|---|
| P2 | Controlled probe JSON with `streams: [null]` and an object format | Native TypeError reading `codec_type`, with no stable code. A numeric `sample_aspect_ratio` also throws TypeError | Validate stream entries and field types before accessing them; return a stable malformed-output/metadata error |
| P2 | Controlled probe JSON containing a normal video stream and `sample_aspect_ratio: "0:0"` | Inspection succeeds with width NaN. Its dimension-limit comparisons also evaluate false | Require a valid positive finite SAR and finite positive display geometry before accepting input |
| P2 | Real MP4 with a 1-second H.264 stream and 2-second AAC stream, with only movie-header duration shortened to 0.5 seconds | Both streams decode and inspection succeeds, but returned `durationSeconds` is 0.5 | Derive a conservative verified duration from the selected streams and container timing, or reject inconsistent metadata |

The first two cases inject probe responses using the supported `ffprobePath` option. They establish the behavior of malformed-output handling; they do not assert that the pinned ffprobe emits those shapes from an ordinary fixture. The third case uses actual ffprobe metadata and real decoding of a modified MP4. The per-stream duration cap correction is verified, while the returned metadata duration still comes directly from the container.

Dedicated regression coverage for the latest repairs, empty-video/audio fixtures, individual video/audio corruption and the remainder of the planned boundary/metadata matrix are still incomplete. A 10/10 result covers the current suite's eight process tests and two inspection tests, with their current assertions.

The script below reproduces the three cases. Save it as `.tmp/media-probe-shape-review.txt` and run from the repository root; the text extension keeps the temporary review program outside the repository lint inputs.

```powershell
$mediaShapeRoot = (Resolve-Path -LiteralPath 'packages/media').Path
$mediaShapeScript = (Resolve-Path -LiteralPath '.tmp/media-probe-shape-review.txt').Path
docker run --rm --network none --mount "type=bind,source=$mediaShapeRoot,target=/workspace/packages/media,readonly" --mount "type=bind,source=$mediaShapeScript,target=/workspace/media-probe-shape-review.mjs,readonly" video-streaming-media-snapshot-check node --import tsx /workspace/media-probe-shape-review.mjs
```

```javascript
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspectLocalMedia } from '/workspace/packages/media/src/probe.ts';

const root = await mkdtemp(path.join(tmpdir(), 'probe-shape-review-'));
try {
  const file = path.join(root, 'valid.mp4');
  const encoded = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', file], { encoding: 'utf8', timeout: 10000 });
  if (encoded.status !== 0) throw new Error(encoded.stderr);
  const format = { duration: '1', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' };
  const cases = [
    { name: 'null stream entry', streams: [null] },
    { name: 'nonnumeric SAR shape', streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 16, height: 16, pix_fmt: 'yuv420p', duration: '1', sample_aspect_ratio: 42 }] },
    { name: 'zero-divided SAR', streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 16, height: 16, pix_fmt: 'yuv420p', duration: '1', sample_aspect_ratio: '0:0' }] },
  ];
  for (const [index, item] of cases.entries()) {
    const tool = path.join(root, `probe-${index}`);
    const output = JSON.stringify({ streams: item.streams, format });
    await writeFile(tool, '#!/usr/bin/env node\nprocess.stdout.write(' + JSON.stringify(output) + ');\n');
    await chmod(tool, 0o755);
    try {
      const inspected = await inspectLocalMedia(file, { workspace: root, ffprobePath: tool });
      process.stdout.write(JSON.stringify({ name: item.name, accepted: true, result: inspected, finiteWidth: Number.isFinite(inspected.width) }) + '\n');
    } catch (error) {
      process.stdout.write(JSON.stringify({ name: item.name, errorName: error.name, code: error.code, message: error.message }) + '\n');
    }
  }
  const av = path.join(root, 'mismatched-duration.mp4');
  const avResult = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=2', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', av], { encoding: 'utf8', timeout: 10000 });
  if (avResult.status !== 0) throw new Error(avResult.stderr);
  const bytes = await readFile(av);
  const mvhd = bytes.indexOf(Buffer.from('mvhd'));
  if (mvhd < 0 || bytes[mvhd + 4] !== 0) throw new Error('Expected version-zero mvhd');
  bytes.writeUInt32BE(Math.round(bytes.readUInt32BE(mvhd + 16) / 2), mvhd + 20);
  await writeFile(av, bytes);
  const info = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', av], { encoding: 'utf8' });
  const reported = JSON.parse(info.stdout);
  const inspected = await inspectLocalMedia(av, { workspace: root });
  process.stdout.write(JSON.stringify({ name: 'validated duration consistency', formatDuration: reported.format.duration, streamDurations: reported.streams.map(stream => stream.duration), inspectedDuration: inspected.durationSeconds }) + '\n');
} finally {
  await rm(root, { recursive: true, force: true });
}

```

## Presentation timeline duration review (2026-12-13)

The current three metadata fixes are verified by the expanded regression suite. Root `npm.cmd run build`, `npm.cmd run typecheck` and `npm.cmd run lint` each exited 0. The pinned Linux media suite passed 20/20 with 0 skips. The new shape/SAR tests, conservative scalar-duration test, AAC cap, sparse 500,000,000-byte limit, stream corruption, external data reference and inspector cancellation/timeout checks all ran.

The standalone generator was independently run in the pinned image. All five supported video fixtures passed inspection, including the 360x1280 rotated/SAR result. All twelve unsupported/empty/corrupt media fixtures returned the expected input error codes. Generated output and tests were scoped to an ephemeral container directory and removed in `finally`. The source package and generator were mounted read-only.

One P1 duration finding remains and reopens local-file inspection acceptance.

`inspectLocalMedia` checks the container duration and each selected stream's duration, then returns their maximum. It ignores the stream's start time. A real MP4 with a one-second H.264 stream and a two-second AAC input offset by 299 seconds produced the following actual ffprobe metadata after only the movie-header duration was shortened to 100 seconds.

```json
{
  "format": { "duration": "100.000000", "start_time": "0.000000" },
  "streams": [
    { "codec_type": "video", "duration": "1.000000", "start_time": "0.000000" },
    { "codec_type": "audio", "duration": "2.128000", "start_time": "298.872000" }
  ]
}
```

The AAC timeline ends at 301 seconds. Inspection nevertheless completed frame/sample checks and full decode, accepted the source under the default 300-second cap, and returned `durationSeconds: 100`. The individual stream lengths satisfy the current checks while the presentation timeline exceeds the agreed source limit. This is the same input-duration requirement, with stream offsets included. Verify the selected streams on a common timeline, account for their start/end times, enforce the maximum presentation span and report that verified duration. Add regressions for a shifted stream ending at exactly 300 seconds and immediately beyond it, including an understated movie header.

The prior scalar-duration, shape/SAR and generator findings remain corrected within their recorded cases. The 20-test passing result establishes those checks. B–D are pending closure of the timeline finding before the next worker-supervision deliverable.

The script below reproduces the complete generator check and the timing failure. Save it as `.tmp/media-final-acceptance.txt` and run from the repository root.

```powershell
$mediaFinalSource = (Resolve-Path -LiteralPath 'packages/media').Path
$mediaFinalGenerator = (Resolve-Path -LiteralPath 'scripts/generate-media-fixtures.mjs').Path
$mediaFinalRecipe = (Resolve-Path -LiteralPath '.tmp/media-final-acceptance.txt').Path
docker run --rm --network none --mount "type=bind,source=$mediaFinalSource,target=/workspace/packages/media,readonly" --mount "type=bind,source=$mediaFinalGenerator,target=/workspace/media-generator.mjs,readonly" --mount "type=bind,source=$mediaFinalRecipe,target=/workspace/media-final-review.mjs,readonly" video-streaming-media-snapshot-check node --import tsx /workspace/media-final-review.mjs
```

```javascript
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspectLocalMedia } from '/workspace/packages/media/src/probe.ts';

const root = await mkdtemp(path.join(tmpdir(), 'media-final-review-'));
function command(tool, args) {
  const result = spawnSync(tool, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${tool}: ${result.stderr}`);
  return result.stdout;
}
function ffmpeg(args) { command('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', ...args]); }
function probe(file) { return JSON.parse(command('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file])); }
try {
  const generated = JSON.parse(command(process.execPath, ['/workspace/media-generator.mjs', root]));
  const valid = ['valid-av.mp4', 'silent.mp4', '480p.mp4', 'below-360.mp4', 'rotated-sar.mp4'];
  const decodeFailures = ['empty-audio.mp4', 'corrupt-video.mp4', 'corrupt-audio.mp4'];
  for (const name of generated.fixtures.filter(name => name.endsWith('.mp4') || name.endsWith('.mkv'))) {
    const file = path.join(root, name);
    if (valid.includes(name)) {
      const result = await inspectLocalMedia(file, { workspace: root });
      if (name === 'rotated-sar.mp4') assert.deepEqual([result.width, result.height], [360, 1280]);
      process.stdout.write(JSON.stringify({ fixture: name, accepted: true, width: result.width, height: result.height }) + '\n');
    } else {
      const expectedCode = decodeFailures.includes(name) ? 'MEDIA_DECODE_FAILED' : 'MEDIA_UNSUPPORTED';
      await assert.rejects(inspectLocalMedia(file, { workspace: root }), { code: expectedCode });
      process.stdout.write(JSON.stringify({ fixture: name, rejectedAs: expectedCode }) + '\n');
    }
  }

  const offset = path.join(root, 'late-audio.mp4');
  ffmpeg(['-f', 'lavfi', '-i', 'color=s=16x16:r=1:d=1', '-itsoffset', '299', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=2', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', offset]);
  const bytes = await readFile(offset);
  const mvhd = bytes.indexOf(Buffer.from('mvhd'));
  assert.ok(mvhd >= 0);
  assert.equal(bytes[mvhd + 4], 0);
  bytes.writeUInt32BE(bytes.readUInt32BE(mvhd + 16) * 100, mvhd + 20);
  await writeFile(offset, bytes);
  const metadata = probe(offset);
  process.stdout.write(JSON.stringify({ name: 'offset-stream timing', format: { duration: metadata.format.duration, start_time: metadata.format.start_time }, streams: metadata.streams.map(({ codec_type, duration, start_time }) => ({ codec_type, duration, start_time })) }) + '\n');
  try {
    const result = await inspectLocalMedia(offset, { workspace: root });
    process.stdout.write(JSON.stringify({ name: 'offset-stream inspection', accepted: true, result }) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ name: 'offset-stream inspection', accepted: false, code: error.code, message: error.message }) + '\n');
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

```
