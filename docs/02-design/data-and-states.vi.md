# Thiết kế dữ liệu và trạng thái

**Trạng thái:** mô hình logic đã có schema vật lý PostgreSQL/Knex tại `packages/db/migrations/001_initial_schema.mjs`. M1 đã kiểm chứng tính idempotent khi tạo session, giới hạn năm reservation chờ và một execution slot trên PostgreSQL 18.6; HTTP route và các chuyển trạng thái về sau chưa triển khai. Xem [bằng chứng M1](../05-implementation/experiments/m1-database.md).

[Thiết kế tổng thể](system-design.vi.md) · [Nhật ký quyết định](../04-decisions/technical-decisions.vi.md) · [Bản tiếng Anh](data-and-states.md).

Các thao tác browser/API tương ứng được mô tả trong [hợp đồng API](api-contract.vi.md).

## 1. Ví dụ xuyên suốt

Người dùng upload `chuyen-di.mp4`. Hệ thống tạo video `V1`, phiên upload `U1`, rồi job `J1`. Worker chạy lần đầu `A1`, bị dừng; lần thứ hai `A2` thành công. Người xem vẫn thấy một video V1; chỉ output A2 được công bố. A1 được giữ đủ thông tin để điều tra và dọn dữ liệu dở dang.

Đó là lý do tách video, phiên upload, job và attempt thay vì dùng một bản ghi duy nhất cho mọi việc. Các nhóm bên dưới không bắt buộc là bảng riêng hoặc database riêng; ánh xạ vật lý sẽ theo quyết định công nghệ.

## 2. Những nhóm bản ghi cần giữ

| Nhóm | Trường logic đề xuất | Vai trò |
|---|---|---|
| Video | `video_id`, `title`, `state`, `source_key`, `processing_version`, `published_attempt_id`, `published_manifest_key`, `error_code`, `created_at`, `updated_at`, `revision` | Trạng thái tổng thể và con trỏ đến kết quả được phép xem |
| Upload session | `session_id`, `video_id`, `state`, `create_request_key`, `storage_upload_id`, `source_key`, `declared_size`, `part_size`, `file_identity`, `last_activity_at`, `expires_at`, `operation_token`, `operation_lease_until`, `revision` | Tìm lại upload, complete/expire có quyền sở hữu và phục hồi sau API restart |
| Upload part | `session_id`, `part_number`, `etag`, `size`, `confirmed_at`, `checksum` nếu dùng | Theo dõi phần đã xác nhận; kiểm tra lại storage khi resume/complete |
| Processing job | `job_id`, `video_id`, `processing_version`, `state`, `attempt_count`, `max_attempts`, `next_attempt_at`, `current_attempt_id`, `owner_token`, `lease_until`, `last_error`, `revision` | Công việc bền vững, giới hạn retry và xác định ai được cập nhật |
| Processing attempt | `attempt_id`, `job_id`, `attempt_number`, `state`, `output_prefix`, `temp_location`, `started_at`, `finished_at`, `encoder_settings`, `validation_result`, `error` | Tách output từng lần chạy, lưu thông số và kết quả thực nghiệm |
| Capacity | 5 waiting token có `holder_type`, `holder_id`; 1 execution slot có `job_id` và thông tin điều phối | Bảo vệ giới hạn tiếp nhận và thực thi; không chỉ đếm trạng thái khi không có khóa |

`revision` là số phiên bản bản ghi để phát hiện cập nhật dựa trên dữ liệu cũ; `owner_token`/`operation_token` nhận diện quyền thực hiện hiện tại. Đây là các vai trò logic; cách triển khai bằng khóa hoặc cập nhật có điều kiện được chốt cùng schema.

Metadata nhận từ client là khai báo, chưa phải thông tin media đã xác minh. Kích thước thực, thời lượng, codec và độ phân giải được ghi từ kiểm tra file. `file_identity` cần quy tắc đủ mạnh trước khi triển khai; chỉ tên/kích thước/thời gian sửa không chứng minh chắc chắn cùng file. ETag không mặc định là checksum nội dung.

## 3. Quan hệ và quy tắc không được vi phạm

- Trong MVP, một video có một phiên upload; hết hạn muốn gửi lại thì tạo video/phiên mới. Chưa làm thay nguồn cho video đã có.
- Một cặp `(video_id, processing_version)` có tối đa một job logic; gọi lại complete không tạo job khác.
- Một job có tối đa 3 attempt. `attempt_number` không trùng trong cùng job; tăng số lần chạy cùng transaction tạo attempt và nhận quyền thực thi.
- Mỗi attempt có prefix riêng, không tái sử dụng prefix của lần trước. Video chỉ trỏ đến một attempt đã xác minh và được công bố.
- Các thay đổi video/job/publication phải nhất quán trong cùng transaction hoặc cơ chế nguyên tử tương đương của kho điều phối được chọn. Nếu tách chúng sang nhiều DBMS, phải bổ sung thiết kế nhất quán thay vì giả định vẫn có một transaction.
- Byte video không nằm trong các bản ghi metadata; chỉ lưu vị trí file. Nếu có checksum, ghi rõ thuật toán và giá trị.
- Chưa xóa metadata cần đối soát khi dữ liệu storage hoặc cleanup vẫn chưa được xử lý xong.

## 4. Bảng chuyển trạng thái

### Video — thông tin người dùng quan tâm

| Từ | Sang | Điều kiện |
|---|---|---|
| UPLOADING | QUEUED | Object nguồn đã hoàn tất, job duy nhất được ghi bền vững |
| UPLOADING | EXPIRED | Phiên đã được thu hồi do hết hạn; không còn quyền complete |
| UPLOADING | FAILED | Lỗi tiếp nhận không thể phục hồi, đã ghi nguyên nhân |
| QUEUED | PROCESSING | Worker claim job và slot thực thi thành công |
| PROCESSING | READY | Output đầy đủ, attempt và owner hợp lệ, publication commit thành công |
| PROCESSING | FAILED | Input không hợp lệ, lỗi không thể retry hoặc đã đủ 3 lần |

QUEUED chưa có nghĩa file đã qua kiểm tra nội dung. PROCESSING bao gồm kiểm tra, chuyển mã, ghi output và đợi retry; UI dùng trường bước xử lý để giải thích cụ thể. READY/FAILED/EXPIRED là trạng thái kết thúc trong MVP, không có nút retry thủ công tạo thêm attempt ngoài giới hạn.

### Upload session — phối hợp browser, API và storage

| Từ | Sang | Ai / Điều kiện |
|---|---|---|
| CREATING | UPLOADING | API hoặc recovery gắn được storage upload ID |
| CREATING | FAILED | Hết khả năng phục hồi khởi tạo; xử lý artifact mồ côi trước khi giải phóng hoàn toàn reservation |
| UPLOADING | COMPLETING | API nhận quyền complete bằng cập nhật có điều kiện, phiên còn hạn; xác minh part cuối dưới quyền này trước khi gọi storage complete |
| UPLOADING | EXPIRING | Cleanup nhận quyền thu hồi khi đã hết hạn, không có bên complete sở hữu |
| COMPLETING | COMPLETED | Object đã được xác minh; video QUEUED và job được commit cùng thay đổi phiên |
| COMPLETING | UPLOADING | Chỉ khi xác minh complete chưa xảy ra, multipart còn hợp lệ và cần gửi lại phần thiếu; không reset hạn tùy ý |
| COMPLETING | FAILED | Xác nhận không thể khôi phục hoặc phải kết thúc lỗi; giữ bằng chứng để dọn dữ liệu |
| EXPIRING | EXPIRED | Thu hồi multipart/dữ liệu liên quan xong, giải phóng reservation |

COMPLETING/EXPIRING là trạng thái phục hồi được, không chỉ một cờ tạm trong bộ nhớ. Nếu API/cleanup chết, recovery nhận quyền mới sau khi lease hết hạn. Hết lease không đủ kết luận thao tác storage cũ đã dừng: phải đối chiếu kết quả trước khi hành động xung đột. Không abort phiên COMPLETING chỉ vì đã quá 24 giờ tính từ hoạt động upload cuối.

Client heartbeat/part report chỉ gia hạn khi phiên còn UPLOADING và chưa hết hạn tại thời điểm cập nhật nguyên tử. Phiên đã hết hạn không được hồi sinh do heartbeat đến muộn. URL upload tạm phải có hạn không dài hơn quyền upload còn lại; cleanup cần đối soát các request đã bay trước khi thu hồi.

### Job và attempt — công việc và từng lần thực hiện

| Từ | Sang | Điều kiện |
|---|---|---|
| QUEUED | RUNNING | Nhận execution slot, tạo attempt và owner token mới, tăng attempt count |
| RUNNING | SUCCEEDED | Output hợp lệ, còn quyền sở hữu; commit cùng video READY và publication |
| RUNNING | RETRY_WAIT | Lỗi có thể thử lại hoặc mất worker, còn lượt; attempt cũ đã bị vô hiệu hóa, giữ execution slot |
| RETRY_WAIT | RUNNING | Đến lịch, bảo đảm tiến trình cũ đã dừng, tạo attempt/token mới và tăng số lần |
| RUNNING | FAILED | Lỗi không retry hoặc hết lượt; đóng attempt và giải phóng execution slot |
| RETRY_WAIT | FAILED | Recovery xác nhận không thể tiếp tục, ghi lý do và giải phóng slot |

Attempt có trạng thái tối thiểu RUNNING, STAGED (output đã ghi/kiểm tra, chưa công bố), PUBLISHED, FAILED, ABANDONED. Attempt PUBLISHED chỉ được tạo cùng transaction công bố video. Chuyển quyền sở hữu không cho phép worker cũ tiếp tục stage/publish bằng token cũ.

Khi retry do hết lease, không coi lease là bằng chứng process cũ đã chết; quản lý process/container và subprocess trong môi trường local là điều kiện bắt buộc trước khi chạy thay thế. Không giải phóng execution slot cho job khác trong RETRY_WAIT.

## 5. Những thay đổi phải đi cùng nhau

| Thao tác | Thay đổi điều phối cần nguyên tử | Công việc storage bên ngoài |
|---|---|---|
| Tạo phiên | Nhận waiting token + video/phiên + request key | Khởi tạo multipart sau khi ghi ý định; recovery xử lý khoảng hở |
| Hoàn tất | Phiên COMPLETED + video QUEUED + job duy nhất + chuyển holder của token | Xác minh object trước commit; không giữ transaction trong khi gọi storage |
| Bắt đầu job | Chuyển waiting token sang execution slot + job RUNNING + attempt mới + owner | Tải nguồn, kiểm tra và chuyển mã sau commit |
| Thành công | Job SUCCEEDED + attempt PUBLISHED + video READY/con trỏ output + giải phóng slot | Ghi và kiểm tra toàn bộ output trước commit |
| Retry | Kết thúc/vô hiệu hóa attempt cũ + job RETRY_WAIT/lịch + giữ slot | Dừng subprocess cũ; dọn attempt sau khi không còn hoạt động |
| Thất bại kết thúc | Job/video FAILED + kết thúc attempt + giải phóng slot | Giữ/dọn source và output theo trạng thái, không xóa trước khi hết khả năng retry |

Một request có thể bị xử lý xong nhưng mất phản hồi. `create_request_key` cho phép tìm lại kết quả tạo phiên; session/job ID và ràng buộc duy nhất cho phép gọi lại complete. Không dùng tên file làm khóa chống trùng vì hai video có thể trùng tên.

Cleanup cần bản ghi hoặc trường tiến độ riêng và quyền sở hữu có điều kiện; việc xóa file không thể cùng transaction với database. Cách lưu vật lý còn mở. Xác nhận attempt không còn hoạt động và không được publication tham chiếu trước khi dọn; khóa/đánh dấu quyền dọn phải ngăn publish chạy đồng thời.

## 6. Điều cần kiểm chứng trước khi triển khai đầy đủ

- Replay create/complete không tạo thêm phiên/job logic khi cùng request key.
- Complete và expire đồng thời chỉ một bên nhận quyền; recovery xử lý được khi process chết giữa hai hệ thống.
- Nhận job và tăng attempt nguyên tử; số lần không vượt 3 dù nhiều worker tranh claim.
- Token cũ không đổi trạng thái hoặc công bố sau khi quyền đã bị thu hồi.
- RETRY_WAIT giữ slot, không rò reservation khi restart/thất bại/hết hạn.
- Không có READY trỏ vào file thiếu, attempt bị dọn hoặc output của lần chạy cũ.

Giá trị thời gian heartbeat/lease/backoff, quy tắc nhận diện file và schema vật lý còn phải chốt cùng công nghệ và thử nghiệm. Bước tiếp theo là hợp đồng API: browser gọi những thao tác nào, nhận trạng thái/lỗi gì và gọi lại thế nào sau gián đoạn.
