# Upload resume evidence

Date: 2026-12-03, Asia/Bangkok. This report records the first resume implementation and corrections for two independent-review findings. The re-review gate remains open. It does not cover upload completion, job creation, worker recovery or media processing.

## Environment and setup

- Node.js `v24.22.1`, npm `11.19.1`, Google Chrome `158.0.8127.89`, Playwright Test `1.65.0`.
- PostgreSQL `18.6` and SeaweedFS `4.55` were reachable through the configured local API/storage endpoints. API readiness returned `200` with PostgreSQL ready.
- The browser test starts Vite on loopback port `5173` and uses the already running API on `127.0.0.1:3000`, SeaweedFS on the configured browser endpoint and `DB_HOST_URL` for scoped cleanup. It creates a 50,500,000-byte four-part fixture in memory and removes only its own session, receipts, reservation, video and multipart upload after the test.
- Playwright is pinned to `@playwright/test` `1.65.0` in the root development dependencies and lockfile. Chrome must already be installed; the test uses its `chrome` channel and downloads no browser binaries.

## Behavior implemented

- A saved session can be resumed after reload by selecting the same file and choosing **Resume saved upload**. The browser recomputes full-file SHA-256 before calling the session/parts endpoints or sending any storage bytes. A mismatch, including a different file with the same name and size, stops before storage access.
- Resume reads session state and actual storage parts, reconciles valid current part ETags/sizes into PostgreSQL, then uploads only absent parts. The receipt repair is guarded by a row lock and a live `UPLOADING` state check. It does not extend session expiration.
- A storage `403` causes one fresh URL request for that part; requests remain bounded to two concurrent PUTs. A paused operation cancels in-flight work; resuming recalculates identity and lists storage parts again.
- A `COMPLETING` session is polled without issuing URLs or receipts. An expired session fails at the server-checked parts read and is never revived.
- If the initial create response is lost before saving a session ID, the app restores the saved title and reuses the same idempotency key after reload. Draft matching uses filename, size, title and full SHA-256; `File.lastModified` is metadata because the browser can assign a new timestamp when identical bytes are reselected.
- For ambiguous part PUT failures, the controller cancels/settles sibling requests and calls GET parts before retrying. A valid part found in actual storage is reconciled and its receipt reported without another PUT. An absent/invalid part can be retried with bounded backoff, at most three batch attempts.

## Regression evidence

The new API assertion was run before enabling part receipt reconciliation. After a test replaced an uploaded part, GET parts still returned the current storage ETag with `confirmed: false`, because PostgreSQL retained the old receipt. The test failed exactly at that assertion. With `reconcileUploadPartReceipts` enabled, GET parts updates the stale row to the current storage ETag; the same real-service test passed and the repeated receipt then returned `200`.

The first Chrome harness run timed out while waiting for the Pause button: a fast local upload had completed before the test observed the intermediate state. The harness was made deterministic by sending part 3 to SeaweedFS and dropping its successful response, while holding part 4 until Pause. An intermediate run correctly found that no part needed resending after the lost response, but its assertion incorrectly required at least one resumed PUT. The fixture was expanded to four parts, leaving part 4 genuinely missing. On resume, storage reconciliation finds part 3 despite the lost response and the browser sends only missing part 4. The first attempt to exercise this with parts 1 and 2 stalled because failure cancels sibling PUTs; moving the lost-response case to the second two-part batch keeps the check aligned with that cancellation behavior. The resulting Chrome run passed.

## Independent-review corrections and regression evidence

The review report identified two P2 issues: custom-title/key loss after a lost create response and immediate retransmission after an ambiguous successful PUT. Both were first reproduced by the reviewer and then covered by regressions. The controller tests verify that an ambiguous PUT is reconciled before retry, records the discovered receipt, and performs no extra PUT; a separate absent-part case verifies at most three PUT attempts. In Chrome, the test allows the real API to create a PostgreSQL session, drops the successful POST response at the browser boundary, reloads, reselects identical bytes, and verifies the restored title, same idempotency key and original `session_id` through API replay. Chrome assigns a new `File.lastModified` on reselection in this environment; the SHA-256 and other identity fields remain equal, so timestamp is no longer used to reject the saved draft.

One complete browser-suite attempt returned `503` on create because four incomplete sessions from earlier interrupted test runs still held local capacity reservations. Their IDs, titles, filenames and `UPLOADING` states were inspected; only those four exact test fixtures and their multipart uploads, receipts, idempotency rows, reservations and videos were removed. The browser suite was rerun against the same local services and passed both tests. This cleanup was scoped to test-owned data and did not delete volumes or unrelated sessions.

## Verification

| Command | Result |
|---|---|
| `npm run test --workspace packages/db` | Pass, 7/7; real PostgreSQL isolated schemas. |
| `npm run test --workspace packages/storage` | Pass, 1/1; real SeaweedFS multipart behavior. |
| `npm run test --workspace packages/core` | Pass, 3/3; real PostgreSQL and SeaweedFS. |
| `npm run test --workspace apps/api` | Pass, 9/9; real PostgreSQL/SeaweedFS, including stale receipt reconciliation and expired session guards. |
| `npm run test --workspace apps/web` | Pass, 11/11; includes ambiguous-PUT storage reconciliation and a three-attempt bound. |
| `npm run test:upload-browser` | Pass, 2/2 in real Chrome; test 1 used a 50,500,000-byte fixture and verified reload/resume sends only missing part 4, does not resend confirmed parts or part 3 with a lost successful PUT response, rejects different same-name/same-size bytes before storage PUT, and recovers after injected `403 RequestExpired`. Test 2 verified lost create-response recovery with saved title/key and same original session. Final suite: 33.6 seconds. After adding an explicit assertion that `File.lastModified` changes on reselection, the focused Chrome test passed 1/1 again. |
| `npm run typecheck` | Pass, exit 0 after the corrections. |
| `npm run lint` | Pass, exit 0 after the corrections. |
| `npm run build` | Pass, exit 0; TypeScript workspaces and Vite assets built after the corrections. |

The first test invocation inside the restricted shell stopped before running tests with `spawn EPERM`; rerunning through the approved local runtime succeeded. The first lint run found a missing error cause and missing ESLint project-service entries for the new Playwright files; both were corrected before the passing lint run.

## Limits and next work

- The browser test injects a `403 RequestExpired` response for part 1 at the browser request boundary, then allows the newly signed retry to reach SeaweedFS. It separately loses the response after a successful part 3 PUT. This verifies client URL refresh and storage reconciliation behavior but does not test SeaweedFS's own expired-signature response in this flow.
- Resume verifies current multipart part ETags and byte sizes, not SHA-256 of individual parts. The source object cannot be assembled and compared to a whole-file digest until the completion stage.
- The test covers one Chrome/SeaweedFS/PostgreSQL local configuration. It does not test API/worker restart, completion, recovery after storage completion, or resource/RAM benchmarks.
- The two review findings have local regression evidence and await independent re-review. Do not start completion and worker recovery until this task's review gate is closed.

## Learner explanation / Giải thích

Khi mở lại trang, người dùng chọn lại file. Trình duyệt tính lại SHA-256; nếu nội dung khác thì dừng trước khi gửi byte. Nếu đúng, app khôi phục title và idempotency key đã lưu; timestamp file không được dùng thay cho nhận dạng nội dung. API đọc part đang có trong SeaweedFS và sửa receipt PostgreSQL cũ theo ETag/kích thước thực tế. Khi PUT mất phản hồi, client đối chiếu storage trước khi gửi lại để tránh truyền part đã lưu. Browser chỉ gửi part còn thiếu. URL bị từ chối thì xin chữ ký mới; session hết hạn không được kéo dài bằng thao tác đọc.

Reproduce after starting PostgreSQL, SeaweedFS and the API with the local runbook:

```powershell
npm run test:upload-browser
```
