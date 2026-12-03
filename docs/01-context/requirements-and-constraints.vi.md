# Video Streaming — Yêu cầu & Ràng buộc

**Trạng thái:** Đã thống nhất phạm vi MVP và chính sách vận hành. Stack hiện tại nằm trong [lựa chọn công nghệ](../04-decisions/technology-selection.vi.md). Kiểm tra môi trường và storage local đã đạt với cấu hình được thử. Sửa đổi PostgreSQL admission đã đạt suite hồi quy trong schema cô lập, đang chờ review độc lập; các tích hợp sau chưa hoàn tất. Ngưỡng hiệu năng cần đo baseline local.

Bối cảnh: [Xác định bài toán](problem-definition.vi.md). Bản tiếng Anh: [requirements-and-constraints.md](requirements-and-constraints.md).

## 1. Mục tiêu và ràng buộc

| Hạng mục | Ràng buộc đã thống nhất |
|---|---|
| Học tập | Cân bằng backend phân tán và media streaming |
| Thời gian | Tối đa 2 tuần, làm hằng ngày; chưa xác định số giờ mỗi ngày |
| Cách làm | AI hỗ trợ code; chủ dự án review, chạy thử và tìm hiểu kết quả |
| Backend | Người dùng chọn Node.js + TypeScript + Express; worker cũng dùng Node.js/TypeScript |
| Máy | Acer Aspire 7, CPU AMD chưa rõ model, RAM 16 GB |
| Môi trường | Có Docker/WSL2 |
| Dung lượng đĩa | Có thể dành khoảng 100 GB cho project |
| Cloud | Ưu tiên local, không tốn chi phí cloud; chỉ giả lập khi hữu ích và khả thi |
| UI | React + TypeScript tối giản cho upload, trạng thái và playback |

Ngân sách đĩa bao gồm file nguồn, media được tạo, file tạm, dữ liệu ứng dụng và hạ tầng phát triển. Đây là giới hạn tài nguyên, không phải mục tiêu cần dùng hết. Không bao gồm quyền xóa dữ liệu local ngoài project.

## 2. Giới hạn đầu vào và thử nghiệm local

- Kích thước file tối đa: 500.000.000 byte (500 MB hệ thập phân).
- Thời lượng tối đa: 300 giây.
- Sau khi chuẩn hóa rotation, cạnh dài của video hiển thị không vượt quá 1920 pixel và cạnh ngắn không vượt quá 1080 pixel, áp dụng cho cả nguồn ngang lẫn dọc (bao gồm 1080×1920). Giữ tỷ lệ khung hình và không upscale.
- Đầu vào ban đầu: container MP4 với video H.264, không có tiếng hoặc có một audio track AAC. Từ chối rõ HDR/high-bit-depth hoặc track không hỗ trợ; chốt điều kiện probe cụ thể bằng fixture trước khi làm worker.
- Clip phát triển thường ngày: 30–60 giây; dùng clip dài hoặc lớn hơn để kiểm tra giới hạn và phục hồi.
- Mục tiêu xem local: 1–3 người xem đồng thời. Cần thử nhiều lượt upload; chưa chốt số upload đồng thời cụ thể.
- Ban đầu chỉ chạy một job chuyển mã tại một thời điểm; các job đã tiếp nhận khác chờ xử lý.

Đây là mục tiêu triển khai local. Các kịch bản quy mô lớn trong tài liệu bài toán là bài tập thiết kế, không phải cam kết load test. Codec đầu vào thứ hai là phần mở rộng tùy chọn sau khi luồng chính hoạt động.

## 3. Yêu cầu chức năng và bằng chứng nghiệm thu

| ID | Yêu cầu | Bằng chứng nghiệm thu |
|---|---|---|
| FR-01 | Upload từng phần có thể thử lại độc lập; tiếp tục sau gián đoạn, kể cả reload trang | Ngắt upload hoặc reload; tiếp tục mà không gửi lại các phần đã được xác nhận hoàn tất |
| FR-02 | Kiểm tra media được hỗ trợ và các giới hạn trước khi chuyển mã | File mẫu hợp lệ được tiếp nhận; file sai hoặc vượt giới hạn bị từ chối với lý do rõ ràng |
| FR-03 | Xử lý bất đồng bộ và giới hạn số job chạy đồng thời | Hoàn tất upload không phải chờ chuyển mã; tối đa một job chuyển mã đang chạy, các job khác nằm chờ |
| FR-04 | Tạo hai mức chất lượng cho clip mẫu 1080p phù hợp; mục tiêu ban đầu là 360p và 720p. Không upscale đầu vào thấp hơn; tạo tối đa hai mức phù hợp với nguồn | Kiểm tra thông số output, phát được hai mức với clip 1080p và kiểm tra output của nguồn thấp hơn không bị upscale; chưa chốt cấu hình mã hóa |
| FR-05 | Hỗ trợ phát thích ứng bitrate và tua video | Giới hạn mạng theo điều kiện được ghi lại, quan sát tự chuyển chất lượng và ghi nhận buffering; tua được video đã sẵn sàng |
| FR-06 | Phục hồi công việc bị gián đoạn khi worker bị dừng | Dừng worker trong lúc xử lý rồi khởi động lại; cuối cùng job tạo ra video xem được. Chấp nhận xử lý lại toàn bộ video |
| FR-07 | Xử lý idempotent khi thông báo hoặc job được nhận lặp | Gửi lại cùng tác vụ logic; không tạo thêm video logic hoặc kết quả công bố mâu thuẫn |
| FR-08 | Chỉ công bố playback khi output cần thiết đã hoàn chỉnh | Dừng xử lý khi mới có output một phần; video không được đánh dấu sẵn sàng hoặc cung cấp để xem trước khi output cần thiết hợp lệ |
| FR-09 | Có cơ chế dọn upload bỏ dở và output của lần xử lý thất bại | Tạo upload dở dang và output thất bại; chạy cleanup, kiểm tra dữ liệu được dọn mà không ảnh hưởng dữ liệu đang hoạt động hoặc đã sẵn sàng |
| FR-10 | Hiển thị trạng thái upload, xử lý và playback cơ bản trên UI tối giản | Người dùng có thể upload, xem tiến độ/trạng thái hoặc lỗi và mở video đã sẵn sàng |

Hướng upload đã thống nhất là direct upload kết hợp multipart theo API S3. SeaweedFS đã qua kiểm tra tương thích local; resume sau reload có bằng chứng Chrome/PostgreSQL/SeaweedFS local và đang chờ review độc lập; vẫn cần đo giới hạn tài nguyên. PostgreSQL metadata/job là thiết kế đã chọn; sửa đổi admission đã qua review độc lập. Xem nghiên cứu [upload](../03-research/technical-research-upload.vi.md), [job](../03-research/technical-research-jobs.vi.md), [media](../03-research/technical-research-media.vi.md), [nhật ký quyết định](../04-decisions/technical-decisions.vi.md) và [tiến độ](../05-implementation/progress.md).

### 3.1 Chính sách vận hành đã thống nhất

| Hạng mục | Chính sách MVP |
|---|---|
| Trình duyệt | Kiểm chứng trên Chrome desktop; chưa cam kết tương thích mobile và trình duyệt khác |
| Truy cập | Thử nghiệm local, một người dùng; không làm đăng ký/đăng nhập |
| Backlog | Tối đa 5 job xử lý đang chờ và 1 job đang chạy. Từ chối phiên upload mới với lý do rõ ràng khi đủ số job chờ |
| Retry processing | Tối đa 3 lần chạy tổng cộng, tính cả lần đầu. Không retry đầu vào không hợp lệ; job hết lượt chuyển sang thất bại kết thúc |
| Hết hạn upload | Phiên chưa hoàn tất hết hạn sau 24 giờ không hoạt động; không cam kết resume sau khi hết hạn |
| Cleanup | Có lệnh chạy thủ công để dọn dữ liệu hết hạn và output của lần xử lý thất bại; phải bảo toàn dữ liệu đang hoạt động và đã sẵn sàng |
| Lưu file nguồn | Giữ đến khi xử lý thành công; có thể dọn sau đó. Xử lý lại sau khi nguồn đã bị dọn nằm ngoài MVP |

Các giá trị backlog, retry và hết hạn là mặc định vận hành đã thống nhất, chưa phải kết quả tối ưu từ benchmark. Cần thiết kế hành vi khi những upload đã tiếp nhận hoàn tất đồng thời để giữ giới hạn job chờ mà không âm thầm làm mất công việc đã nhận. Phải kiểm tra readiness xong trước khi file nguồn đủ điều kiện được dọn.

## 4. Đo đạc và thử nghiệm sự cố

Ghi đặc điểm clip mẫu, thông tin máy, cấu hình worker và điều kiện thử để có thể hiểu và lặp lại kết quả.

- Đo thời gian chờ, thời gian xử lý và CPU/RAM sử dụng.
- Đo thời gian bắt đầu xem, chất lượng được chọn và các lần buffering trong điều kiện mạng được ghi rõ.
- Theo dõi dung lượng đĩa, bao gồm output tạm và các lần xử lý thất bại.
- Thử gián đoạn upload/reload, dừng worker, công việc trùng lặp và cleanup output dở dang.
- Kiểm tra playback với 1–3 người xem đồng thời.

Chưa chốt ngưỡng đạt/không đạt về độ trễ, năng lực xử lý và tài nguyên cho đến khi đo baseline trên máy thực tế. Các kiểm tra chức năng về phục hồi và nhất quán phía trên vẫn bắt buộc ngay cả khi chưa có những ngưỡng này.

## 5. Các quyết định còn mở

Làm rõ những chi tiết ảnh hưởng đến triển khai trong bước hoàn thiện yêu cầu và nghiên cứu kỹ thuật:

- Kiểm tra đầu vào cụ thể và chọn rendition cho nguồn có độ phân giải thấp, tuân thủ không upscale.
- Bitrate, cấu hình codec, thời lượng segment và giao thức/player ABR.
- Cách nhận diện phiên để resume, kiểm tra từng phần và cách hoạt động upload gia hạn thời điểm hết hạn.
- Cách thực thi giới hạn backlog/tiếp nhận đã chốt, kể cả upload đã tiếp nhận; thời gian giữa các lần retry và phân loại lỗi có thể retry.
- Cách phát hiện upload hoàn tất và phục hồi khi storage/database lệch trạng thái.
- Kiểm tra readiness cụ thể, cơ chế công bố output, điều kiện dọn output thất bại và thời điểm dọn nguồn sau thành công.
- Cách khởi động/khởi động lại local và logs/metrics tối thiểu để quan sát các thử nghiệm bắt buộc.

Model CPU cụ thể và thời gian review mỗi ngày có thể giúp tinh chỉnh kế hoạch; chưa cần những thông tin này để ghi nhận phạm vi.

## 6. Ranh giới phạm vi và tiêu chí hoàn thành

Bắt buộc: prototype upload → xử lý → xem hoạt động hoàn chỉnh, bằng chứng nghiệm thu phía trên, quyết định thiết kế có phương án thay thế/đánh đổi và kết quả thực nghiệm có số liệu.

Tùy chọn sau khi luồng bắt buộc hoạt động: thử nghiệm cache hit/miss và giảm tải origin trên local; hỗ trợ thêm một codec đầu vào.

Chỉ thảo luận thiết kế: CDN toàn cầu và số người xem ở quy mô production. Production readiness không phải tiêu chí hoàn thành. Các loại trừ về livestream và tính năng nghiệp vụ YouTube khác vẫn giữ nguyên.

Bước tiếp theo: review độc lập phần resume trước khi triển khai complete và recovery upload. Sau đó kiểm chứng tiêu chí upload, worker và ABR. Resume đã có bằng chứng local nhưng chưa nghiệm thu trước khi review đóng. Nếu cần giảm phạm vi, phải ghi nhận rõ thay vì coi yêu cầu chưa kiểm chứng là hoàn thành.
