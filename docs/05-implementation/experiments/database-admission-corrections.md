# PostgreSQL admission corrections / Sửa lỗi admission PostgreSQL

Date: 2026-12-02, Asia/Bangkok. Tested revision: `5c0fa0a`; changes are uncommitted. The working tree already contained an uncommitted edit to `implementation-handoff.md` before this implementation started; that file was preserved and updated with the implementation status. No files were staged or committed.

## Question and environment

Verify that a queued job cannot be claimed without one of the five waiting reservations, that a rejected claim leaves durable state unchanged, and that the initial PostgreSQL schema can migrate up, roll back and migrate up again.

- Node.js `v24.22.1`, npm `11.19.1`, Knex `3.3.0`, `pg` `8.23.1`.
- PostgreSQL `18.6 (Debian 18.6-1.pgdg13+2)`, reached through the configured loopback endpoint `127.0.0.1:5433`. Database credentials and URL were not printed.
- Each test file creates a UUID-named `video_streaming_test_*` schema through a separate admin pool. Test connections set `search_path` to only that schema; the helper verifies `current_schemas(false)` before running migrations. Cleanup drops only that unique schema.
- The test script no longer runs `migrate:latest` against the configured application schema. The standalone application migration command remains available.

## Regression evidence before the fixes

The first sandboxed invocation of `npm run test --workspace packages/db` stopped before test execution because Node's test runner could not spawn its child processes (`spawn EPERM`). Re-running the same command with runtime access reached the configured loopback PostgreSQL server.

After correcting the test helper's handling of PostgreSQL's textual `name[]` result, the pre-fix suite produced the intended red results:

- `claim without a reservation rejects without changing durable state` failed because `claimNextQueuedJob` resolved instead of rejecting with `AdmissionInvariantError`.
- `schema can migrate up, roll back and migrate up again` failed during rollback with PostgreSQL `2BP01`: `jobs_current_attempt_fk` and `videos_published_attempt_fk` still depended on `processing_attempts`.
- The three existing admission/replay/valid competing-claim tests passed. The competing-claim fixture was changed to give each of five queued jobs its own reservation and to verify that four unclaimed jobs retain theirs.

## Changes and verification

- `claimNextQueuedJob` now requires exactly one waiting reservation to be released in the same transaction as the job, video and execution-slot updates. A missing reservation throws `AdmissionInvariantError`; the regression compares complete before/after snapshots for the job, video, attempts, execution slot and all five capacity tokens.
- The migration rollback explicitly drops the two cyclic foreign-key constraints before dropping tables. It does not use `CASCADE`.
- Both test files use isolated schemas. The migration regression verifies all eight domain tables, both named foreign keys, five free tokens and one idle slot after each migration up; after rollback it verifies the domain tables are absent and migration history is empty.

Commands and results:

| Command | Result |
|---|---|
| `npm run test --workspace packages/db` (before production fixes) | 3 passed, 2 failed for the two reproduced behaviors above. |
| `npm run test --workspace packages/db` (after fixes) | 5 passed, 0 failed; real PostgreSQL integration. |
| `npm run lint` | Exit 0. |
| `npm run typecheck` | Exit 0. |
| `npm run build` | Exit 0. |
| Read-only PostgreSQL version/schema cleanup query | PostgreSQL `18.6`; `remainingTestSchemas: 0`. |

## Limits and next review

### Independent review, 2026-12-02

Reviewed the transaction invariant, explicit foreign-key teardown, schema isolation helper, test fixtures and documentation diff. Independently reran `npm run test --workspace packages/db`: 5 passed, 0 failed on the configured real PostgreSQL endpoint. The initial restricted run failed with `spawn EPERM` before test execution; the approved runtime retry completed successfully. Independently reran `npm run lint`, `npm run typecheck` and `npm run build`; all exited 0. `git diff --check` also passed.

The two original defects are resolved for the tested behavior: an unreserved claim rejects with unchanged durable snapshots, and migration up/rollback/up succeeds in a separate schema. No blocking correctness finding was identified within this correction scope. The reviewer did not rerun the pre-fix code or independently query leftover schemas; the earlier red-run and cleanup observations above remain implementer evidence.

The review identified a non-blocking fixture naming cleanup in `packages/db/test/admission.test.ts`. After review, the fixture title became `Upload admission test` and the request-key prefixes became `admission-idempotency-` and `admission-capacity-`, following the repository naming convention. Upload, worker recovery and media behavior remain outside this review. No application code or Git index was changed during review.

After the fixture rename, reran `npm run test --workspace packages/db` with approved runtime access: 5 passed, 0 failed. `git diff --check` passed, and searching `packages/db/test` for the old planning-label title/prefix returned no matches.

These checks cover the database admission transaction and this migration's reversibility. They do not verify upload routes, browser resume, worker execution or media processing. The original [review findings](database-admission-review.md) remain as historical evidence. Independent review accepts the two database corrections for this scope; the fixture naming cleanup is complete.

**Giải thích:** Claim job giờ phải chuyển đúng một reservation chờ sang execution slot. Nếu thiếu reservation, transaction hoàn tác cả attempt và các cập nhật liên quan. Test migration chạy trong schema riêng, kiểm tra tạo schema, rollback xóa các khóa ngoại vòng trước, rồi tạo lại schema thành công. Bằng chứng này không xác nhận upload hay worker đã được triển khai.
