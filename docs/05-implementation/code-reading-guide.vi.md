# Lần theo luồng upload

[English](code-reading-guide.md) · [Quy ước tổ chức code](../02-design/code-organization.vi.md) · [Runbook](runbook.md)

Tài liệu lần theo hai request từ giao diện: tạo/tiếp tục upload và hoàn tất upload. Browser gửi bytes video thẳng tới storage riêng tư bằng signed URL có thời hạn ngắn. API ghi trạng thái session và điều phối storage; API không chuyển tiếp toàn bộ file.

## Tạo session và gửi part

1. `apps/web/src/App.tsx` nhận file và gọi `start` trong `apps/web/src/upload/useUpload.ts`. Hook sở hữu trạng thái busy, progress, pause và abort khi component unmount.
2. Hook gọi `upload(file, title, signal, onProgress)` trong `apps/web/src/upload/controller.ts`. Hàm hash bytes đã chọn bằng Web Worker, dùng lại draft khớp hoặc tạo idempotency key, rồi lưu identity của request trước khi gọi API. Lưu trước giúp retry gửi lại cùng request nếu response tạo session bị mất.
3. `apps/web/src/upload/part-transfer.ts` yêu cầu API đối soát part đã lưu và cấp signed URL. Browser gửi tối đa hai PUT đồng thời thẳng tới storage. Sau đó browser báo ETag và kích thước về API. Khi lỗi có kết quả chưa rõ, code chờ các PUT sibling kết thúc, đọc lại storage rồi chỉ retry part còn thiếu.
4. `apps/api/src/routes/uploads.ts` kiểm tra input HTTP và gọi method có tên rõ trên upload service. `apps/api/src/main.ts` tạo service một lần bằng `createUploadRepository`, storage adapter và capacity adapter.
5. `packages/core/src/uploads.ts` triển khai `createUploadService`. Với session mới, service kiểm tra replay cùng key và dung lượng trống, ghi admission/reservation, claim lease khởi tạo rồi tạo hoặc tìm lại multipart upload. Lời gọi storage nằm ngoài transaction database. Operation token chặn initializer cũ attach đè owner mới sau khi lease hết hạn.
6. `packages/db/src/upload-repository.ts` chuyển operation core sang hàm database. Admission, reservation, đổi owner và các thay đổi trạng thái nguyên tử chạy trong PostgreSQL transaction ở DB layer. Route tạo HTTP response; core trả giá trị trung lập với transport.

API chỉ nhận JSON nhỏ và ETag, còn luồng bytes lớn đi trực tiếp từ browser tới storage. API không phải trung gian truyền media; storage tự kiểm tra signed request.

## Hoàn tất và xác minh

1. `useUpload.ts` gọi `completeUpload` trong `controller.ts`. Browser xác minh file đang chọn còn khớp SHA-256 đã lưu, kiểm tra receipt của các part, gửi request completion và poll session ở trạng thái `COMPLETING`.
2. Route gọi `uploads.complete(sessionId)`. `createUploadService` ghép completion service một lần với cùng repository và storage adapter. Service ghi completion intent trước khi gọi storage, sau đó claim lease sở hữu. Retry có thể phân biệt completion đã được yêu cầu với việc chưa bắt đầu.
3. `packages/core/src/uploads/completion.ts` đối chiếu part thực tế và gọi storage hoàn tất multipart ngoài transaction database. Nếu phản hồi storage không rõ đã thành công hay chưa, service đọc deterministic source object vì lần gọi storage có thể đã hoàn tất.
4. Core đọc stream object đã ghép để kiểm tra đúng kích thước và SHA-256 với identity upload đã lưu. Chỉ source đã xác minh mới được chuyển cho `finalizeCompletion`. DB adapter ghi atomically session completed, video queued, một job chưa attempt và chuyển reservation theo operation token đang sở hữu.
5. API trả trạng thái session đã lưu. `completionOutcome` chuyển state thành nội dung UI. `QUEUED` nghĩa là source đã xác minh và được nhận vào xử lý; chưa có nghĩa worker đã kiểm tra hoặc video phát được.

Database transaction chỉ bảo vệ trạng thái database. Lời gọi storage nằm ngoài transaction và có thể khôi phục bằng intent đã lưu, lease, deterministic object key và reconciliation.

## Giới hạn hiện tại

Core và API suite bao phủ upload/completion, gồm integration với PostgreSQL và storage đã cấu hình. Hai lượt Chrome cô lập trước đó đã qua upload/resume/completion, gồm kiểm tra identity source thực tế và job/reservation. Lượt chạy sau khi gia cố cleanup bị kẹt khi Playwright chọn fixture completion trong bộ nhớ, trước khi gọi API; fixture đã chuyển sang file tạm nhưng lần chạy tiếp theo không kết nối được PostgreSQL. Xem [bằng chứng completion](experiments/upload-completion.md#e2e-setup-cleanup-failure-path-hardening) và [tiến độ](progress.md). Worker processing, recovery tự động và playback chưa nằm trong luồng đã triển khai.
