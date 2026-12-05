# Hợp đồng API — Bản nháp MVP

**Trạng thái:** Các thao tác tạo/đọc session, URL part, receipt, heartbeat, browser resume, hoàn tất upload và đọc trạng thái video tối thiểu đã có trong Express/React. Completion còn chờ bằng chứng nghiệm thu thực với PostgreSQL, SeaweedFS và Chrome. Chạy job, playback và publication vẫn là hành vi dự kiến. [OpenAPI 3.1](../../apps/api/openapi.yaml) là hợp đồng HTTP chi tiết.

[Thiết kế dữ liệu](data-and-states.vi.md) · [Thiết kế tổng thể](system-design.vi.md) · [Nhật ký quyết định](../04-decisions/technical-decisions.vi.md) · [Bản tiếng Anh](api-contract.md).

## 1. Cách hiểu

API là thỏa thuận giữa trang web và backend: gửi yêu cầu gì, nhận gì, khi nào phải chờ và làm gì nếu mất phản hồi. Metadata đi qua API; byte upload đi thẳng đến storage. Các đường dẫn dưới đây là đề xuất của project, không phải API chuẩn của S3.

Đề xuất dùng HTTP/JSON cho điều phối, polling trạng thái trong MVP. Tham khảo ngữ nghĩa HTTP và định dạng lỗi chuẩn: [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html), [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html). Các quy tắc nghiệp vụ bên dưới là thiết kế riêng của project.

## 2. Các thao tác dự kiến

Tiền tố API: `/api/v1`.

| Method và đường dẫn | Mục đích / dữ liệu chính | Thành công |
|---|---|---|
| `POST /upload-sessions` | Tạo video/phiên và reservation; gửi tên hiển thị, tên file, kích thước byte, nhận diện file và header `Idempotency-Key` | `201` với ID, trạng thái, URL theo dõi, thời hạn và geometry part do server tính; phiên có thể còn CREATING |
| `GET /upload-sessions/{id}` | Đọc trạng thái phiên, hạn, kích thước part và liên kết thao tác còn được phép | `200`; không gia hạn phiên bằng thao tác đọc |
| `POST /upload-sessions/{id}/part-urls` | Xin URL tạm cho danh sách part number hợp lệ, chỉ khi UPLOADING và còn hạn | `200` với URL, method, headers bắt buộc và thời điểm hết hạn cho từng part |
| `PUT /upload-sessions/{id}/parts/{number}` | Báo nhận part: gửi ETag/kích thước; API đối chiếu storage trước khi ghi xác nhận. Không gửi byte video vào endpoint này | `200` với part đã xác nhận; lặp cùng receipt không tạo bản ghi mới |
| `GET /upload-sessions/{id}/parts` | Đọc các part storage thực sự có, đối chiếu receipt khi resume | `200` với danh sách part và thông tin đủ để tìm phần thiếu; không gia hạn hoặc complete |
| `POST /upload-sessions/{id}/heartbeat` | Báo client vẫn đang upload; gia hạn có điều kiện khi phiên chưa hết hạn | `200` với thời điểm hoạt động/hết hạn mới |
| `POST /upload-sessions/{id}/complete` | Ghi ý định COMPLETING/nhận quyền bền vững, xác minh receipt/storage dưới quyền hiện tại rồi điều phối complete; kiểm tra sơ bộ trước đó không thay kiểm tra cuối | `202` khi còn hoàn tất/đối soát; `200` khi phiên đã COMPLETED |
| `GET /videos` | Danh sách video và trạng thái, phân trang bằng cursor với giới hạn server | `200` |
| `GET /videos/{id}` | Đọc trạng thái hiện tại, số/giới hạn attempt, lỗi và khả năng playback ở mức tối thiểu | `200` kể cả khi job lỗi; mã/nội dung lỗi nằm trong body. Bước xử lý chi tiết sẽ bổ sung cùng worker |
| `GET /videos/{id}/playback` | Xin mô tả playback của output đã công bố | `200` với manifest URL khi READY; `409 VIDEO_NOT_READY` nếu còn chờ/xử lý |

`202` không có nghĩa video đã xử lý xong; chỉ xác nhận yêu cầu đã được ghi nhận để tiếp tục. `201` tạo tài nguyên phiên cũng chưa có nghĩa storage sẵn sàng nhận part. Browser kiểm tra trạng thái trước bước tiếp theo.

Storage URL do backend cấp được browser gọi bằng method/headers đi kèm (thường là PUT cho part). CORS cần cho phép browser đọc ETag. S3 có các thao tác multipart riêng; không gửi header `Idempotency-Key` của API ứng dụng sang storage trừ khi chữ ký thực sự yêu cầu. [Tài liệu S3 multipart](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html).

## 3. Ví dụ đi hết một luồng

1. Browser tạo một request key và lưu cùng metadata local trước khi `POST /upload-sessions`.
2. Nhận `video_id=V1`, `session_id=U1`, theo dõi U1 đến UPLOADING. Server quyết định part size/count; client không tự chọn số part ngoài phạm vi.
3. Xin URL các part cần gửi, upload vào storage rồi báo receipt. Nếu mất phản hồi upload/receipt, đọc danh sách part để kiểm tra trước khi gửi lại.
4. Khi đã đủ part, gọi complete. Nếu nhận `202`, theo dõi phiên/video; không liên tục gọi complete để thúc đẩy xử lý.
5. Video chuyển QUEUED → PROCESSING → READY. Khi READY, xin playback và gắn player vào manifest URL.

Ví dụ phản hồi trạng thái video:

```json
{
  "video_id": "V1",
  "state": "PROCESSING",
  "stage": "TRANSCODING",
  "attempt_count": 1,
  "max_attempts": 3,
  "can_play": false,
  "error": null,
  "poll_after_seconds": 2
}
```

Hai giây là khoảng polling ban đầu khi tab hiển thị, chưa phải số đo hay giá trị cố định. Không hiển thị phần trăm xử lý chính xác nếu chưa đo được; ưu tiên bước và trạng thái đúng. Client giảm tần suất khi tab ẩn và backoff khi lỗi; polling GET không giữ upload sống.

## 4. Hành vi multipart upload ban đầu

- Request tạo session giới hạn JSON 16 KiB, gồm `title`, `filename`, `declared_size`, `identity_algorithm: sha256` và SHA-256 chữ thường. API từ chối file lớn hơn 500.000.000 byte bằng `413 FILE_TOO_LARGE`.
- Trước admission mới, API kiểm tra dung lượng trống trên volume dữ liệu SeaweedFS được mount; cần tối thiểu 10 GiB. Nếu không đọc được volume, intake fail closed với `503 STORAGE_UNAVAILABLE`. Replay cùng idempotency key không cần reservation mới hoặc kiểm tra dung lượng mới.
- Transaction admission ghi video, session, key xác định `sources/{sessionId}/source` và một capacity token trước khi khởi tạo multipart trong storage. Lease owner theo database time kéo dài 120 giây bảo vệ bước khởi tạo. API liệt kê upload multipart có đúng source key trước khi tạo upload mới, nên replay có thể gắn lại upload sau khi mất response. Lời gọi storage ở ngoài transaction và có timeout hữu hạn.
- Server tự tính số part từ part size 16 MiB và dung lượng khai báo. Mỗi lần chỉ cấp tối đa 10 URL; hạn URL không quá 300 giây hoặc thời gian còn lại của session. Browser chỉ gửi đồng thời tối đa hai PUT.
- Chỉ nhận receipt nếu `ListParts` trả đúng ETag hiện tại và số byte, đồng thời size khớp giá trị server tính. Gửi lặp receipt giống nhau an toàn; receipt khác trả `422 INVALID_PART` để yêu cầu đối chiếu storage. Session hết hạn hoặc không ở `UPLOADING` không được cấp URL/nhận receipt.
- GET session/parts không gia hạn expiration. Danh sách part phản ánh storage thật và đồng bộ receipt hợp lệ theo ETag/kích thước hiện tại khi session còn `UPLOADING`; part sai kích thước hoặc không còn trong storage không được xác nhận. Heartbeat gia hạn session `UPLOADING` còn hạn lên 24 giờ tính theo database time.
- URL ký dùng endpoint SeaweedFS mà browser truy cập được ngay lúc ký; API không sửa hostname của URL. CORS SeaweedFS cho phép các origin API/Vite đã cấu hình và expose `ETag`.

Các thao tác tạo/đọc phiên, part/receipt và heartbeat không complete multipart. Thao tác completion riêng chỉ được mở sau khi xác nhận đủ part. Completion xác minh kích thước và SHA-256 của object đã ghép, rồi ghi một job QUEUED; không chạy FFmpeg hoặc đánh dấu video READY.

## 5. Gọi lại an toàn và resume

- **Tạo phiên:** cùng `Idempotency-Key` và cùng nội dung trả lại cùng tài nguyên với `200` khi replay; không lấy thêm reservation. Cùng key nhưng nội dung khác trả `409 IDEMPOTENCY_CONFLICT`. Giữ mapping key/fingerprint và tombstone trong vòng đời project, trừ khi có scoped reset được chỉ định rõ; không chỉ lưu trong RAM.
- **Part receipt:** một khóa `(session_id, part_number)`; receipt lặp được chấp nhận nếu vẫn đúng với storage. Receipt khác cần đối chiếu phiên/storage, không âm thầm coi là cùng dữ liệu. Chỉ chấp nhận ghi receipt khi UPLOADING còn hạn.
- **Complete:** mỗi phiên có một ý định complete logic. Gọi lặp trả trạng thái hiện có; không gọi complete storage đồng thời hay tạo job mới. `202` chỉ trả sau khi ý định đã commit. Tác vụ điều phối/đối soát nhẹ của backend hoặc worker tiếp tục việc hoàn tất, không phụ thuộc browser còn mở.
- **Mất mạng sau thao tác ghi:** client không biết thành công hay thất bại; hỏi lại trạng thái hoặc dùng đúng khóa thao tác cũ. Không tạo khóa mới chỉ vì timeout.
- **Reload:** khôi phục session ID/request key từ local, đọc trạng thái/part, chọn lại file nếu cần và so SHA-256 toàn file trước khi gửi phần thiếu. Tính hash incremental trong browser Web Worker với bộ nhớ hữu hạn; tên/size/mtime không chứng minh cùng file.
- **URL part hết hạn:** hỏi trạng thái; nếu phiên còn sống, xin URL mới cho phần thiếu. Không kéo dài phiên đã EXPIRED. Dừng cấp URL/receipt khi COMPLETING; URL đã phát/request đang bay cần được đối soát nếu làm complete thất bại.

`Idempotency-Key` là quy ước đề xuất của API này. HTTP POST tự nó không bảo đảm gọi lại an toàn; phải triển khai quy tắc lưu và đối chiếu phía server.

Browser gửi tối đa hai part PUT đồng thời và xin URL theo batch nhỏ. Retry lỗi truyền tải với backoff hữu hạn, sau đó hiển thị pause/resume thay vì thử mãi. Khi đang upload, heartbeat khoảng 30 giây; polling trạng thái không gia hạn session. Ban đầu poll khoảng hai giây khi tab đang hiển thị, giảm nhịp khi tab ẩn và backoff khi lỗi. Đây là giá trị khởi đầu cần kiểm chứng, không phải số đo.

## 6. Lỗi rõ ràng để UI xử lý

Đề xuất trả `application/problem+json` với trường chuẩn và các extension `code`, `retryable`, `request_id`. `retryable` hướng dẫn cách phục hồi có điều kiện, không có nghĩa client được gửi lại mọi POST vô hạn. Không trả token nội bộ, signed URL hoặc stack trace trong chi tiết lỗi.

| HTTP / code | Ý nghĩa | Client làm gì |
|---|---|---|
| `400 INVALID_REQUEST` | JSON/trường sai hoặc thiếu | Sửa yêu cầu |
| `413 FILE_TOO_LARGE` | Kích thước khai báo hoặc kiểm tra thực vượt giới hạn | Chọn file nhỏ hơn |
| `422 INVALID_PART` | Part number/size hoặc receipt không khớp | Đọc lại part, xử lý phần sai |
| `404 NOT_FOUND` | ID không tồn tại hoặc metadata đã được dọn | Không tiếp tục mù với ID này |
| `410 UPLOAD_EXPIRED` | Phiên được biết là đã hết hạn | Báo người dùng, tạo phiên mới khi muốn upload lại |
| `409 INVALID_STATE` | Thao tác không hợp lệ ở trạng thái hiện tại | Đọc lại trạng thái |
| `409 IDEMPOTENCY_CONFLICT` | Cùng key cho nội dung khác | Sửa lỗi quản lý key, không retry nguyên yêu cầu |
| `409 VIDEO_NOT_READY` | Video chưa có output được phép xem | Theo dõi video, không gọi media URL đoán được |
| `503 CAPACITY_FULL` | Chưa có reservation mới hoặc tài nguyên tiếp nhận không đủ | Chờ rồi thử lại với backoff; phiên đã nhận không bị mất |
| `503 STORAGE_UNAVAILABLE` | Lỗi storage tạm thời | Đọc trạng thái thao tác, retry có giới hạn |

Server có thể trả `Retry-After` cho lỗi tạm thời khi có thời gian chờ phù hợp. Input media sai được worker phát hiện sau upload là video/job FAILED với lỗi như `UNSUPPORTED_MEDIA`, không biến mọi lần GET trạng thái thành HTTP lỗi.

## 7. Playback và ranh giới nội bộ

Đề xuất playback response có `video_id`, `processing_version`, `attempt_id`, `protocol`, `manifest_url`; chỉ trả khi READY. Nếu URL đọc có hạn thì thêm `expires_at` và quy tắc gia hạn, chưa chốt cơ chế phân phối.

Dùng route cố định, ví dụ `/media/:videoId/:attemptId/*resource`. Đọc media phải gắn với video/attempt đã công bố và allowlist resource tương đối được lưu; không nhận object key tùy ý từ client. Giữ URI tương đối trong playlist, trả MIME/Range phù hợp. Stream có backpressure, bộ nhớ hữu hạn và hỗ trợ hủy request. Không lộ source/staging key hoặc sửa signed URL sau khi ký. READY không được trỏ output đã cleanup. Đây là design dự kiến, chưa phải endpoint đang chạy.

Claim/heartbeat job, publish READY, retry và cleanup là thao tác nội bộ, không phải endpoint công khai cho browser. MVP chưa có endpoint người dùng xóa video, thay nguồn hoặc retry job thủ công. Không thêm WebSocket/broker chỉ để hiển thị trạng thái.

## 8. Bài kiểm chứng và bước tiếp theo

- Mất phản hồi tạo phiên rồi replay cùng key vẫn chỉ một video/session/reservation.
- Mất phản hồi part/complete, reload và URL hết hạn đều phục hồi được theo quy tắc trên.
- GET không gia hạn upload; heartbeat muộn không hồi sinh phiên hết hạn.
- Complete trả `202` sau commit và vẫn tiếp tục khi đóng tab/restart API.
- Video FAILED trả được trạng thái có lý do; playback chưa READY bị từ chối.
- Kiểm tra CORS và media read thật trên Chrome, không chỉ gọi API bằng SDK.

API hiện có liveness/readiness và các thao tác upload ban đầu nêu trên. Complete và các route xử lý video về sau chưa triển khai. Hoàn thiện OpenAPI cho từng thao tác trước khi code và đồng bộ status/error với tài liệu này. [Kế hoạch](../05-implementation/implementation-plan.vi.md) ghi các cổng review.
