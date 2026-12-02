# Video Streaming — Problem Definition & Decision Log

**Status:** Problem Definition reviewed; initial MVP requirements agreed. See [Requirements & Constraints](requirements-and-constraints.md) for the current scope and remaining open questions.

## 1. Project objective

This is an Engineering Practice Project, not a full YouTube clone or a primary CV portfolio project. The objective is to develop technical depth, System Design skills and interview readiness through research, implementation and experiments.

- Minimal business scope, maximum technical depth.
- Technology selection must follow the problem, requirements, constraints and trade-offs. Java is not mandatory.
- Prefer local development with zero cloud cost; explore AWS service integrations through local emulation where feasible.
- Keep UI minimal. The agreed time budget is at most 2 weeks, with daily work; AI assists with coding and the owner reviews. This replaces the preliminary 4–6 week estimate.

## 2. Agreed scope

Build a Video on Demand (VOD) system that allows users to upload videos and other users to watch them over the Internet without downloading the entire file first.

In scope: video upload, processing, distribution and playback.

Out of scope: livestreaming, comments, likes, subscriptions, recommendations, channels, advertising and other YouTube business features.

## 3. Baseline solution

A simple backend can receive an MP4 file, store it and provide a playback URL. A browser can progressively play a compatible video; HTTP Range Requests enable partial retrieval and seeking when supported by the server and media format.

This is a valid solution under suitable conditions. More complex architecture must be justified by actual requirements rather than adopted by default.

## 4. Identified technical problems

### 4.1 Device compatibility and playback experience

- Playback compatibility: uploaded videos may use formats or codecs unsupported by viewers' devices, preventing playback.
- Playback experience: a compatible video may still start slowly or stall. A single high-bitrate source may be unsuitable for slower networks, and available bandwidth may change during playback. If delivery cannot keep up with media consumption, the playback buffer can run out and interrupt playback.

Compatibility and playback experience require separate acceptance criteria. A compatible MP4 can address basic playback without necessarily meeting startup or buffering expectations under changing network conditions.

Candidate solutions: transcoding, multiple renditions, aligned media segments, adaptive bitrate streaming (ABR), HLS or MPEG-DASH. Exact codecs, bitrate ladder, segment duration and protocol remain open.

### 4.2 Video processing and resource management

Transcoding can take minutes or longer and consume substantial CPU and memory. Concurrent uploads may create more processing work than the system can handle. Processing can fail midway.

If incoming work persistently exceeds processing capacity, the backlog and waiting time will grow. Asynchronous processing decouples the request from the work but does not remove this capacity limit. Requirements must establish acceptable waiting time and what happens when processing capacity or backlog limits are reached.

**Agreed decision:** Video processing will be asynchronous, decoupled from the upload request.

Candidate solutions: bounded concurrency, independent workers, durable jobs, retry, recovery and idempotent processing. Queue, worker runtime, scheduling and recovery granularity remain open.

### 4.3 Large file upload

A single large upload can be interrupted, requiring retransmission. Proxying all video bytes through the application backend consumes bandwidth and other resources even when streaming I/O is used.

Candidate solutions:
- Multipart upload: split a file into independently uploaded parts; retry individual parts and optionally upload in parallel.
- Resumable upload: retain or recover upload-session state and completed parts. Multipart upload alone does not guarantee resumability.
- Direct upload: let clients transfer bytes to object storage while the backend manages authorization and metadata. Temporary presigned URLs are one possible mechanism.

Direct upload and multipart upload address independent problems and can be combined. Object-storage multipart upload is distinct from HTTP multipart/form-data.

Illustrative scenario: a 10 GB file at 20 Mbps takes about 67 minutes under ideal conditions; 100 concurrent uploads at that rate produce 2 Gbps inbound traffic, plus comparable outbound traffic if the backend forwards the bytes.

### 4.4 Video lifecycle and distributed consistency

With direct upload, the backend may not know when an object has been created. A client may disconnect before notifying it; storage and database state may diverge. Events may be duplicated, delayed or delivered out of order, and consumers may fail.

Candidate upload completion mechanisms:
- Client callback, with backend verification of the stored object.
- Backend polling.
- Storage event notifications, potentially delivered through a queue.
- A combination of event-driven processing and periodic reconciliation.

For multipart uploads, the backend could own the final completion operation, but this does not eliminate the possibility of a failure between storage completion and database update.

Consistency problems also arise when processing completes or is retried:

- A worker may stop after writing only some renditions or segments.
- A worker may finish writing output but fail before updating the database.
- A retried job may encounter output left by a previous attempt.
- Playback URLs may become visible before the required output is complete.

The system needs a clear definition of playback readiness and a way to expose a valid, consistent set of processing results to viewers. Completion criteria and the mechanism for publishing output remain open; partial output must not accidentally be treated as ready.

Storage cleanup must account for abandoned uploads, partial output from failed jobs, obsolete output from retries, and source or output files no longer referenced by the system. Finite local disk capacity makes retention and cleanup relevant even without a user-facing video deletion feature. Retention rules remain open.

Candidate supporting mechanisms: idempotency, retry, reconciliation, expiration, cleanup and controlled publication of processing results.

Illustrative lifecycle (not an approved state machine):

`UPLOADING → UPLOADED → PROCESSING → READY`

Possible exceptional states: `EXPIRED`, `FAILED`, with controlled retry where appropriate.

### 4.5 Content distribution

Serving processed video directly from object storage is viable. However, geographic distance, repeated transfers of popular content and origin bandwidth consumption can affect playback experience and cost.

Global distribution and high viewer concurrency are hypothetical design scenarios until requirements establish a need for them. A CDN is not an approved dependency. A local experiment could focus on measuring cache hits, misses and origin offloading; global delivery can remain a separate system design exercise depending on the learning goals.

Candidate solutions: CDN, edge caching, cache TTL, invalidation and versioned URLs. Access control for cached content and deletion semantics require further design.

Illustrative scenario: 10,000 concurrent viewers at 5 Mbps require 50 Gbps of viewer-facing bandwidth. With a 95% byte cache hit ratio, idealized origin traffic is 2.5 Gbps. CDN offloads traffic; it does not eliminate viewer-facing bandwidth.

A local reverse proxy cache could demonstrate cache hits, misses and origin offloading, but cannot reproduce a real global edge network.

## 5. Decision register

See the [Technical Decision Log](../04-decisions/technical-decisions.md) for alternatives, rationale, trade-offs and reconsideration triggers. The table below summarizes status.

| ID | Decision | Status |
|---|---|---|
| D-01 | Engineering practice rather than full product clone | Agreed |
| D-02 | VOD only; minimal upload and playback business scope | Agreed |
| D-03 | Technology-agnostic selection; no Java-only constraint | Agreed |
| D-04 | Local-first, zero cloud cost; explore AWS emulation | Agreed goal; feasibility to verify |
| D-05 | Asynchronous video processing | Agreed |
| D-06 | Transcoding, two quality levels and ABR | Agreed MVP scope; initial H.264/AAC + HLS VOD design, exact encoder settings await media fixtures/measurements |
| D-07 | Direct upload with S3-style multipart, retry and resume after reload | Agreed direction; SeaweedFS local compatibility checks passed, browser resume and resource behavior remain unverified |
| D-08 | Recovery, idempotency, readiness and cleanup | Agreed MVP behavior; polling and database-backed ownership/reconciliation are the current design, implementation pending |
| D-09 | CDN or local caching simulation | Local cache is an optional extension; global distribution is a design exercise |
| D-10 | SeaweedFS single-node local storage | Accepted for the tested local configuration; see [storage evidence](../05-implementation/experiments/local-runtime-and-storage.md) |

The [current technology baseline](../04-decisions/technology-selection.md) records Node.js + TypeScript + Express and React + TypeScript + Vite; ADR-012 preserves superseded Python history. The original register retains discussion context. Storage checks passed for the tested SeaweedFS configuration. PostgreSQL schema/admission code exists but needs fixes from the [independent review](../05-implementation/experiments/database-admission-review.md). No real AWS S3/SQS deployment or media-processing evidence is claimed.

## 6. Problem statement

Build a VOD system that supports reliable video upload and playback across varying file sizes, network conditions and device capabilities, while addressing processing resource constraints, failure recovery, distributed state consistency and scalable content distribution.

## 7. Scope questions to revisit

The MVP requirements are recorded in [requirements-and-constraints.md](requirements-and-constraints.md). This checklist preserves context to revisit if scope changes; it is not a prerequisite to continuing implementation.

Define functional and non-functional requirements before choosing architecture:

- Supported input formats, file size and duration limits.
- Upload interruption and resume expectations.
- Playback compatibility, quality and startup/buffering targets.
- Processing throughput, acceptable queue waiting time, completion latency and behavior when capacity or backlog limits are reached.
- Failure recovery, playback readiness criteria, output publication and retention/cleanup expectations.
- Expected upload volume, concurrent viewers, storage and bandwidth.
- Security and access control: who may upload or watch, and how invalid or oversized files should be handled.
- Availability and observability.
- Local hardware capacity, zero-cloud-cost constraint and emulator limitations.
- Explicit MVP boundaries and measurable acceptance criteria.

The numerical examples above are learning scenarios, not approved capacity requirements. Keep local experiment targets separate from hypothetical production-scale design targets.

## 8. Proposed engineering workflow

Problem Definition → Requirements & Constraints → Technical Research → System Design → Technology Selection → Implementation → Benchmark & Failure Experiments → Retrospective.

The final learning deliverables should include a working prototype, design documentation, architecture decisions with alternatives and trade-offs, and measured experiment results. Production readiness is not the completion criterion.
