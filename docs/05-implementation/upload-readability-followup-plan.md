# Kế hoạch làm rõ completion và đơn giản hóa progress

Tài liệu điều phối tạm, tiếp nối [plan refactor](readability-refactor-plan.md). Chỉ triển khai ba điểm readability đã review, không mở một đợt đổi kiến trúc mới. Tuân theo [AGENTS.md](../../AGENTS.md); không tạo thêm agent, stage, commit hoặc thay đổi Git index hiện có.

## Mục tiêu và giới hạn

Người học đọc completion sẽ hiểu vì sao mỗi nhánh dừng, đọc transaction sẽ thấy những thay đổi phải thành công cùng nhau, và đọc progress không phải đi qua helper chỉ tạo object.

Nguồn đối chiếu: [quy ước code](../02-design/code-organization.vi.md), [dữ liệu/trạng thái](../02-design/data-and-states.vi.md), [hướng dẫn đọc code](code-reading-guide.vi.md), [bằng chứng refactor](experiments/readability-refactor.md) và [tiến độ](progress.md).

Giữ nguyên API, chữ ký hàm công khai, validation, transaction, ownership, cancellation, retry và trạng thái trả về. Không đổi stack, thêm dependency, gộp SQL vào core, thêm interface/factory hoặc viết lại hàm chỉ để giảm số dòng.

Hai ca browser test về completion hash timeout và create trả 503 vẫn được ghi trong báo cáo. Chúng chưa xác định nguyên nhân và không thuộc phần sửa này. Không đánh dấu chúng đã giải quyết hoặc nghiệm thu completion sau khi làm xong plan.

## 1. Giải thích các nhánh dừng trong completion

**File:** `packages/core/src/uploads/completion.ts`.
**Hàm:** `reconcileClaim`; đối chiếu các guard DB mà nó gọi để comment đúng ý nghĩa.

- [x] Đọc lại từng nhánh `return` và khối xử lý lỗi: thiếu part, không đối soát được dưới token hiện tại, chưa thấy assembled source sau lời gọi không rõ kết quả, finalize trả false và lỗi tạm thời.
- [x] Thêm comment ngắn trước các nhánh mà lý do dừng chưa thể hiện qua code. Giải thích khi nào trả quyền upload, khi nào không còn quyền ghi, và khi nào giữ intent để lần đối soát sau kiểm tra tiếp.
- [x] Với nhánh identity mismatch, giải thích chỉ báo lỗi terminal sau khi owner hiện tại ghi FAILED thành công; không mô tả mất quyền là xác minh thành công.
- [x] Kiểm tra comment không hứa automatic recovery đã được triển khai. `return` ở helper không luôn có nghĩa session COMPLETED hoặc luôn còn COMPLETING; caller đọc lại state từ DB.

**Đạt khi:** Nhìn từng điểm dừng biết được lý do và phần việc còn lại, không cần thêm result enum, helper hoặc sửa control flow. Không thay đổi cách phân loại lỗi hay nguyên nhân abort.

## 2. Chú thích ba nhóm thao tác trong transaction

**File:** `packages/db/src/upload-completion.ts`.
**Hàm:** `finalizeUploadCompletion`.

- [x] Thêm comment trước nhóm khóa/kiểm tra session, ownership, source evidence, video và reservation: chỉ owner hợp lệ được chuyển upload sang queued job.
- [x] Thêm comment trước nhóm tạo job, cập nhật session/video và chuyển reservation: đây là các thay đổi cùng một transaction; không được để job tồn tại mà reservation vẫn thuộc session.
- [x] Thêm comment trước kiểm tra số row cập nhật: nếu bất kỳ invariant nào không giữ, throw để rollback toàn bộ các thay đổi trong transaction.
- [x] Giữ nguyên truy vấn, thứ tự khóa, điều kiện lease/token, transaction connection và kiểm tra size/digest. Không tách các lệnh ghi thành nhiều hàm mở transaction riêng.

**Đạt khi:** Người đọc thấy ranh giới “kiểm tra quyền → cập nhật nguyên tử → kiểm tra để commit hoặc rollback”. Comment nói về metadata/source evidence, không nói transaction này ghi bytes của video vào PostgreSQL.

## 3. Bỏ helper progress không có trách nhiệm riêng

**File:** `apps/web/src/upload/part-transfer.ts`.
**Hàm:** `progressSnapshot`, `reportTransferProgress`.

- [x] Tìm toàn bộ caller của `progressSnapshot`; tại thời điểm review nó chỉ được gọi từ `reportTransferProgress`. Nếu source đã thay đổi, kiểm tra lại trước khi xóa.
- [x] Trong `reportTransferProgress`, gọi trực tiếp `onProgress({ phase: 'uploading', completedBytes, totalBytes: file.size, detail })`.
- [x] Xóa `progressSnapshot`. Giữ nguyên `reportTransferProgress` và các caller, tên field, giá trị progress và thời điểm phát callback.

**Đạt khi:** Có một helper báo tiến độ, không còn bước trung gian chỉ tạo object. Không chạm scheduling, heartbeat, PUT, settle hoặc reconciliation.

## 4. Kiểm tra và bàn giao

- [x] Review diff: hai file completion chỉ thêm comment; part transfer chỉ bỏ helper và đưa object vào nơi gọi. Không lẫn thay đổi hành vi hoặc nội dung không liên quan.
- [x] Chạy `npm run test --workspace apps/web` để kiểm tra phần progress/transfer cùng các regression hiện có. Không thêm test chỉ khẳng định helper đã bị xóa.
- [x] Chạy `npm run typecheck`, `npm run lint`, `git diff --check`; kiểm tra exit code từng lệnh. Comment-only không cần chạy lại suite DB/core hoặc browser. Chỉ mở rộng kiểm tra nếu có thay đổi logic thật hoặc lỗi mới.
- [x] Ghi kết quả thực tế và giới hạn vào cuối `experiments/readability-refactor.md`. Nếu cập nhật progress, chỉ ghi phần readability đã kiểm tra; giữ nguyên trạng thái nghiệm thu completion và hai ca browser còn mở.
- [x] Đọc lại từ `uploads.complete(sessionId)` đến transaction finalization để xác nhận comment khớp code, các nhánh dừng rõ hơn và không tăng số tầng. Dừng để review, không tự commit.

Đây là plan, không phải bằng chứng đã sửa hoặc test đã pass. File tạm không mặc nhiên cần commit; các giải thích hữu ích cuối cùng phải nằm tại code và bằng chứng kiểm chứng.
