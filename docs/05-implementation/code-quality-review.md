# Review chất lượng code và hướng dẫn chỉnh sửa

> Tài liệu điều phối **tạm thời** cho phiên thực hiện tiếp theo. Không tự động stage/commit file này. Sau khi sửa xong, chuyển finding/kết quả có giá trị vào evidence, giữ quy ước trong design rồi mới cân nhắc xóa và sửa link trỏ tới đây.
>
> Người thực hiện: Luna trong phiên riêng theo lựa chọn của người dùng. Làm tuần tự, dùng `superpowers:executing-plans` nếu có; không tự spawn thêm agent, stage hoặc commit. Quy trình chính: [AGENTS.md](../../AGENTS.md).

**Mục tiêu:** sửa các điểm mất type safety, phân loại lỗi và khó đọc đã quan sát; chuẩn hóa trách nhiệm layer mà vẫn giữ hành vi upload/resume đã được kiểm chứng.

**Thiết kế:** [Code organization EN](../02-design/code-organization.md), [VI](../02-design/code-organization.vi.md), [system design](../02-design/system-design.md), [data/state](../02-design/data-and-states.md), [API contract](../02-design/api-contract.md). Các lựa chọn, SOLID, pattern và nguồn open source nằm trong design; không chỉ tồn tại ở file tạm này.

**Công nghệ:** Node.js + TypeScript + Express, React/Vite, Knex/PostgreSQL, SeaweedFS S3. Không đổi framework/DBMS, không thêm broker/DI container/state-machine framework.

## Trạng thái review và giới hạn

Review tĩnh ngày 2026-12-03, bao phủ source upload web/API/core/DB/storage, cấu hình và test liên quan. Có đối chiếu độc lập ba nhận xét storage/error/UI. Không phải audit toàn bộ chức năng hoặc benchmark. Các finding dưới đây chưa được sửa trong phiên viết tài liệu.

Hai lần thử xác minh ở phiên review trước:

- `npm run typecheck`: exit 1, `'tsc' is not recognized as an internal or external command`.
- Harness Node import `tsx` để kiểm tra middleware: exit 1, `ERR_MODULE_NOT_FOUND` cho `node_modules/tsx/index.js`.

Đó là lỗi môi trường/dependency, chưa phải failing behavioral check của ứng dụng. Không cài dependency hoặc suy diễn đã chạy test thành công. Khi tiếp tục, kiểm tra môi trường hiện tại và runbook; dùng `npm ci` với lockfile hiện có nếu cần và được môi trường cho phép. Không đổi version/lockfile để chữa lỗi thiếu công cụ.

Bằng chứng upload/resume trước đó: [resume review](experiments/upload-resume-review.md), [resume experiment](experiments/upload-resume.md). Kết quả lịch sử không thay cho lần chạy sau refactor.

## Finding đã ghi nhận

### Ưu tiên vừa: helper S3 bỏ qua kiểm tra kiểu SDK

**Vị trí:** `packages/storage/src/multipart.ts`, `send<T>` khoảng dòng 68–69 và các response shape viết tay.

`command: unknown` được ép `as never`, response ép thành `T` do caller chọn. Compiler không bảo đảm command và response tương ứng. Dùng `client.send` trực tiếp với inference của SDK, dùng chung timeout options; hoặc helper giữ đầy đủ quan hệ command/output. Không thay bằng cast tổng quát khác.

**Nhận khi:** build/typecheck giữ inference; một kiểm tra compile-time nhỏ phát hiện field output/command không tương thích; integration storage vẫn qua. Giữ pagination, endpoint nội bộ/browser, timeout và stream.

### Ưu tiên vừa: mọi TypeError bị đổi thành HTTP 400

**Vị trí:** `apps/api/src/middleware/problems.ts`, nhánh `shape` khoảng dòng 25; `packages/db/src/index.ts` có validation đang throw `TypeError`.

Một lỗi lập trình ngoài dự kiến có thể bị báo là lỗi người dùng và lộ message nội bộ. Không chỉ xóa nhánh rồi khiến validation DB chuyển thành 500. Dùng lỗi validation/domain rõ, map đúng nơi; nhận diện lỗi body-parser cụ thể. Bảo toàn mã lỗi/status đã công bố.

**Nhận khi:** test chứng minh `TypeError` bất ngờ → 500 với detail chung, JSON sai → 400, body quá lớn → 413, dữ liệu không hợp lệ → 400/413 theo contract, lỗi capacity/idempotency/state giữ mã hiện có. Chỉ ghi log phía server, không đưa signed URL/credential vào log.

### Ưu tiên vừa: controller upload gộp nhiều trách nhiệm

**Vị trí:** `apps/web/src/upload/controller.ts`, `transferParts` khoảng dòng 79–160.

Gộp reconciliation, report receipt, hai PUT đồng thời, retry/backoff, heartbeat và progress; logic lọc part đúng size lặp ở đầu và sau lỗi. Tách các thao tác có tên, giữ controller làm orchestration. Không thêm generic retry wrapper có thể gửi lại mutation mù.

**Nhận khi:** vẫn tối đa hai PUT đang chạy; hủy/chờ sibling trước đọc storage và retry; PUT đã thành công nhưng mất response không truyền lại; part thiếu retry tối đa ba lần; sai file không PUT; pause/abort dừng việc mới; timer/listener dọn đủ. Không dùng số dòng làm tiêu chí tách.

### Ưu tiên thấp: vòng đời Start/Resume lặp trong React

**Vị trí:** `apps/web/src/App.tsx`, `submit`/`resume` khoảng dòng 24–64, nút đang đọc `active.current`.

Hai action lặp tạo abort controller, progress, xử lý lỗi, đọc draft và cleanup. Tách `useUpload` hoặc runner nhỏ; hook quản lý state React tường minh và abort khi unmount, không kéo multipart vào hook. Ref có thể giữ handle, nhưng ref thay đổi không tự render.

**Nhận khi:** busy/Pause/Resume hiển thị đúng khi bắt đầu, thành công, lỗi, hủy; không cho thao tác chồng nhau; unmount hủy tác vụ; title/request key sau reload vẫn giữ. Test hành vi UI bằng browser phù hợp thay vì chỉ kiểm tra implementation của hook.

### Ưu tiên vừa: test nằm ngoài typecheck, fixture đã lệch interface

**Vị trí:** `apps/web/test/upload-controller.test.ts` còn nhiều override `clearDraft`; `UploadControllerDependencies` không còn trường này. `apps/web/tsconfig*.json` include `src`; root typecheck chưa bao phủ test.

Thêm cấu hình `noEmit` kiểm tra test (và test TypeScript ở workspace khác nếu cùng thiếu), script root chạy cùng source typecheck. Loại fixture field lỗi thời; dùng dependency interface và helper fixture có kiểu. Không mở rộng interface sản phẩm để hợp thức hóa một fixture thừa; không tắt strict, không dùng `as never` để né lỗi mới lộ ra. TS runtime transpilation và ESLint không thay compiler check.

**Nhận khi:** source + test đều được compiler kiểm tra; field dependency không tồn tại bị phát hiện; test không emit vào production; các behavioral test hiện có vẫn giữ assertion có ý nghĩa.

### Quan sát bổ sung về ranh giới backend

Route `apps/api/src/routes/uploads.ts` đang gọi `findUploadAdmission` và quyết định free-space threshold. `core` phụ thuộc concrete DB và chứa `UploadApiError` với status HTTP. Cấu trúc đã có layer nhưng chưa đạt đầy đủ DIP/transport independence.

Không giấu vấn đề bằng đổi tên thư mục. Chuyển intake/replay/headroom policy vào application operation, truyền capacity probe qua port; giữ replay không bị từ chối chỉ vì hiện thiếu headroom. Thêm persistence port nhỏ do application sở hữu, với thao tác nguyên tử, rồi wiring adapter tại bootstrap. Chuyển mapping HTTP về API trong một phần việc riêng có kiểm chứng bên dưới.

## Giới hạn chung và trọng tâm review

- Giữ API/worker hai process, một runner, năm waiting reservation; chưa implement completion/job/recovery chỉ vì đang refactor. Ba lần thử PUT trong controller khác giới hạn ba execution attempt của job; không gom chung cấu hình vì trùng số.
- Giữ SHA-256 toàn file, part 16 MiB, tối đa 500,000,000 byte, headroom 10 GiB, hai PUT; không sửa migration lịch sử để gom constant.
- Giữ idempotency payload/title, không dùng `lastModified` xác định nội dung; GET không gia hạn; lease/ownership và transaction phải giữ semantics cũ.
- Cần đặc biệt kiểm tra response bị mất nhưng storage/DB đã thành công; sibling chậm sau lỗi; cancel/unmount giữa hashing và PUT; lỗi validation so với programming error; replay khi capacity/storage-headroom thay đổi.
- Existing Git index có nhiều thay đổi đã stage từ trước. Bắt đầu bằng `git status --short`, `git diff`, `git diff --cached`; bảo toàn index, không stage/unstage thay người dùng.

## Phần thực hiện đầu tiên: type safety và orchestration dễ đọc

Đây là deliverable đầu tiên. Không gộp thay đổi contract repository/backend lớn vào cùng phần này.

1. [ ] Đọc nguồn thiết kế/evidence và kiểm tra baseline; xác nhận dependency/toolchain hoạt động. Chạy baseline build/typecheck/test liên quan, ghi rõ failure có sẵn.
2. [ ] Thêm `apps/web/tsconfig.test.json` và cấu hình test tương ứng nơi thiếu; root script kiểm tra test với `noEmit`. Loại override `clearDraft` lỗi thời và các cast né type trong fixture đã chạm tới. Chạy compiler riêng để xác nhận phát hiện fixture sai, rồi sửa đến khi qua.
3. [ ] Sửa helper storage giữ SDK inference. Chạy compile-time check và `npm run test --workspace packages/storage` với storage thật.
4. [ ] Thêm test phân loại lỗi trước khi sửa: unexpected TypeError 500, malformed JSON 400, body limit 413 và validation hiện có. Sửa typed validation/error mapping; chạy API/database suite bị ảnh hưởng. Không đổi HTTP schema/hành vi công khai ngoài sửa lỗi phân loại bất ngờ.
5. [ ] Extract reconciliation vào `apps/web/src/upload/part-transfer.ts` hoặc helper cùng feature, có interface dữ liệu rõ; tách vòng đời heartbeat vào `apps/web/src/upload/heartbeat.ts` nếu giảm state chia sẻ thực sự. `controller.ts` tiếp tục export `createUploadController(...).upload/resume` để giữ caller ổn định. Giữ các test retry/cancellation/idempotency hiện có.
6. [ ] Tạo `apps/web/src/upload/useUpload.ts`, chuyển lifecycle React vào hook, `App.tsx` tập trung render. Hook trả state và action có tên (`start`, `resume`, `pause`) với busy state tường minh; controller không import React. Thêm browser check cho busy/Pause/cancel/unmount phù hợp cùng framework test hiện có.
7. [ ] Chạy các check bên dưới, review diff theo convention, ghi evidence trong `experiments/code-quality.md`, cập nhật progress. Dừng cho review độc lập trước khi mở phần backend tiếp theo.

## Backend application và adapter boundary

Phần chuyển ranh giới upload đã được triển khai ngày 2026-12-03; xem [bằng chứng backend](experiments/code-quality.md#backend-application-and-adapter-boundary). Các mục dưới đây mô tả kết quả và giới hạn đã thực hiện, không còn là việc chưa bắt đầu. Chờ review độc lập trước khi tiếp tục completion/recovery.

- `packages/core/src/uploads/contracts.ts` và `errors.ts` sở hữu record/state/domain failure/ports. `UploadRepository` giữ các thao tác nguyên tử hiện tại; `StorageCapacity.availableBytes(): Promise<number>` chỉ đo, core quyết định threshold/replay. Storage port không lộ SDK/Knex.
- `packages/db/src/upload-repository.ts` ghép các DB operation hiện có thành adapter; SQL/transaction/ownership không đổi. Storage đáp ứng port bằng structural typing; core không import concrete DB/storage.
- API bootstrap nối repository, storage và capacity. Route gọi core; HTTP status/Problem mapping ở API. Worker wiring chưa cần vì worker chưa tiêu thụ upload application.
- API response/status/code, idempotency và state semantics được giữ qua integration tests. Replay không phụ thuộc lần đọc headroom mới; admission mới bị chặn khi probe lỗi/thiếu dung lượng. Health/readiness vẫn probe DB trực tiếp như kiểm tra hạ tầng.
- `npm run typecheck`, `npm run lint`, `npm run build` và integration suites của DB (7), core (5), API (11) đều đạt; xem [bằng chứng backend](experiments/code-quality.md#backend-application-and-adapter-boundary). Đây chưa phải independent review, chưa xác minh Chrome trong lượt này, và không bao gồm completion/recovery.

## Lệnh xác minh và bàn giao

Theo [runbook](runbook.md), cần PostgreSQL/SeaweedFS và API cho kiểm tra tương ứng. Build trước các suite dùng workspace `dist`. Lệnh sau là **cần chạy**, chưa phải kết quả thành công:

```powershell
npm run build
npm run typecheck
# Chạy thêm script kiểm tra test mới nếu chưa được tích hợp vào typecheck.
npm run lint
npm run test --workspace packages/db
npm run test --workspace packages/storage
npm run test --workspace packages/core
npm run test --workspace apps/api
npm run test --workspace apps/web
npm run test:upload-browser
git diff --check
git diff --cached --check
```

Ghi exit code, số test thực tế, failure/setup error, test bị chặn/chưa chạy và giới hạn; không mặc định giữ nguyên số test lịch sử. Test mới tập trung hành vi/contract thay vì snapshot tên hàm/hình dạng file. Không cần app test cho chỉnh prose đơn thuần.

**Kiểm tra phiên viết tài liệu:** script Node đọc tám Markdown file đã chạm, kiểm tra 157 link local không có đường dẫn thiếu, không có ký tự replacement và code fence cân bằng. `git diff --check` và `git diff --cached --check` exit 0; có cảnh báo chuẩn hóa CRLF/LF. Không render Mermaid hoặc chạy lại ứng dụng; các check này chỉ xác minh cấu trúc tài liệu. Không sửa source, dependency, lockfile hoặc Git index.

Giữ hướng dẫn lâu dài EN/VI và diagram nhất quán. Không báo “đã áp dụng SOLID” chỉ vì đổi tên; báo cụ thể caller nào độc lập HTTP/SDK/Knex, contract nào kiểm tra bằng compiler và hành vi nào đã qua runtime. Chỉ hoàn tất khi finding đã được xử lý hoặc có lý do giữ lại rõ ràng, evidence được review, có một bước tiếp theo rõ.

## First deliverable implementation status

Browser findings and both backend boundary findings have passed independent re-review within the current upload scope. HTTP session presentation now belongs to API; core returns typed application data; workspace/test dependency cycles are removed and initialization/ownership regressions retained. See [independent backend confirmation and limits](experiments/code-quality.md#independent-confirmation-of-backend-boundary-corrections) and [browser confirmation](experiments/code-quality.md#independent-confirmation-of-browser-review-fixes). The next feature is completion/recovery under the existing upload plan, not implemented by this review. This does not authorize staging/commits or establish complete codebase maintainability. Retire this temporary handoff only after retaining useful evidence and repairing incoming links.
