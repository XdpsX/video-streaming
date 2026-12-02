# Initial upload review

Date: 2026-12-02, Asia/Bangkok. Reviewed the staged and unstaged changes plus new upload modules. Application code and the existing Git index were preserved. The first review identified three findings, recorded below as history. The independent re-review at the end of this report confirms their corrections within the initial upload scope.

## Findings

1. **Stale initialization owner can abort the currently attached multipart upload.** `initializeUploadSession` checks ownership once before the duplicate-abort loop. If the lease expires and another initializer attaches one of the listed uploads while an abort is pending, the old loop continues aborting its stale list. Attachment itself is guarded, but storage deletion is not. Renew ownership and guard each destructive side effect; reconcile the current attachment and in-flight old operations before aborting duplicates.
2. **A failed batch leaves sibling PUTs running after the controller returns.** `Promise.all` rejects on the first PUT/receipt failure, while other requests retain the caller's still-live signal. The UI considers the operation finished and permits a retry, which starts two more PUTs. Cancel sibling requests and await their settlement before exposing completion/failure of the operation. The two-PUT limit must hold across retries as well as the happy path.
3. **Whitespace in a title breaks reuse of the persisted request key.** The controller stores `title.trim()` but compares the draft against the untrimmed title on a later call. Retrying the same file and title such as ` Demo ` generates a different key and a second admission/reservation. Normalize once before both matching and persistence; test repetition after a lost creation response.

## Independent verification

- `npm run test --workspace packages/db`: 7 passed.
- `npm run test --workspace packages/storage`: 1 passed against real SeaweedFS.
- `npm run test --workspace packages/core`: 2 passed.
- `npm run test --workspace apps/api`: 9 passed.
- `npm run test --workspace apps/web`: 3 passed.
- `npm run lint`, `npm run typecheck`, `npm run build`: exit 0.
- `git diff --check` and `git diff --cached --check`: exit 0.

Tests were run with approved runtime access for Node child processes and local PostgreSQL/storage. Existing passing tests do not exercise the three failure cases above.

Additional review harnesses ran as PowerShell here-strings piped to `node --import tsx --input-type=module`; the ownership harness also loaded `.env` without printing its contents.

### Ownership harness

Used the existing isolated-PostgreSQL helper, fresh migrations and one admitted test session. A storage stub returned three multipart IDs in age order. During the first recorded duplicate abort, the harness expired the old lease, acquired a replacement initialization claim and attached the last listed upload. The old initializer then recorded another abort against that newly attached upload:

```text
CURRENT_ATTACHED_UPLOAD new-owner-upload
ABORTED_BY_OLD_OWNER ["duplicate","new-owner-upload"]
ACTIVE_UPLOAD_ABORTED_BY_STALE_OWNER true
REVIEW_SCHEMA_DISPOSED
```

The schema was disposed in `finally`. This proves the DB ownership/control-flow gap; the stub did not abort any real storage upload and is not evidence of storage-side fencing or cancellation behavior.

### Controller harness

Used a 33 MiB in-memory File, fixed digest, in-memory draft persistence and stubbed API/PUT calls. One PUT was held pending while the other part's receipt failed. After the upload promise rejected, a second call used the identical file and title ` Demo `. A deferred PUT made concurrent calls observable:

```text
PUTS_STILL_ACTIVE_AFTER_FAILURE 1
PEAK_PUTS_AFTER_RETRY 3
DISTINCT_KEYS_SAME_INPUT 2
```

The held promise was then released. This is a controller check with no network calls, not a fresh Chrome/CORS test. The earlier implementer browser observations remain historical evidence; this review did not rerun Chrome.

## Learner explanation / Giải thích

Luồng bình thường đã qua các bài kiểm tra, nhưng khi lỗi hoặc đổi quyền xử lý thì vẫn có thể hủy nhầm upload đang dùng, gửi quá hai phần đồng thời hoặc tạo phiên trùng. Cần thêm kiểm thử hồi quy cho ba tình huống này, sửa trong phạm vi upload ban đầu và review lại trước khi tiếp tục resume/completion.

## Corrections and regression results

The three findings were reproduced with new tests before changing production code:

- `packages/core`: the stale initializer aborted `new-owner-upload` after a replacement owner attached it.
- `apps/web`: after one receipt failed, one sibling PUT remained active; a retry could overlap it. The same whitespace title also produced a second request key after a simulated lost create response.

Corrections:

1. Added a database-time lease renewal operation. Before each duplicate abort, the initializer renews its still-live ownership and reads the current attachment under a row lock. It stops and returns the current session if ownership/state changed, skips an already attached ID, and checks the conditional attach result before reporting initialization. Storage abort requests remain bounded to 30 seconds under a renewed 120-second lease; the database transaction ends before the storage call.
2. Each part batch now has a child abort signal. On the first PUT/receipt error, it cancels sibling PUT/receipt requests and waits for every request to settle before the upload promise rejects. A retry therefore cannot overlap a request from the failed batch.
3. The controller trims the title once, validates that normalized value, and uses it for draft matching and persistence. Retrying the same file/title after a lost response reuses the persisted request key.

Red/green verification:

| Check | Before fix | After fix |
|---|---:|---:|
| `npm run test --workspace apps/web` | 2 new regression tests failed: one active sibling remained; a different request key was generated. | 5/5 passed, including sibling settlement/retry concurrency and lost-response key reuse. |
| `npm run test --workspace packages/core` | New ownership regression failed: abort list included the replacement owner's attached upload. | 3/3 passed against real PostgreSQL; the storage behavior in the race test is deliberately stubbed to control the takeover point. |

The first core test invocation after adding the database helper could not load the new export because the workspace `dist` had not yet been built. `npm run build` generated the workspace output; this was a setup issue, not a behavioral test result. The passing rerun follows that build.

The fixes are ready for review confirmation. The real Chrome happy-path evidence above predates these corrections; this change did not rerun Chrome. Resume/reload, completion, worker recovery, and media behavior remain unimplemented and unverified. Do not start the next upload stage until the review is confirmed.

Final verification after the fixes:

- `npm run build`: passed.
- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm run test --workspace packages/storage`: 1/1 passed.
- `npm run test --workspace packages/db`: 7/7 passed.
- `npm run test --workspace packages/core`: 3/3 passed with real PostgreSQL; the takeover race uses a controlled storage stub.
- `npm run test --workspace apps/api`: 9/9 passed with real PostgreSQL and SeaweedFS.
- `npm run test --workspace apps/web`: 5/5 passed.
- `git diff --check` and `git diff --cached --check`: passed. No staging or commit was performed.

Chrome was not rerun after these fixes. The browser happy path was verified before review, while the changed cancellation/retry and takeover edges are covered by the new controller and PostgreSQL regression tests.

## Independent re-review confirmation

Date: 2026-12-02, Asia/Bangkok. Re-read the three fixes and their regression assertions. No new blocking finding was identified within the correction scope:

- Duplicate aborts now renew still-live ownership before each call, stop after replacement ownership/state changes and use the existing 30-second storage timeout under the renewed 120-second lease. The takeover regression verifies the replacement owner's upload is not subsequently aborted by the stale loop.
- A failed part batch aborts its child signal and awaits all sibling requests before rejecting, preserving the concurrency boundary across a subsequent retry.
- The same normalized title is used for validation, draft matching and request persistence; the lost-create-response regression asserts key reuse.

Fresh independent commands/results, with a successful workspace build before the integration suites:

| Command | Result |
|---|---|
| `npm run build` | Exit 0 |
| `npm run typecheck` | Exit 0 |
| `npm run lint` | Exit 0 |
| `npm run test --workspace packages/db` | 7 passed, 0 failed |
| `npm run test --workspace packages/storage` | 1 passed, 0 failed |
| `npm run test --workspace packages/core` | 3 passed, 0 failed |
| `npm run test --workspace apps/api` | 9 passed, 0 failed |
| `npm run test --workspace apps/web` | 5 passed, 0 failed |
| `git diff --check` and `git diff --cached --check` | Exit 0 |

Integration suites used approved runtime access and real local PostgreSQL/SeaweedFS with isolated test resources. The controlled takeover test uses real PostgreSQL and a storage stub; it does not prove storage-side fencing or termination of a request that outlives a lease. The reviewer did not rerun Chrome or the pre-fix code. Browser happy-path observations and earlier red-run results remain the previously recorded evidence.

The three findings are closed for these tested behaviors. Initial upload may proceed to the separately scoped resume task; completion/restart recovery and media processing remain unimplemented and unverified. No application code was edited, staged or committed in this re-review.
