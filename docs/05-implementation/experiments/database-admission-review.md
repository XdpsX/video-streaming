# PostgreSQL admission and rollback review / Review admission và rollback PostgreSQL

Date: 2026-12-02, Asia/Bangkok. Reviewed revision: `8a02489`; working tree was clean before review. No application code was changed, staged or committed during this review.

## Result

Fix job claims without reservations and migration rollback before implementing upload. Passing the original three tests does not cover the two reproduced failures below. Previously accepted local environment/storage checks remain unchanged.

The implementer has added regression coverage and fixes; see [correction evidence](database-admission-corrections.md). The isolated PostgreSQL suite passes, but independent review is still pending, so database admission is not yet accepted.

### 1. Claim accepts a queued job without a reservation

In `packages/db/src/index.ts`, `claimNextQueuedJob` accepts `releasedReservation === 0`; its invariant only rejects values greater than one. The design requires a waiting-token to execution-slot transfer in the same transaction.

Reproduction on real PostgreSQL: insert one QUEUED video and its QUEUED job without allocating a capacity token, then call `claimNextQueuedJob`. Actual output:

```text
UNRESERVED_JOB_CLAIMED true
UNRESERVED_JOB_STATE RUNNING
```

This does not prove that ordinary admission exceeds five tokens. It proves that the claim boundary silently accepts inconsistent admission state. It should fail atomically, leaving job/video unchanged, no new attempt and an idle execution slot.

The current claim test inserts six queued jobs but assigns a token to only one. It merely checks that the winner has no token afterwards; this assertion also passes when the winner never had a token. Use valid fixtures within the five-token limit, verify the selected job owned a token beforehand, and add an invalid-claim regression check.

### 2. Migration rollback fails on foreign-key dependencies

`001_initial_schema.mjs` drops `processing_attempts` while `jobs.current_attempt_id` and `videos.published_attempt_id` still reference that table. An isolated `database.migrate.rollback(..., true)` failed with:

```text
cannot drop table processing_attempts because other objects depend on it
ROLLBACK_ERROR 2BP01
```

The cyclic foreign keys need to be removed explicitly before dropping the tables. Verify migration up, rollback, and up again in an isolated schema. No rollback was attempted against the application schema.

## Commands and environment

- `npm run lint`: exit 0.
- `npm run typecheck`: exit 0.
- Review harness: PowerShell here-string piped into `node --env-file-if-exists=.env --import tsx --input-type=module`. The initial restricted run failed with `spawn EPERM` in esbuild before the harness executed. Retried with approved runtime access; exit 0. This exit means the diagnostic harness completed, not that database admission passed.
- The harness used the existing local `DB_HOST_URL`/`DATABASE_URL` without printing credentials. It created only `m1_review_e8e9e1cc6473420cb3c7d73997ee3508`, then set the PostgreSQL connection URL `options` to `-c search_path=<that schema>` for the review pool and child test process.
- `migrateLatest(reviewDatabase)`: fresh batch `1:001_initial_schema.mjs`.
- Child command: `node --import tsx --test packages/db/test/admission.test.ts`, with both DB URL environment variables set to the isolated schema connection. Result: 3 tests, 3 passed, 0 failed, child exit 0.
- After the tests, the harness inserted only the diagnostic QUEUED video/job, ran the unreserved claim and attempted rollback with the same migration directory and `loadExtensions: ['.mjs']`.
- Both pools were closed; the harness dropped only the random schema it created. Output confirmed `ISOLATED_SCHEMA_REMOVED`. No application reservations, Docker volumes or Git index entries were changed.

Build was not rerun in this review; previous build evidence remains historical. Fixes and their regression verification have not been performed. Upload/reconciliation and durable worker/process behavior were not tested in this review.

## Giải thích cho người học

Ba bài kiểm tra cũ đều xanh, nhưng có một tình huống chúng chưa kiểm tra: job chưa có vé chờ vẫn được nhận vào xử lý. Điều kiện kiểm tra trong code cho phép trường hợp không thu hồi được vé nào. Cần bổ sung bài kiểm tra chứng minh thao tác đó bị từ chối và toàn bộ thay đổi được hoàn tác.

Lỗi thứ hai nằm ở chiều tháo schema: không thể xóa một bảng khi bảng khác còn khóa ngoại trỏ vào nó. Đây là lỗi rollback migration, không có nghĩa dữ liệu ứng dụng vừa bị mất. Review đã dùng schema riêng và xóa đúng schema thử nghiệm đó.
