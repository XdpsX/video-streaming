# Video Streaming — Requirements & Constraints

**Status:** MVP scope and operating policies agreed. The current stack is recorded in [technology selection](../04-decisions/technology-selection.md). Local environment and storage checks passed for the tested configuration. PostgreSQL admission corrections pass the isolated regression suite and await independent review; later integrations remain incomplete. Performance thresholds require local measurements.

Context: [Problem Definition](problem-definition.md). Vietnamese version: [requirements-and-constraints.vi.md](requirements-and-constraints.vi.md).

## 1. Goals and constraints

| Item | Agreed constraint |
|---|---|
| Learning | Balance distributed backend engineering and media streaming |
| Duration | At most 2 weeks, with daily work; hours per day unspecified |
| Workflow | AI assists with coding; owner reviews, runs experiments and learns from results |
| Backend | User-selected Node.js + TypeScript + Express; Node.js/TypeScript worker |
| Machine | Acer Aspire 7, AMD CPU model unspecified, 16 GB RAM |
| Runtime | Docker/WSL2 available |
| Disk budget | Approximately 100 GB available for the project |
| Cloud | Local-first, zero cloud cost; emulation only where useful and feasible |
| UI | Minimal React + TypeScript interface for upload, status and playback |

The disk budget includes source files, generated media, temporary files, application data and development infrastructure. It is a resource budget, not a target to fill. This does not authorize deletion of unrelated local data.

## 2. Input and local experiment limits

- Maximum file size: 500,000,000 bytes (decimal 500 MB).
- Maximum duration: 300 seconds.
- After normalizing rotation, the displayed video must have a long edge no greater than 1920 pixels and a short edge no greater than 1080 pixels, for both landscape and portrait sources (including 1080×1920). Preserve aspect ratio and do not upscale.
- Initial supported input: MP4 container with H.264 video, either silent or with one AAC audio track. Reject unsupported HDR/high-bit-depth or unexpected tracks clearly; exact probe predicates are frozen against fixtures before worker implementation.
- Normal development fixtures: 30–60 second clips; use longer or larger fixtures to validate limits and recovery.
- Local viewing target: 1–3 simultaneous viewers. Several uploads should be exercised; an exact upload concurrency target remains open.
- Start with one active transcoding job at a time; additional accepted jobs wait.

These are local implementation targets. Large-scale scenarios in the problem definition are design exercises, not load-test commitments. A second input codec is an optional extension after the core flow works.

## 3. Functional requirements and acceptance evidence

| ID | Requirement | Acceptance evidence |
|---|---|---|
| FR-01 | Upload in independently retryable parts and resume after interruption, including page reload | Interrupt an upload or reload the page; resume without resending parts already confirmed as complete |
| FR-02 | Validate supported media and configured limits before transcoding | Valid fixtures are accepted; invalid or oversized input is rejected with a clear reason |
| FR-03 | Process video asynchronously with bounded concurrency | Upload completion does not wait for transcoding; at most one transcoding job is active and other jobs remain queued |
| FR-04 | Produce two quality levels for a suitable 1080p fixture; initial targets are 360p and 720p. Do not upscale lower-resolution input; produce at most two suitable levels | Inspect output media properties, play both levels for the 1080p fixture, and verify lower-resolution output is not upscaled; exact encoding settings remain open |
| FR-05 | Support adaptive bitrate playback and seeking | Under documented network throttling, observe automatic quality changes and record buffering; seeking works on a ready video |
| FR-06 | Recover work interrupted by worker termination | Stop the worker during processing and restart it; the job eventually produces a playable video. Reprocessing the entire video is acceptable |
| FR-07 | Handle repeated notifications or job delivery idempotently | Replay the same logical task; it does not create an extra logical video or conflicting published result |
| FR-08 | Publish playback only when required output is complete | Interrupt processing after partial output exists; the video is not marked ready or offered for playback until the required output is valid |
| FR-09 | Provide cleanup for abandoned uploads and failed-attempt output | Create incomplete uploads and failed processing artifacts; run cleanup and verify removal without damaging active or ready data |
| FR-10 | Expose basic upload, processing and playback status in a minimal UI | A user can upload, see progress/state or failure, and open a ready video |

The agreed upload direction is direct upload with S3-style multipart. The local SeaweedFS configuration passed the recorded compatibility checks, and resume-after-reload has local Chrome/PostgreSQL/SeaweedFS evidence awaiting independent review; resource limits still require measurement. PostgreSQL metadata/jobs are the selected design; admission corrections passed independent review. See the [upload](../03-research/technical-research-upload.md), [job](../03-research/technical-research-jobs.md) and [media](../03-research/technical-research-media.md) research, [decision log](../04-decisions/technical-decisions.md) and [current progress](../05-implementation/progress.md).

### 3.1 Agreed operating policies

| Area | MVP policy |
|---|---|
| Browser | Validate on desktop Chrome; mobile and other browsers are outside the compatibility commitment |
| Access | Local single-user experimentation, without registration or login |
| Backlog | At most 5 waiting processing jobs and 1 active job. Reject new upload sessions with a clear reason when the waiting limit is reached |
| Processing retry | At most 3 execution attempts in total, including the first. Invalid input is not retried; exhausted jobs enter a terminal failed state |
| Upload expiration | An incomplete session expires after 24 hours of inactivity; resume is not guaranteed after expiration |
| Cleanup | A manually invoked command is sufficient for expired data and failed-attempt output; it must preserve active and ready data |
| Source retention | Keep the source until processing succeeds; it may then be cleaned up. Reprocessing after source removal is outside MVP scope |

The backlog, retry and expiration values are agreed operational defaults, not benchmark-derived optimums. Admission behavior when already accepted uploads finish concurrently still needs design so the waiting limit is upheld without silently losing accepted work. Readiness checks must complete before a source becomes eligible for removal.

## 4. Measurement and failure experiments

Record fixture characteristics, machine details, worker settings and test conditions so results can be interpreted and repeated.

- Measure queue waiting time, processing duration and CPU/RAM usage.
- Measure playback startup time, selected quality and buffering events under documented network conditions.
- Observe disk usage, including temporary output and failed attempts.
- Exercise upload interruption/reload, worker termination, duplicate work and partial-output cleanup.
- Run a playback check with 1–3 simultaneous viewers.

Quantitative pass/fail thresholds for latency, throughput and resource usage remain open until a baseline run on the actual machine. Functional recovery and consistency checks above remain required even before those thresholds are set.

## 5. Open decisions

Resolve details that affect implementation during requirements refinement and technical research:

- Precise input validation and rendition selection for lower-resolution input, preserving the no-upscale policy.
- Bitrates, codec settings, segment duration and ABR protocol/player.
- Resume identification, part verification and how upload activity refreshes expiration.
- Enforcement of the agreed backlog/admission policy, including already accepted uploads; retry timing and classification of retryable failures.
- Upload completion detection and recovery from storage/database disagreement.
- Exact readiness checks, publication mechanism, failed-output cleanup eligibility and source cleanup timing after success.
- Local startup/restart procedure and minimum logs/metrics needed to inspect the required experiments.

The exact CPU model and available daily review time may refine the plan; they do not block documenting the scope.

## 6. Scope boundary and completion

Required: an end-to-end upload → processing → playback prototype, the acceptance evidence above, design decisions with alternatives/trade-offs and measured experiment results.

Optional after the required flow works: local cache hit/miss and origin offloading experiment; a second input codec.

Design discussion only: global CDN distribution and production-scale viewer counts. Production readiness is not a completion criterion. The existing exclusions for livestreaming and other YouTube business features still apply.

Next: complete independent review of the resume implementation before implementing upload completion and recovery. Then verify upload acceptance, worker and ABR behavior against the criteria. Resume has local evidence but is not accepted until review closes. Any scope reduction must be explicit rather than treating an unverified requirement as complete.
