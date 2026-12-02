# Technical Research — Media Preparation and ABR Playback

**Documentation checked:** 2026-12-01. **Status:** This source analysis informed the current media design: FFmpeg/ffprobe, HLS VOD and hls.js. No encoding or playback behavior is implemented, tested or version-pinned yet.

[Requirements](../01-context/requirements-and-constraints.md) · [Decisions and trade-offs](../04-decisions/technical-decisions.md) · [Vietnamese version](technical-research-media.vi.md).

## 1. Flow

The worker validates the source, produces suitable quality levels, segments them and generates playback instructions. Publish playback only after output validation. The player retrieves segments, buffers and chooses bitrate; the backend does not re-encode for each viewer's network changes.

Upload parts and playback segments serve different purposes: parts transfer source bytes into storage; segments are media units generated during processing. Do not reuse upload parts directly as playback segments.

## 2. Alternatives

| Decision | Options | Scope-based recommendation |
|---|---|---|
| Protocol | HLS; MPEG-DASH; both | HLS for MVP; one protocol exercises ABR without duplicating outputs and verification |
| Media processing | FFmpeg for encoding/packaging; FFmpeg encoding plus Shaka Packager | FFmpeg and ffprobe cover processing/inspection without a separate packager |
| Player | hls.js; Shaka Player; custom ABR logic | hls.js with a video element fits HLS and desktop Chrome; use existing ABR rather than implementing an algorithm |
| HLS segment format | MPEG-TS; fragmented MP4 (fMP4) | Initially MPEG-TS to avoid a separate fMP4 initialization resource; reconsider based on compatibility evidence |

These are scope assessments, not benchmarks or claims that DASH/Shaka/fMP4 are inferior. FFmpeg supports both HLS segment formats; ffprobe reports container/stream information. [FFmpeg HLS](https://ffmpeg.org/ffmpeg-formats.html#hls-2), [ffprobe](https://ffmpeg.org/ffprobe.html).

HLS uses playlists; DASH uses an MPD. Both support VOD. hls.js supports HLS through MediaSource Extensions; Shaka Player supports DASH and HLS. Shaka Packager documents HLS/DASH packaging. [HLS](https://datatracker.ietf.org/doc/html/rfc8216), [MPEG-DASH](https://www.mpeg.org/standards/MPEG-DASH/), [hls.js](https://github.com/video-dev/hls.js), [Shaka Player](https://github.com/shaka-project/shaka-player), [Shaka Packager](https://shaka-project.github.io/shaka-packager/html/).

## 3. Proposed implementation pipeline

1. Download the source to an attempt-specific temporary directory. Do not expose partially generated output for playback.
2. Probe actual container, video/audio streams, duration and dimensions. Define handling of corruption, rotation, aspect ratio and unsupported characteristics when building validation.
3. Encode H.264 output with AAC when the source has audio; keep silent sources silent. Validate 360p/720p against a 1080p fixture; preserve aspect ratio and avoid upscaling smaller sources.
4. Package HLS VOD with appropriately aligned segment boundaries/keyframes and master/per-rendition playlists.
5. Validate output and upload it to an attempt-specific prefix. Verify every referenced media resource before committing READY and publishing the URL.
6. The playback page obtains the published URL, attaches hls.js to a video element and records quality, startup, buffer and interruptions. Decide HTTP read access via bucket policy or a narrow proxy during distribution design; this does not imply publicly exposing all storage.

One active job can still consume multiple CPU threads. Start with resource-limited CPU encoding for baseline measurement; do not depend on unverified GPU availability.

## 4. Configuration to validate

- Start experiments around 4-second segments, not as a fixed requirement; measure before keeping or changing this value.
- Pick sufficiently distinct rendition bitrates to observe ABR once fixtures/baseline are available. Resolution alone does not determine bitrate.
- Thread count, encoder preset, processing timeout and startup/buffering thresholds remain open. Record settings alongside measurements to assess CPU/time/quality trade-offs.
- Pin FFmpeg/ffprobe/hls.js versions for the spike and record results; current documentation is not a reproducible configuration.

## 5. Required evidence

| Experiment | Evidence |
|---|---|
| 1080p fixtures with/without audio | Two valid renditions, appropriate audio and complete playback |
| Lower-resolution source | No upscaling or aspect distortion; rendition count follows the chosen rule |
| Seeking | Playback resumes near beginning/middle/end |
| Fast → slow → fast network | Network logs, fetched rendition/segments and actual playback timing; automatic switching and buffering observations |
| Cache control | Control caching and prebuffering; throttling a fully downloaded video is not ABR evidence |
| Worker stops with partial output | No premature READY; retry publishes a complete output set without mixing attempts |
| Restart and 1–3 viewers | Published output remains reachable; record startup/buffering/resources |

Do not promise zero buffering under all conditions: bandwidth below the lowest rendition can still cause stalls. Prebuffered media can delay visible quality changes. Quality buttons alone do not demonstrate ABR.

**Current evidence:** research informed the selected design, but no encoding or playback experiment has run. The backend/frontend baseline and database choice are recorded in [technology selection](../04-decisions/technology-selection.md). Media fixtures, HLS/Chrome playback, ABR, seeking and resource measurements remain future verification; see [progress](../05-implementation/progress.md).
