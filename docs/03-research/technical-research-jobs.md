# Technical Research — Durable Video Processing Jobs

**Documentation checked:** 2026-12-01.

**Status:** This document preserves queue design research. PostgreSQL/Knex is the selected implementation baseline and the schema/admission services exist. Regression fixes for the two reviewed defects pass on isolated PostgreSQL; independent review is pending. Worker execution, lease recovery and media processing remain unimplemented. See [initial database evidence](../05-implementation/experiments/database-admission.md), [original findings](../05-implementation/experiments/database-admission-review.md) and [correction evidence](../05-implementation/experiments/database-admission-corrections.md).

Related: [FR-03, FR-06 through FR-09](../01-context/requirements-and-constraints.md), [upload flow](technical-research-upload.md). [Vietnamese version](technical-research-jobs.vi.md).

## 1. Problem

A separate worker alone does not preserve work after process failure. Persist work before acknowledging acceptance, identify the owning execution attempt, recover after failure and publish a consistent result despite possible repeated execution.

Agreed limits: 1 active transcoding job, at most 5 waiting jobs, at most 3 execution attempts, and no retry for invalid input. Resuming transcoding from an interrupted segment is not required.

## 2. Options

| Option | Fit | Application responsibility / trade-off |
|---|---|---|
| PostgreSQL job table | Metadata and processing intent can share a transaction; workers read jobs directly; no broker added | Implement claim, leases, heartbeat, retry and job cleanup; polling adds queries; revisit under higher load |
| RabbitMQ + database | Practice publisher confirms, consumer acknowledgements and redelivery with a dedicated broker | Additional service/configuration; database/message handoff still needs consistency; idempotency and retry remain necessary |
| SQS + database | Fits AWS learning; visibility timeout enables redelivery after incomplete processing | Validate emulator behavior, persistence and configuration; coordinate database/message writes; no real AWS usage within local scope |

PostgreSQL documents `FOR UPDATE SKIP LOCKED` for consumers of a queue-like table; it does not automatically implement a complete job system. [SELECT documentation](https://www.postgresql.org/docs/current/sql-select.html).

RabbitMQ distinguishes publisher confirms from consumer acknowledgements; retransmission/redelivery still requires duplicate-safe consumers. [Acknowledgements and confirms](https://www.rabbitmq.com/docs/confirms), [Reliability guide](https://www.rabbitmq.com/docs/reliability).

SQS hides in-flight messages and allows visibility extension, but standard queues can still deliver duplicates. [Visibility timeout](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html).

With a separate broker, transactional outbox is one option for the database/message dual-write gap; retransmission still needs idempotency. [Transactional outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html).

**Recommendation:** PostgreSQL job tables and a separate worker process for the two-week MVP. This remains a work queue, with application-managed state and recovery. Keep RabbitMQ/SQS and outbox in the trade-off analysis rather than implementing another broker now. This is a scope-based assessment, not a benchmark result. Admission correctness has implementer regression evidence and awaits independent review.

## 3. Proposed processing flow

1. After verifying the completed upload object, write video state and one job in the same database transaction. A unique key on video and processing version prevents duplicate callbacks from adding jobs. [Unique constraints](https://www.postgresql.org/docs/current/ddl-constraints.html).
2. Claim eligible work in a short transaction, record an attempt and expiring ownership lease, then commit before transcoding. Do not hold a transaction or row lock throughout transcoding.
3. Heartbeat the lease using database time for expiration. Write each attempt to its own output prefix, such as `video-id/attempt-id/`, to avoid overwriting other attempts.
4. Validate required output. In a short transaction, only the current valid owner may complete the job, mark the video READY and publish its output reference. Multiple object writes are not a storage transaction.
5. If ownership is lost or connectivity prevents timely renewal, stop work and do not publish. An old worker must not replace an already committed result.
6. After process failure, recovery detects expiration and schedules a delayed retry or marks FAILED after 3 attempts. A claim for execution counts as an attempt; failures before transcoding must also be accounted for to prevent endless retries.
7. Invalid input fails immediately; transient failures may retry with bounded backoff. Heartbeat, lease, backoff and transcoding timeout values remain to be chosen and validated locally.
8. Cleanup removes only unreferenced output outside active attempts; retain sources through retries and only make them eligible for cleanup after output validation and a committed READY state.

## 4. Correctness boundaries

- `SKIP LOCKED` prevents simultaneous claims of the same row, not an unlimited number of different jobs. Enforce one global execution slot and run only one transcoding runner in the MVP.
- Lease expiration does not prove the old process is dead. Ownership tokens fence publication, not CPU usage. Manage child transcoding processes during restart/recovery; do not launch replacement work while the old process still runs in the chosen local model.
- A unique job key does not provide exactly-once external effects. Execution may repeat; attempt-specific output and conditional READY updates protect logical results.
- Database transactions cover video/job state, not object storage. Recovery is still needed after uploads or output writes that precede database updates.
- Distinguish accepted-upload reservations from actual queued jobs to enforce backlog limits when uploads finish concurrently. The current design uses five durable tokens transferred to a job/execution slot in a transaction; an unlocked count followed by insertion is insufficient. The claim implementation still has a reproduced missing-reservation defect.

Do not promise strict FIFO or exactly-once execution. Aim for bounded retries and one valid published result per video/processing version.

## 5. Required experiments

| Scenario | Required observation |
|---|---|
| API/worker restart | Committed jobs remain available and are processed |
| Duplicate callback | One logical job for the same video/version |
| Competing consumers | No simultaneous claim of the same row; execution slot enforces one runner |
| Worker termination | Expiration enables bounded retry without an orphaned transcoding process |
| Old worker returns after losing lease | Old token cannot renew ownership or publish |
| Output written before READY commit | Recovery/retry works; unpublished output is not considered ready |
| Invalid input / persistent transient failure | No invalid-input retry; at most 3 transient-failure attempts, then FAILED |
| Concurrent upload completion near capacity | Admission/queue limits hold without losing accepted work |
| Cleanup during execution | Active/published output and sources needed for retry remain intact |

**Current evidence:** queue research informed the PostgreSQL/Knex baseline. The unreserved-claim and migration-rollback corrections pass isolated real-PostgreSQL regression tests and await independent review. No worker claim loop, lease heartbeat, retry recovery or transcoding behavior has been implemented or tested. The next implementation gate is independent review; see [progress](../05-implementation/progress.md).
