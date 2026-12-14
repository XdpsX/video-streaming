# Thiết kế dữ liệu và trạng thái

**Trạng thái:** Đã có admission PostgreSQL/Knex, quyền sở hữu khởi tạo session, receipt đối chiếu storage, completion và recovery/expiration upload. Test PostgreSQL, SeaweedFS và restart worker con đã qua với dịch vụ local; Chrome acceptance từng được hoãn vẫn còn mở. Chạy job và xử lý media chưa triển khai. Xem [bằng chứng database](../05-implementation/experiments/database-admission-corrections.md), [upload ban đầu](../05-implementation/experiments/upload-initial-upload.md), [completion](../05-implementation/experiments/upload-completion.md) và [recovery](../05-implementation/experiments/upload-recovery.md)

[Thiết kế tổng thể](system-design.vi.md) · [Nhật ký quyết định](../04-decisions/technical-decisions.vi.md) · [Bản tiếng Anh](data-and-states.md).

Các thao tác browser/API tương ứng được mô tả trong [hợp đồng API](api-contract.vi.md).

## 1. Ví dụ xuyên suốt

Người dùng upload `chuyen-di.mp4`. Hệ thống tạo video `V1`, phiên upload `U1`, rồi job `J1`. Worker chạy lần đầu `A1`, bị dừng; lần thứ hai `A2` thành công. Người xem vẫn thấy một video V1; chỉ output A2 được công bố. A1 được giữ đủ thông tin để điều tra và dọn dữ liệu dở dang.

Đó là lý do tách video, phiên upload, job và attempt thay vì dùng một bản ghi duy nhất cho mọi việc. Các nhóm bên dưới không cần database riêng; ánh xạ vật lý hiện tại nằm trong migration Knex.

## 2. Những nhóm bản ghi cần giữ

| Nhóm | Trường logic đề xuất | Vai trò |
|---|---|---|
| Video | `video_id`, `title`, `state`, `source_key`, `processing_version`, `published_attempt_id`, `published_manifest_key`, `error_code`, `created_at`, `updated_at`, `revision` | Trạng thái tổng thể và con trỏ đến kết quả được phép xem |
| Upload session | `session_id`, `video_id`, `state`, `create_request_key`, `storage_upload_id`, `source_key`, `declared_size`, `part_size`, `file_identity`, `last_activity_at`, `expires_at`, `operation_token`, `operation_lease_until`, `revision` | Tìm lại upload, complete/expire có quyền sở hữu và phục hồi sau API restart |
| Upload part | `session_id`, `part_number`, `etag`, `size`, `confirmed_at`, `checksum` nếu dùng | Theo dõi phần đã xác nhận; kiểm tra lại storage khi resume/complete |
| Processing job | `job_id`, `video_id`, `processing_version`, `state`, `attempt_count`, `max_attempts`, `next_attempt_at`, `current_attempt_id`, `owner_token`, `lease_until`, `last_error`, `revision` | Công việc bền vững, giới hạn retry và xác định ai được cập nhật |
| Processing attempt | `attempt_id`, `job_id`, `attempt_number`, `state`, `output_prefix`, `temp_location`, `started_at`, `finished_at`, `encoder_settings`, `validation_result`, `error` | Tách output từng lần chạy, lưu thông số và kết quả thực nghiệm |
| Capacity | 5 waiting token có `holder_type`, `holder_id`; 1 execution slot có `job_id` và thông tin điều phối | Bảo vệ giới hạn tiếp nhận và thực thi; không chỉ đếm trạng thái khi không có khóa |

`revision` là số phiên bản bản ghi để phát hiện cập nhật dựa trên dữ liệu cũ; `owner_token`/`operation_token` nhận diện quyền thực hiện hiện tại. Source key của session mới được suy ra xác định từ UUID và commit trước khi khởi tạo storage. Admission PostgreSQL/Knex ghi một capacity token trong cùng transaction; job claim chuyển reservation nguyên tử. Có bằng chứng regression/review ở các liên kết trên.

Metadata nhận từ client là khai báo, chưa phải thông tin media đã xác minh. Kích thước thực, thời lượng, codec và độ phân giải được ghi từ kiểm tra file. Chỉ tên/kích thước/thời gian sửa không chứng minh chắc chắn cùng file. ETag không mặc định là checksum nội dung.

## 3. Mặc định upload và admission

Đây là mặc định triển khai, chưa phải kết quả benchmark. Giữ thống nhất với [hợp đồng API](api-contract.vi.md); nếu bằng chứng thực tế buộc thay đổi, ghi rõ lý do và giới hạn mới.

| Nội dung | Quy tắc hiện tại |
|---|---|
| Giới hạn file | Tối đa 500.000.000 byte cho kích thước khai báo và file ghép thực tế; thời lượng tối đa 300 giây. Server tự tính số part và kiểm tra tổng byte thực. |
| Multipart | Kích thước part ban đầu 16 MiB (16.777.216 byte). Kiểm tra kích thước part cuối/các part còn lại và từ chối số part không hợp lệ. |
| Nhận diện file | Dùng SHA-256 toàn file. Browser tính incremental ngoài UI thread với bộ nhớ hữu hạn; lưu thuật toán/digest, tính và so lại sau khi người dùng chọn lại file. Sau khi ghép, server stream để tính digest trước khi xử lý media. Sai digest là lỗi kết thúc. |
| Hoạt động upload | Heartbeat khoảng 30 giây khi đang upload; receipt đã xác nhận có thể cập nhật hoạt động, thao tác đọc thì không. Hết hạn sau 24 giờ không hoạt động; không hồi sinh session đã hết hạn. |
| URL part | Thời hạn ban đầu 5 phút và không vượt quyền upload còn lại của session. Đối soát request đang bay và trạng thái storage quanh complete/expire. |
| Đối soát receipt part | Chỉ nhận receipt khi SeaweedFS `ListParts` trả đúng ETag hiện tại và số byte do server tính. GET parts đồng bộ ETag/kích thước hợp lệ hiện tại vào PostgreSQL khi session còn `UPLOADING` và khóa hàng; part vắng hoặc sai kích thước không được xác nhận. Đối soát không gia hạn session. |
| Quyền complete | Ghi ý định CREATING/COMPLETING bền vững trước side effect storage. Lấy quyền complete có điều kiện trước bước xác minh part cuối mang tính quyết định. Lease ban đầu 120 giây, gia hạn khoảng 20 giây với timeout storage hữu hạn. Đối soát trước khi gọi lại thao tác complete/abort còn mơ hồ. |
| Admission | Năm reservation bền vững bao gồm upload đang diễn ra và job chờ. Chuyển session → job → một execution slot trong transaction; không dùng cách đếm rồi chèn khi chưa khóa. Chỉ nhận upload khi đĩa còn tối thiểu 10 GiB trống và output có giới hạn; ghi lại số đo thực tế. |

## 4. Quan hệ và quy tắc không được vi phạm

- Trong MVP, một video có một phiên upload; hết hạn muốn gửi lại thì tạo video/phiên mới. Chưa làm thay nguồn cho video đã có.
- Một cặp `(video_id, processing_version)` có tối đa một job logic; gọi lại complete không tạo job khác.
- Một job có tối đa 3 attempt. `attempt_number` không trùng trong cùng job; tăng số lần chạy cùng transaction tạo attempt và nhận quyền thực thi.
- Mỗi attempt có prefix riêng, không tái sử dụng prefix của lần trước. Video chỉ trỏ đến một attempt đã xác minh và được công bố.
- Các thay đổi video/job/publication phải nhất quán trong cùng transaction hoặc cơ chế nguyên tử tương đương của kho điều phối được chọn. Nếu tách chúng sang nhiều DBMS, phải bổ sung thiết kế nhất quán thay vì giả định vẫn có một transaction.
- Byte video không nằm trong các bản ghi metadata; chỉ lưu vị trí file. Nếu có checksum, ghi rõ thuật toán và giá trị.
- Chưa xóa metadata cần đối soát khi dữ liệu storage hoặc cleanup vẫn chưa được xử lý xong.

### Mặc định xử lý, công bố và cleanup

Runner gọi qua kiểm thử đối chiếu kích thước và SHA-256 của upload hoàn tất khi tải nguồn streaming vào thư mục attempt riêng. Inspection và callback encoder chạy dưới heartbeat. Callback phải đợi child dọn xong trước khi kết thúc. Runner chỉ xóa thư mục riêng và giữ nguồn. Lỗi integrity/input là terminal. Worker upload recovery mặc định chưa gọi runner này.

- Chỉ chạy một transcoding runner. Mỗi job có tối đa 3 execution attempt tính cả lần đầu. Dùng thời gian database; lease ban đầu 30 giây, heartbeat khoảng 5 giây. Poll/reconcile khoảng 5 giây và backoff khi lỗi. Retry sau 5 giây rồi 20 giây; job ở `RETRY_WAIT` giữ execution slot.
- PostgreSQL khóa slot 1, rồi job và attempt hiện tại. Gia hạn hoặc ghi lỗi cần đúng định danh, trạng thái RUNNING và lease còn hạn. Slot sao chép hạn của job trực tiếp trong DB. RETRY_WAIT xóa quyền trên job, giữ token cũ trên slot chỉ để giữ chỗ. Sau khi caller xác minh tiến trình đã dừng, attempt hết lease được ghi ABANDONED. Retry cần đúng ID attempt đã dừng và đến lịch. Tạo UUID trước claim để nếu mất phản hồi, có thể đọc lại theo UUID rồi gia hạn trước khi chạy. Các thao tác này và heartbeat độc lập với vòng upload recovery.
- Media sai/corrupt/không hỗ trợ, lệch kích thước khai báo với kích thước thực hoặc sai digest nhận diện file là lỗi kết thúc. Lỗi mạng/process tạm thời có thể retry trong giới hạn. Lỗi cấu hình encoder xác định là kết thúc đến khi sửa; lỗi storage/database không được dẫn tới vòng retry ngầm.
- Chuẩn hóa sample aspect ratio và display rotation trước khi kiểm tra kích thước. Rotation phải là góc hỗ trợ (0/90/180/270 độ, kể cả biểu diễn âm tương đương) và metadata không được mâu thuẫn. Với cả nguồn ngang và dọc, cạnh dài tối đa 1920 pixel, cạnh ngắn tối đa 1080 pixel (bao gồm 1080×1920), không upscale. Nguồn có cạnh ngắn ≥720 tạo 360p và 720p; cạnh ngắn từ 360 đến dưới 720 chỉ tạo 360p; dưới 360 tạo một profile cùng kích thước nguồn phù hợp kích thước chẵn, không upscale. Đặt tên profile portrait theo cạnh ngắn. Chấp nhận video không audio hoặc một track AAC; báo lỗi rõ với HDR/high-bit-depth không hỗ trợ hoặc track bất ngờ.
- Kiểm tra file local resolve real path, là file thường nằm trong workspace của caller, không vượt 500.000.000 byte và thuộc brand ISO base media đã cấu hình. Giới hạn ffprobe/FFmpeg ở protocol `file`, tắt external reference và absolute path của MOV. Metadata probe phải có object/stream shape hợp lệ; chỉ nhận đúng một video H.264 `yuv420p` và tối đa một audio AAC. Mỗi stream được chọn phải tạo frame video hoặc mẫu PCM, sau đó full decode thành công. Áp giới hạn 300 giây trên timeline trình chiếu chung: mốc đầu là điểm sớm nhất giữa 0, `start_time` container và các stream được chọn; endpoint của mỗi nguồn là `start_time + duration`; span tính từ mốc đầu tới endpoint container/stream muộn nhất. Từng duration và span cuối phải dương, không quá giới hạn.
- Sinh fixture ngắn, xác định bằng `scripts/generate-media-fixtures.mjs` với image FFmpeg đã pin. Matrix gồm H.264/AAC, silent, portrait có rotation và pixel không vuông, 480p, dưới 360p, container/codec/track không hỗ trợ, HDR, 10-bit, stream rỗng, payload video/audio hỏng và ranh giới duration/kích thước. Không commit binary được sinh.
- Chạy FFmpeg thành child process bất đồng bộ, truyền argument array và không qua shell. Timeout ban đầu 20 phút; giới hạn log stderr giữ lại ở phần cuối 64 KiB. Khi dừng container/process group phải thu hồi và đợi process con. Nếu mất quyền sở hữu mà chưa xác minh process cũ dừng thì fail closed, không khởi chạy lượt thay thế.
- Trên cùng Docker host, Compose lấy khóa độc quyền trên volume worker dùng chung rồi chạy Node trực tiếp dưới init. Mỗi tiến trình media kế thừa descriptor 3. Worker thay thế phải lấy được cùng khóa trước khi chạy dù lease DB đã hết hạn. Khóa này chỉ bảo vệ vòng đời tiến trình local. Quyền ghi và retry vẫn phải được kiểm tra trong DB.
- Mỗi attempt ghi vào output prefix riêng. `READY` yêu cầu probe/decode thành công, đủ playlist HLS VOD, mọi segment được tham chiếu đều tồn tại và không rỗng, duration/codec/profile nhất quán và audio đúng dự kiến. Lưu danh sách resource tương đối được phép; commit job thành công, attempt công bố và video `READY` một cách nguyên tử.
- Mặc định ban đầu H.264/AAC, HLS MPEG-TS VOD, keyframe/segment khoảng 4 giây. Mục tiêu khởi đầu bitrate video khoảng 800 kbps ở 360p, 2,5 Mbps ở 720p và AAC khoảng 128 kbps nếu có audio; giới hạn maxrate/buffer và CPU preset/thread. Đây là giá trị khởi đầu, không phải số đo hiệu năng. Ghi phiên bản/cấu hình encoder và chỉ tinh chỉnh dựa trên bằng chứng.
- Ban đầu cleanup chạy bằng CLI thủ công. Giữ source trong các lần retry và giữ output đã công bố. Output attempt bỏ dở/thất bại chỉ đủ điều kiện dọn sau thời gian chờ ban đầu 1 giờ, khi không hoạt động và chưa công bố; source của video FAILED giữ ban đầu 24 giờ. Source của video READY chỉ dọn thủ công sau kiểm tra. Xác minh quyền sở hữu và tham chiếu trước khi xóa; giữ metadata phục hồi đến khi cleanup hoàn tất.

## 5. Bảng chuyển trạng thái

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

COMPLETING/EXPIRING là trạng thái phục hồi được, không chỉ một cờ tạm trong bộ nhớ. Nếu API/cleanup chết, recovery nhận quyền mới sau khi lease hết hạn. Trước khi tạo multipart upload, initializer gia hạn lease; nếu đã mất quyền trong lúc list storage thì không được tạo upload sau khi expiration nhận phiên. Khi hết hạn, lưu hạn cuối của các part URL đã cấp vào `upload_rights_until`, không vượt quá hạn phiên. Đối soát và abort mọi multipart upload theo đúng source key, rồi kiểm tra/xóa source chưa có job qua các phase bền vững `ABORTING_UPLOADS` → `UPLOADS_REVOKED` → `SOURCE_CLEANED`. Giữ `EXPIRING` và reservation cho tới khi hết quyền URL; sau đó mới transaction nguyên tử chuyển session/video sang EXPIRED và giải phóng đúng reservation. Mọi session EXPIRED tiếp tục được quét multipart định kỳ, kể cả đã có storage upload ID: cleanup list đúng key và abort cả upload đang được list lẫn ID đã lưu, nên ID của initializer thay thế không che artifact đến muộn. Việc này không thay đổi reservation đã giải phóng. Lỗi storage, upload còn tồn tại, object không chắc chắn hoặc mất token thì tiếp tục giữ trạng thái để recovery lần sau. Không abort phiên COMPLETING chỉ vì đã quá 24 giờ tính từ hoạt động upload cuối.

Client heartbeat/part report chỉ gia hạn khi phiên còn UPLOADING và chưa hết hạn tại thời điểm cập nhật nguyên tử. Phiên đã hết hạn không được hồi sinh do heartbeat đến muộn. URL upload tạm phải có hạn không dài hơn quyền upload còn lại; cleanup cần đối soát các request đã bay trước khi thu hồi.

### Job và attempt — công việc và từng lần thực hiện

Runner lưu nguyên mã MediaInspectionError. MEDIA_TIMEOUT, MEDIA_TOOL_SIGNAL và MEDIA_CANCELLED có thể retry. Các lỗi media còn lại, gồm tool không chạy được hoặc output sai hợp đồng, là terminal cho tới khi sửa nguyên nhân. Lỗi cleanup được báo riêng kèm đường dẫn workspace, giữ nguyên lỗi xử lý và phân loại ban đầu. Nếu chỉ cleanup lỗi, runner dùng nhánh gián đoạn/retry.

Runner báo lỗi xử lý bằng `ProcessingFailureOutcomeError`, gồm lỗi xử lý gốc, ID job/attempt, mã lỗi và kết quả chuyển trạng thái. `FAILED` và `RETRY_WAIT` nghĩa là đã xác nhận transaction ghi trạng thái; `NOT_APPLIED` nghĩa là thao tác có điều kiện sở hữu không thực hiện chuyển trạng thái. Nếu thao tác ghi lỗi, runner đối chiếu theo attempt ID. Nếu trạng thái và mã lỗi lưu khớp thì xem là đã xác nhận; nếu không, kết quả là `UNCERTAIN` và giữ lại lỗi ghi DB, snapshot cùng lỗi đối chiếu (nếu có). Kết quả không chắc chắn không giải phóng slot hay bắt đầu công việc khác. Hãy đối chiếu lại cùng attempt trước khi quyết định bước tiếp theo.

| Từ | Sang | Điều kiện |
|---|---|---|
| QUEUED | RUNNING | Nhận execution slot, tạo attempt và owner token mới, tăng attempt count |
| RUNNING | SUCCEEDED | Output hợp lệ, còn quyền sở hữu; commit cùng video READY và publication |
| RUNNING | RETRY_WAIT | Lỗi có thể thử lại hoặc mất worker, còn lượt; attempt cũ đã bị vô hiệu hóa, giữ execution slot |
| RETRY_WAIT | RUNNING | Đến lịch, bảo đảm tiến trình cũ đã dừng, tạo attempt/token mới và tăng số lần |
| RUNNING | FAILED | Lỗi không retry hoặc hết lượt; đóng attempt và giải phóng execution slot |
| RETRY_WAIT | FAILED | Recovery xác nhận không thể tiếp tục, ghi lý do và giải phóng slot |

Attempt vật lý có trạng thái `RUNNING`, `RETRY_WAIT`, `SUCCEEDED`, `FAILED`, `ABANDONED`. Publication được biểu diễn bằng `videos.published_attempt_id` trỏ tới attempt thành công, commit cùng video `READY`; không phải một attempt state riêng. Chuyển quyền sở hữu không cho phép worker cũ đổi state hoặc publish.

Khi retry do hết lease, không coi lease là bằng chứng process cũ đã chết; quản lý process/container và subprocess trong môi trường local là điều kiện bắt buộc trước khi chạy thay thế. Không giải phóng execution slot cho job khác trong RETRY_WAIT.

## 6. Những thay đổi phải đi cùng nhau

| Thao tác | Thay đổi điều phối cần nguyên tử | Công việc storage bên ngoài |
|---|---|---|
| Tạo phiên | Nhận waiting token + video/phiên + request key | Khởi tạo multipart sau khi ghi ý định; recovery xử lý khoảng hở |
| Hoàn tất | Phiên COMPLETED + video QUEUED + job duy nhất + chuyển holder của token | Xác minh object trước commit; không giữ transaction trong khi gọi storage |
| Bắt đầu job | Chuyển waiting token sang execution slot + job RUNNING + attempt mới + owner | Tải nguồn, kiểm tra và chuyển mã sau commit |
| Thành công | Job SUCCEEDED + attempt thành công + video READY/con trỏ output + giải phóng slot | Ghi và kiểm tra toàn bộ output trước commit |
| Retry | Kết thúc/vô hiệu hóa attempt cũ + job RETRY_WAIT/lịch + giữ slot | Dừng subprocess cũ; dọn attempt sau khi không còn hoạt động |
| Thất bại kết thúc | Job/video FAILED + kết thúc attempt + giải phóng slot | Giữ/dọn source và output theo trạng thái, không xóa trước khi hết khả năng retry |

Một request có thể bị xử lý xong nhưng mất phản hồi. `create_request_key` cho phép tìm lại kết quả tạo phiên; session/job ID và ràng buộc duy nhất cho phép gọi lại complete. Không dùng tên file làm khóa chống trùng vì hai video có thể trùng tên.

Cleanup cần bản ghi hoặc trường tiến độ riêng và quyền sở hữu có điều kiện; việc xóa file không thể cùng transaction với database. Cách lưu vật lý còn mở. Xác nhận attempt không còn hoạt động và không được publication tham chiếu trước khi dọn; khóa/đánh dấu quyền dọn phải ngăn publish chạy đồng thời.

## 7. Điều cần kiểm chứng trước khi triển khai đầy đủ

- Replay create/complete không tạo thêm phiên/job logic khi cùng request key.
- Complete và expire đồng thời chỉ một bên nhận quyền; recovery xử lý được khi process chết giữa hai hệ thống.
- Nhận job và tăng attempt nguyên tử; số lần không vượt 3 dù nhiều worker tranh claim.
- Token cũ không đổi trạng thái hoặc công bố sau khi quyền đã bị thu hồi.
- RETRY_WAIT giữ slot, không rò reservation khi restart/thất bại/hết hạn.
- Không có READY trỏ vào file thiếu, attempt bị dọn hoặc output của lần chạy cũ.

Resume, completion và expiration đã có code thực thi với owner/phase bền vững. Test race PostgreSQL, kiểm tra URL/abort SeaweedFS và restart worker con đã qua với dịch vụ local. Browser acceptance từng được hoãn vẫn còn thiếu. Chạy job và các trạng thái media chưa triển khai. Các giới hạn xử lý vẫn là mặc định ban đầu, chờ kiểm chứng integration và media thật.
