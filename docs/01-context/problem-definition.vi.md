# Video Streaming — Xác định bài toán & Nhật ký quyết định

**Trạng thái:** Đã review bài toán và thống nhất bộ yêu cầu MVP ban đầu. Xem [Yêu cầu & Ràng buộc](requirements-and-constraints.vi.md) để biết phạm vi hiện tại và các câu hỏi còn mở.

Đây là bản tiếng Việt tương ứng với `problem-definition.md`, dùng để review nội dung. Một số thuật ngữ kỹ thuật được giữ lại để thuận tiện tra cứu.

## 1. Mục tiêu dự án

Đây là dự án thực hành kỹ thuật, không phải bản sao đầy đủ của YouTube hay dự án chủ lực để đưa vào CV. Mục tiêu là phát triển chiều sâu kỹ thuật, kỹ năng thiết kế hệ thống (System Design) và khả năng phỏng vấn thông qua nghiên cứu, triển khai và thực nghiệm.

- Giữ phạm vi nghiệp vụ tối giản, tập trung vào chiều sâu kỹ thuật.
- Lựa chọn công nghệ phải dựa trên bài toán, yêu cầu, ràng buộc và các đánh đổi. Không bắt buộc dùng Java.
- Ưu tiên phát triển trên máy local, không phát sinh chi phí cloud; tìm hiểu tích hợp dịch vụ AWS thông qua môi trường giả lập khi khả thi.
- Giữ UI tối giản. Quỹ thời gian đã thống nhất là tối đa 2 tuần, làm hằng ngày; AI hỗ trợ code và chủ dự án review. Mốc này thay thế ước lượng ban đầu 4–6 tuần.

## 2. Phạm vi đã thống nhất

Xây dựng hệ thống video theo yêu cầu — Video on Demand (VOD) — cho phép người dùng tải video lên và người khác xem qua Internet mà không phải tải toàn bộ file trước khi bắt đầu xem.

Trong phạm vi: tải video lên, xử lý, phân phối và phát video.

Ngoài phạm vi: livestream, bình luận, lượt thích, đăng ký theo dõi, đề xuất nội dung, kênh, quảng cáo và các tính năng nghiệp vụ khác của YouTube.

## 3. Giải pháp cơ sở

Một backend đơn giản có thể nhận file MP4, lưu trữ và cung cấp URL để xem. Trình duyệt có thể phát video tương thích trong khi tiếp tục tải dữ liệu (progressive playback); HTTP Range Requests cho phép lấy một phần dữ liệu và tua video khi máy chủ và định dạng media hỗ trợ.

Đây là giải pháp hợp lệ trong những điều kiện phù hợp. Kiến trúc phức tạp hơn phải được chứng minh là cần thiết dựa trên yêu cầu thực tế, thay vì được chọn mặc định.

## 4. Các vấn đề kỹ thuật đã xác định

### 4.1 Khả năng tương thích thiết bị và trải nghiệm xem

- Khả năng phát: video tải lên có thể sử dụng định dạng hoặc codec mà thiết bị của người xem không hỗ trợ, khiến video không phát được.
- Trải nghiệm xem: video tương thích vẫn có thể bắt đầu chậm hoặc bị đứng hình. Một nguồn video có bitrate cao có thể không phù hợp với mạng chậm; băng thông khả dụng cũng có thể thay đổi trong lúc xem. Nếu tốc độ nhận dữ liệu không theo kịp tốc độ tiêu thụ dữ liệu video, bộ đệm có thể cạn và việc phát bị gián đoạn.

Khả năng tương thích và trải nghiệm xem cần có tiêu chí nghiệm thu riêng. Một file MP4 tương thích có thể đáp ứng việc phát cơ bản, nhưng chưa chắc đáp ứng kỳ vọng về thời gian bắt đầu xem hoặc mức độ gián đoạn khi điều kiện mạng thay đổi.

Các giải pháp đang cân nhắc: chuyển mã (transcoding), tạo nhiều phiên bản chất lượng (renditions), chia các phiên bản thành những đoạn media có ranh giới thời gian tương ứng, phát thích ứng bitrate (ABR), HLS hoặc MPEG-DASH. Chưa chốt codec, các mức bitrate, thời lượng mỗi đoạn hay giao thức.

### 4.2 Xử lý video và quản lý tài nguyên

Chuyển mã có thể mất nhiều phút hoặc lâu hơn và tiêu thụ đáng kể CPU, bộ nhớ. Nhiều lượt upload đồng thời có thể tạo ra lượng công việc vượt khả năng xử lý của hệ thống. Quá trình xử lý có thể thất bại giữa chừng.

Nếu lượng công việc đến liên tục vượt năng lực xử lý, số công việc tồn đọng (backlog) và thời gian chờ sẽ tăng. Xử lý bất đồng bộ tách công việc khỏi request, nhưng không loại bỏ giới hạn năng lực này. Cần xác định thời gian chờ chấp nhận được và cách hệ thống phản ứng khi chạm giới hạn xử lý hoặc giới hạn backlog.

**Quyết định đã thống nhất:** Xử lý video bất đồng bộ, tách khỏi request upload.

Các giải pháp đang cân nhắc: giới hạn số công việc xử lý đồng thời, worker độc lập, lưu công việc bền vững để có thể khôi phục sau sự cố, thử lại (retry), phục hồi và xử lý idempotent — thực hiện lại cùng một công việc không tạo thêm tác động ngoài ý muốn. Chưa chốt queue, môi trường chạy worker, cơ chế lập lịch hay đơn vị công việc cần thực hiện lại khi phục hồi.

### 4.3 Upload file lớn

Một lần upload file lớn có thể bị gián đoạn, khiến người dùng phải gửi lại dữ liệu. Cho toàn bộ dữ liệu video đi qua backend ứng dụng tiêu thụ băng thông và các tài nguyên khác, kể cả khi dùng streaming I/O.

Các giải pháp đang cân nhắc:

- Multipart upload: chia file thành nhiều phần có thể upload độc lập; thử lại từng phần và có thể upload song song.
- Resumable upload: lưu giữ hoặc khôi phục trạng thái phiên upload và những phần đã hoàn thành. Chỉ dùng multipart upload chưa bảo đảm có thể tiếp tục sau gián đoạn.
- Direct upload: client gửi dữ liệu trực tiếp đến object storage, còn backend quản lý quyền truy cập và metadata. URL ký sẵn có thời hạn (presigned URL) là một cơ chế có thể sử dụng.

Direct upload và multipart upload giải quyết các vấn đề độc lập, có thể kết hợp với nhau. Multipart upload của object storage khác với HTTP multipart/form-data.

Kịch bản minh họa: file 10 GB với tốc độ 20 Mbps mất khoảng 67 phút trong điều kiện lý tưởng; 100 lượt upload đồng thời ở tốc độ đó tạo ra 2 Gbps lưu lượng đi vào, cộng thêm lưu lượng đi ra tương đương nếu backend chuyển tiếp dữ liệu.

### 4.4 Vòng đời video và tính nhất quán trong hệ thống phân tán

Với direct upload, backend có thể không biết khi nào object đã được tạo. Client có thể ngắt kết nối trước khi thông báo; trạng thái giữa storage và database có thể lệch nhau. Sự kiện có thể bị trùng, đến trễ hoặc sai thứ tự; thành phần nhận và xử lý sự kiện cũng có thể gặp lỗi.

Các cơ chế xác nhận upload hoàn tất đang cân nhắc:

- Client gọi lại backend; backend kiểm tra object đã lưu.
- Backend kiểm tra định kỳ (polling).
- Storage phát sự kiện thông báo, có thể chuyển qua queue.
- Kết hợp xử lý theo sự kiện với đối soát định kỳ (reconciliation).

Với multipart upload, backend có thể đảm nhiệm thao tác hoàn tất upload. Tuy nhiên, vẫn có thể xảy ra lỗi sau khi storage hoàn tất nhưng trước khi database được cập nhật.

Vấn đề nhất quán cũng xuất hiện khi xử lý video hoàn tất hoặc được chạy lại:

- Worker có thể dừng sau khi mới ghi một phần rendition hoặc segment.
- Worker có thể ghi xong output nhưng lỗi trước khi cập nhật database.
- Job được thử lại có thể gặp output còn sót từ lần xử lý trước.
- URL xem video có thể được cung cấp khi output cần thiết chưa hoàn chỉnh.

Hệ thống cần định nghĩa rõ khi nào video sẵn sàng để xem, đồng thời có cách cung cấp cho người xem một bộ kết quả xử lý hợp lệ và nhất quán. Chưa chốt tiêu chí hoàn tất hay cơ chế công bố output; output dở dang không được vô tình coi là đã sẵn sàng.

Việc dọn dữ liệu cần tính đến upload bị bỏ dở, output chưa hoàn chỉnh của job thất bại, output cũ sau khi thử lại và file nguồn hoặc output không còn được hệ thống tham chiếu. Dung lượng đĩa local hữu hạn khiến việc lưu giữ và dọn dữ liệu cần được xem xét ngay cả khi không có tính năng cho người dùng xóa video. Chưa chốt chính sách lưu giữ.

Các cơ chế hỗ trợ đang cân nhắc: idempotency, retry, đối soát, hết hạn, dọn dữ liệu và kiểm soát việc công bố kết quả xử lý.

Vòng đời minh họa, chưa phải state machine được phê duyệt:

`UPLOADING → UPLOADED → PROCESSING → READY`

Ý nghĩa: đang upload → đã upload → đang xử lý → sẵn sàng để xem.

Các trạng thái ngoại lệ có thể gồm `EXPIRED` (hết hạn), `FAILED` (thất bại), với cơ chế thử lại có kiểm soát khi phù hợp.

### 4.5 Phân phối nội dung

Phục vụ video đã xử lý trực tiếp từ object storage là phương án khả thi. Tuy nhiên, khoảng cách địa lý, việc truyền lặp lại nội dung phổ biến và băng thông tiêu thụ tại nguồn (origin) có thể ảnh hưởng đến trải nghiệm xem và chi phí.

Phân phối toàn cầu và số lượng lớn người xem đồng thời hiện là các kịch bản thiết kế giả định, cho đến khi có yêu cầu chứng minh nhu cầu. Chưa chốt sử dụng CDN. Thử nghiệm local có thể tập trung đo cache hit, cache miss và mức giảm tải origin; phân phối toàn cầu có thể là bài tập System Design riêng tùy mục tiêu học tập.

Các giải pháp đang cân nhắc: CDN, cache tại edge, thời gian sống của cache (TTL), vô hiệu hóa cache và URL có phiên bản. Kiểm soát truy cập nội dung đã cache và hành vi khi xóa nội dung cần được thiết kế thêm.

Kịch bản minh họa: 10.000 người xem đồng thời ở 5 Mbps cần 50 Gbps băng thông đến người xem. Nếu 95% số byte được phục vụ từ cache, lưu lượng origin lý tưởng là 2,5 Gbps. CDN giảm tải origin; không loại bỏ nhu cầu băng thông đến người xem.

Reverse proxy cache chạy local có thể minh họa cache hit, cache miss và giảm tải origin, nhưng không tái hiện được mạng edge toàn cầu thực tế.

## 5. Nhật ký quyết định

Xem [Nhật ký quyết định kỹ thuật](../04-decisions/technical-decisions.vi.md) để đọc các phương án đã cân nhắc, lý do lựa chọn, đánh đổi và điều kiện xem xét lại. Bảng dưới đây là tóm tắt trạng thái.

| ID | Quyết định | Trạng thái |
|---|---|---|
| D-01 | Dự án thực hành kỹ thuật, không xây bản sao sản phẩm đầy đủ | Đã thống nhất |
| D-02 | Chỉ làm VOD; tối giản nghiệp vụ upload và xem video | Đã thống nhất |
| D-03 | Chọn công nghệ theo bài toán; không giới hạn ở Java | Đã thống nhất |
| D-04 | Ưu tiên local, không tốn chi phí cloud; tìm hiểu giả lập AWS | Đã thống nhất mục tiêu; cần kiểm tra tính khả thi |
| D-05 | Xử lý video bất đồng bộ | Đã thống nhất |
| D-06 | Chuyển mã, hai mức chất lượng và ABR | Đã thống nhất phạm vi MVP; thiết kế khởi đầu H.264/AAC + HLS VOD, chờ fixture/số đo để chốt encoder |
| D-07 | Direct upload kết hợp multipart theo API S3, thử lại và resume sau reload | Đã thống nhất hướng; SeaweedFS đã qua kiểm tra, resume có bằng chứng browser local và đang chờ review độc lập; tài nguyên còn chưa đo |
| D-08 | Phục hồi, idempotency, tiêu chí sẵn sàng và cleanup | Đã thống nhất hành vi MVP; thiết kế hiện tại dùng polling và ownership/reconciliation trong database, chưa triển khai |
| D-09 | CDN hoặc mô phỏng cache trên local | Cache local là phần mở rộng tùy chọn; phân phối toàn cầu là bài tập thiết kế |
| D-10 | SeaweedFS một node cho storage local | Chấp nhận cấu hình local đã thử; xem [bằng chứng storage](../05-implementation/experiments/local-runtime-and-storage.md) |

Baseline hiện tại trong [lựa chọn công nghệ](../04-decisions/technology-selection.vi.md) gồm Node.js + TypeScript + Express và React + TypeScript + Vite; ADR-012 giữ lịch sử Python đã bị thay thế. Bảng ban đầu phía trên giữ bối cảnh thảo luận. SeaweedFS đạt các bài kiểm tra local; sửa đổi PostgreSQL admission đã qua suite hồi quy và review độc lập. Chưa triển khai AWS S3/SQS thật hoặc có bằng chứng xử lý media.

## 6. Phát biểu bài toán

Xây dựng hệ thống VOD hỗ trợ upload và phát video đáng tin cậy với nhiều kích thước file, điều kiện mạng và khả năng thiết bị khác nhau; đồng thời giải quyết giới hạn tài nguyên xử lý, phục hồi sau lỗi, tính nhất quán của trạng thái phân tán và khả năng mở rộng phân phối nội dung.

## 7. Danh sách câu hỏi phạm vi

Bộ yêu cầu MVP đã được ghi tại [requirements-and-constraints.vi.md](requirements-and-constraints.vi.md). Danh sách dưới đây giữ bối cảnh câu hỏi cần xem lại nếu phạm vi thay đổi; đây không phải bước phải hoàn tất trước khi tiếp tục implementation.

Xác định yêu cầu chức năng và phi chức năng trước khi chọn kiến trúc:

- Định dạng đầu vào được hỗ trợ, giới hạn kích thước và thời lượng video.
- Kỳ vọng khi upload gián đoạn và khả năng tiếp tục upload.
- Khả năng tương thích playback, chất lượng, mục tiêu thời gian bắt đầu xem và mức độ gián đoạn do chờ dữ liệu.
- Năng lực xử lý, thời gian chờ trong hàng đợi chấp nhận được, thời gian hoàn tất và hành vi khi chạm giới hạn xử lý hoặc backlog.
- Phục hồi sau lỗi, tiêu chí sẵn sàng để xem, công bố output và kỳ vọng về lưu giữ/dọn dữ liệu.
- Lượng upload dự kiến, người xem đồng thời, dung lượng lưu trữ và băng thông.
- Bảo mật và kiểm soát truy cập: ai được upload hoặc xem, cách xử lý file không hợp lệ hoặc vượt giới hạn.
- Tính sẵn sàng và khả năng quan sát hệ thống (observability).
- Năng lực phần cứng local, ràng buộc không tốn chi phí cloud và giới hạn công cụ giả lập.
- Ranh giới MVP rõ ràng và tiêu chí nghiệm thu đo lường được.

Các con số phía trên là kịch bản học tập, chưa phải yêu cầu năng lực đã được phê duyệt. Các mục tiêu thử nghiệm local và giả định production cần được tách rõ.

## 8. Quy trình thực hiện đề xuất

Xác định bài toán → Yêu cầu & Ràng buộc → Nghiên cứu kỹ thuật → Thiết kế hệ thống → Lựa chọn công nghệ → Triển khai → Đo hiệu năng & Thử nghiệm sự cố → Tổng kết và rút kinh nghiệm.

Kết quả học tập cuối cùng nên gồm prototype hoạt động được, tài liệu thiết kế, các quyết định kiến trúc kèm phương án thay thế và đánh đổi, cùng kết quả thực nghiệm có số liệu. Mức độ sẵn sàng vận hành production không phải tiêu chí hoàn thành dự án.
