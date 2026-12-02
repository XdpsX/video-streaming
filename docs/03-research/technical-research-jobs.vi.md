# Nghiên cứu kỹ thuật — Job xử lý video bền vững

**Ngày đối chiếu tài liệu:** 01/12/2026.

**Trạng thái:** Tài liệu này lưu nghiên cứu thiết kế queue. PostgreSQL/Knex đã được chọn làm baseline; schema và service admission đã có. Sửa đổi cho hai lỗi review đạt suite PostgreSQL trong schema cô lập; đang chờ review độc lập. Worker execution, lease recovery và xử lý media chưa triển khai. Xem [bằng chứng database ban đầu](../05-implementation/experiments/database-admission.md), [finding gốc](../05-implementation/experiments/database-admission-review.md) và [bằng chứng sửa lỗi](../05-implementation/experiments/database-admission-corrections.md).

Liên quan: [FR-03, FR-06 đến FR-09](../01-context/requirements-and-constraints.vi.md), [luồng upload](technical-research-upload.vi.md). [Bản tiếng Anh](technical-research-jobs.md).

## 1. Vấn đề cần giải quyết

Tách worker khỏi request chưa đủ để giữ công việc khi process bị dừng. Hệ thống cần lưu công việc trước khi báo đã tiếp nhận, nhận diện lần chạy đang sở hữu job, phục hồi sau sự cố và công bố kết quả đúng một cách nhất quán dù có thể thực hiện lại công việc.

MVP đã chốt: 1 job chuyển mã đang chạy, tối đa 5 job chờ, tối đa 3 lần chạy tổng cộng và không retry đầu vào không hợp lệ. Không yêu cầu tiếp tục chuyển mã từ segment đang làm dở.

## 2. Các phương án

| Phương án | Điểm phù hợp | Phần phải tự giải quyết / đánh đổi |
|---|---|---|
| Bảng job trong PostgreSQL | Metadata và ý định xử lý có thể ghi trong cùng transaction; worker đọc job trực tiếp; không thêm broker | Tự thiết kế claim, lease, heartbeat, retry và dọn job; polling tạo truy vấn; cần xem lại khi có tải lớn |
| RabbitMQ + database | Thực hành publisher confirms, consumer acknowledgement và redelivery trên broker riêng | Thêm dịch vụ và cấu hình; ghi database và publish message vẫn là hai thao tác cần bảo đảm nhất quán; vẫn cần idempotency và quản lý retry |
| SQS + database | Gắn với hướng học AWS; visibility timeout hỗ trợ nhận lại message khi consumer chưa hoàn tất | Cần kiểm chứng emulator, persistence và cấu hình; database/message vẫn cần phối hợp; không dùng AWS thật trong phạm vi local |

PostgreSQL có `FOR UPDATE SKIP LOCKED`, được tài liệu nêu là phù hợp với nhiều consumer truy cập bảng dạng queue, nhưng không bảo đảm tự động mọi hành vi của job system. [Tài liệu SELECT](https://www.postgresql.org/docs/current/sql-select.html).

RabbitMQ phân biệt publisher confirms và consumer acknowledgements; vẫn có trường hợp gửi/nhận lại nên consumer cần chịu được trùng lặp. [Acknowledgements và confirms](https://www.rabbitmq.com/docs/confirms), [Reliability guide](https://www.rabbitmq.com/docs/reliability).

SQS tạm ẩn message đang được xử lý, cho phép gia hạn visibility timeout, nhưng standard queue vẫn có thể giao trùng. [Visibility timeout](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html).

Nếu dùng broker riêng, transactional outbox là một phương án cho khoảng hở giữa cập nhật database và phát message; việc gửi lại vẫn cần idempotency. [Transactional outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html).

**Đề xuất:** dùng bảng job PostgreSQL cho MVP hai tuần, worker là process riêng. Đây vẫn là hàng đợi công việc, với state và cơ chế phục hồi do ứng dụng quản lý. Giữ RabbitMQ/SQS và outbox trong phần phân tích đánh đổi; chưa triển khai thêm broker. Đây là đánh giá theo phạm vi hiện tại, không phải kết quả benchmark. Tính đúng chưa được xác lập cho đến khi xử lý finding review hiện tại.

## 3. Luồng xử lý đề xuất

1. Sau khi xác minh object đã upload hoàn tất, backend ghi trạng thái video và một job duy nhất trong cùng transaction database. Khóa duy nhất theo video và phiên bản xử lý ngăn callback lặp tạo job mới. [Unique constraints](https://www.postgresql.org/docs/current/ddl-constraints.html).
2. Worker claim job đủ điều kiện trong transaction ngắn, ghi lần chạy và quyền sở hữu có thời hạn (lease), rồi commit trước khi chuyển mã. Không giữ transaction hoặc row lock trong suốt quá trình chuyển mã.
3. Worker gia hạn lease bằng heartbeat, dùng thời gian database để tính hết hạn. Mỗi lần chạy ghi vào vùng output riêng, ví dụ `video-id/attempt-id/`, để không ghi đè kết quả của lần khác.
4. Worker kiểm tra output đầy đủ. Trong transaction ngắn, chỉ lần chạy còn quyền sở hữu hợp lệ mới được đánh dấu job thành công, video READY và trỏ đến bộ output được công bố. Không coi nhiều thao tác ghi object là một transaction storage.
5. Nếu worker mất quyền sở hữu hoặc mất kết nối đủ lâu để không gia hạn được, phải dừng công việc và không công bố. Kết quả của worker cũ không được phép thay thế kết quả đã chốt.
6. Nếu process chết, cơ chế phục hồi phát hiện lease hết hạn, đưa công việc về diện thử lại có chờ hoặc chuyển FAILED khi đủ 3 lần. Một lần claim để thực thi được tính một attempt; lỗi trước khi bắt đầu chuyển mã cũng cần được ghi nhận để tránh lặp vô hạn.
7. Lỗi đầu vào kết thúc ngay; lỗi tạm thời có thể retry với backoff hữu hạn. Chưa chốt số giây heartbeat, lease, backoff và timeout chuyển mã; chọn rồi kiểm chứng trên máy thực tế.
8. Cleanup chỉ dọn output không còn được tham chiếu và không thuộc lần chạy còn hoạt động; nguồn được giữ qua retry, chỉ đủ điều kiện dọn sau khi output đã được xác minh và READY được commit.

## 4. Những điểm cần giữ đúng

- `SKIP LOCKED` tránh hai transaction cùng claim một hàng tại một thời điểm; không tự giới hạn tổng số job chạy. Cần cơ chế điều phối một slot toàn hệ thống và chỉ chạy một runner chuyển mã trong MVP.
- Lease hết hạn không chứng minh process cũ đã chết. Token sở hữu chặn công bố từ worker cũ nhưng không tự dừng CPU đang chạy. Khi restart hoặc thu hồi job phải quản lý tiến trình chuyển mã con, không khởi chạy thay thế khi tiến trình cũ còn chạy trong mô hình local đã chọn.
- Đặt unique constraint cho job không bảo đảm tác động bên ngoài chỉ xảy ra một lần. Thực thi có thể lặp; output riêng cho từng attempt và cập nhật READY có điều kiện bảo vệ kết quả logic.
- Transaction database giải quyết nhất quán giữa video và job trong database, không bao gồm object storage. Vẫn cần phục hồi trường hợp object đã upload hoặc output đã ghi nhưng database chưa cập nhật.
- Cần phân biệt reservation cho upload đã nhận với job chờ thực tế để giữ giới hạn backlog khi nhiều upload hoàn tất. Thiết kế hiện tại dùng năm token bền vững, chuyển holder sang job/execution slot trong transaction; không chỉ đếm số hàng rồi tạo job mà không khóa/đặt chỗ. Regression test xác nhận claim thiếu reservation bị từ chối nguyên tử; đang chờ review độc lập.

Không cam kết FIFO tuyệt đối hoặc exactly-once execution. Kết quả mong muốn là công việc được thử lại có giới hạn và chỉ một bộ kết quả hợp lệ được công bố cho mỗi video/phiên bản xử lý.

## 5. Bài kiểm chứng trước khi coi là đạt

| Tình huống | Kết quả cần quan sát |
|---|---|
| Restart API/worker | Job đã commit vẫn còn và được xử lý |
| Callback lặp | Chỉ một job logic cho cùng video/phiên bản |
| Hai consumer tranh claim | Một hàng không bị claim đồng thời; cơ chế slot giữ giới hạn một runner |
| Dừng worker giữa xử lý | Thu hồi sau hết hạn, thử lại trong giới hạn, không để tiến trình chuyển mã cũ tiếp tục chạy |
| Worker cũ quay lại sau mất lease | Không gia hạn hoặc công bố được bằng token cũ |
| Output xong nhưng chưa commit READY | Có thể phục hồi/thử lại; output chưa công bố không bị coi là sẵn sàng |
| Lỗi đầu vào / lỗi tạm thời kéo dài | Lỗi đầu vào không retry; lỗi tạm thời tối đa 3 attempt rồi FAILED |
| Upload hoàn tất đồng thời lúc gần đầy | Không vượt giới hạn tiếp nhận/job chờ và không mất công việc đã nhận |
| Cleanup cùng lúc worker hoạt động | Bảo toàn output đang dùng, output đã công bố và nguồn cần cho retry |

**Bằng chứng hiện tại:** nghiên cứu queue đã góp phần định hướng baseline PostgreSQL/Knex. Test admission trên PostgreSQL thật đã chạy, nhưng review tái hiện claim không hợp lệ và rollback migration thất bại. Chưa có worker claim loop, heartbeat lease, retry recovery hay xử lý transcoding. Gate tiếp theo là sửa finding database; xem [tiến độ](../05-implementation/progress.md).
