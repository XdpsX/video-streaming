# Upload resume independent review

Date: 2026-12-03, Asia/Bangkok. Reviewed current changes without editing application code or the Git index. The initial review identified two corrections. Findings and reproductions below are historical; the independent re-review at the end confirms their resolution within this scope.

## Findings

1. **Lost creation response followed by reload can create another admission.** `App.tsx` loads the draft but initializes the title to an empty string. Reselecting a file substitutes the filename-derived title. If the persisted draft has a custom title and no session ID yet, there is no resume button; Start upload compares the changed title and generates a new request key. The original server-side admission may already exist and hold a reservation. Restore the saved creation payload/title and key as one recoverable draft; do not require the user to remember/retype the original title to rediscover it. Add a browser regression for reload after the initial POST response is lost before session ID persistence.
2. **Automatic retry resends a successfully stored part after a lost PUT response.** `putWithRetry` retries transport failures directly without consulting current storage parts. The browser regression avoids this branch by pausing before retry and then reloading. The resume path reconciles correctly, but an uninterrupted automatic retry still retransmits the stored part. Reconcile an ambiguous PUT against actual storage before retransmission; report a valid stored part's receipt and retry only if it is absent/invalid. Keep retry and cancellation bounded.

Both findings are P2. Completion/recovery remain gated until these resume cases are corrected and reviewed.

## Implementer correction status

Both findings now have regression fixes. The browser restores the draft title and request key, and matches identical reselected bytes by full SHA-256 rather than `File.lastModified`. Ambiguous PUT failures now settle sibling work and reconcile actual storage before any retry; valid stored parts are receipted without retransmission, and missing parts have a three-attempt bound. See [correction evidence and verification](upload-resume.md). The Chrome regression passes after the API creates a session and its response is dropped. These are implementer checks; independent re-review is still required, so completion and recovery remain gated.

## Independent checks

- `npm run build`, `npm run typecheck`, `npm run lint`: exit 0.
- `npm run test --workspace packages/db`: 7 passed.
- `npm run test --workspace packages/storage`: 1 passed.
- `npm run test --workspace packages/core`: 3 passed.
- `npm run test --workspace apps/api`: 9 passed.
- `npm run test --workspace apps/web`: 9 passed.
- `npm run test:upload-browser`: 1 passed in real Chrome (22.6-second test, 26.8 seconds total).
- `git diff --check` and `git diff --cached --check`: exit 0, with existing CRLF normalization warnings.

Tests used approved local runtime access. PostgreSQL/SeaweedFS integration suites used their scoped resources; browser cleanup was reviewed before execution. The passing browser check verifies reload/reselection, missing-part upload, wrong-file rejection, a lost part response followed by pause/reload, and recovery after an injected 403. It does not demonstrate avoiding retransmission during uninterrupted automatic retry.

## Additional reproductions

Controller harness: in-memory 1,024-byte File and draft, fixed digest and stubbed storage/API. The first PUT stores the part but throws a lost-response error; the next list would reveal it. The controller instead retries PUT immediately:

```text
PUTS_FOR_ONE_PART_AFTER_LOST_RESPONSE 2
STORAGE_LIST_READS 1
```

This is a deterministic controller check, not real storage evidence.

Chrome draft-recovery harness: launched a separate Vite helper on loopback port 5175 and a clean Chrome context, seeded a saved request key/payload with title `My original title` and no session ID, then selected identical `clip.mp4` bytes with the same saved modification time and SHA-256. Intercepted the creation POST before it reached the API, recording only key equality:

```text
RESTORED_TITLE clip
REUSED_PERSISTED_KEY false
```

The interceptor returned a deliberate 503 to stop before admission; no application DB/storage resource was created. The Chrome context/browser and helper were closed in `finally`. An earlier attempt to reuse the browser suite's Vite at port 5173 failed with `ERR_CONNECTION_REFUSED` because that suite had already shut its server down; this was a harness setup failure, followed by the successful dedicated-server reproduction above.

## Learner explanation

Luồng reload/resume chính đã hoạt động và qua Chrome thật. Còn hai tình huống mất phản hồi: mất phản hồi tạo session có thể làm tạo phiên trùng sau reload, còn mất phản hồi PUT có thể khiến gửi lại part đã lưu. Cần sửa hai nhánh này rồi review lại; chưa mở sang completion hoặc xử lý video.

## Independent re-review confirmation

Date: 2026-12-03, Asia/Bangkok. Re-read the title/draft initialization, matching rules and part retry orchestration, including new controller and Chrome regressions. No new blocking finding was identified within these corrections.

- The UI restores the saved title. Request matching no longer depends on `File.lastModified`; matching still requires the same creation payload and full-file SHA-256. The Chrome regression drops a real successful creation response, reloads/reselects identical bytes with a changed modification time, and verifies the original key and session are reused.
- On an ambiguous PUT/receipt failure, the controller cancels and settles sibling requests, reads actual parts again and retransmits only absent/invalid parts. Retries remain bounded to three PUT attempts. The reviewer's earlier lost-response controller harness now reports one PUT and two part-list reads, without retransmission.

Fresh independent verification:

| Command | Result |
|---|---|
| `npm run build` | Exit 0 |
| `npm run typecheck` | Exit 0 |
| `npm run lint` | Exit 0 |
| `npm run test --workspace packages/db` | 7 passed |
| `npm run test --workspace packages/storage` | 1 passed |
| `npm run test --workspace packages/core` | 3 passed |
| `npm run test --workspace apps/api` | 9 passed |
| `npm run test --workspace apps/web` | 11 passed |
| `npm run test:upload-browser` | 2 passed in real Chrome; 29.4 seconds total |
| `git diff --check` and `git diff --cached --check` | Exit 0; existing CRLF normalization warnings |

The separate controller harness used stub dependencies and no network:

```text
PUTS_FOR_ONE_PART_AFTER_LOST_RESPONSE 1
STORAGE_LIST_READS 2
```

PostgreSQL/SeaweedFS suites and Chrome ran with approved runtime access. Uninterrupted ambiguous-PUT retry is verified by the controller regression and this harness; the first Chrome scenario still exercises lost PUT response followed by pause/reload. The second Chrome scenario independently verifies lost creation-response recovery against the real API. No claim is made that every fault branch was exercised in Chrome, or that pre-fix regression tests were rerun in this re-review.

Both original findings are closed for the tested behaviors; resume is accepted for the recorded local configuration. Completion, source-object digest verification, worker recovery and job creation remain unimplemented and unverified. The next bounded task is completion and upload recovery under the existing design. No application code or Git index was changed during re-review.
