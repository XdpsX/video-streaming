# Nhật ký quyết định kỹ thuật

Tài liệu này giữ lại lý do lựa chọn để đọc lại sau khi triển khai, khi đã có trải nghiệm thực tế. [Bản tiếng Anh](technical-decisions.md).

## 1. Cách ghi nhận từ đây

Mỗi quyết định kỹ thuật hoặc công nghệ đáng kể phải có: bài toán, bối cảnh/ràng buộc, các phương án đã cân nhắc, lựa chọn và lý do, đánh đổi, cách kiểm chứng và điều kiện cần xem xét lại. Viết phần giải thích dễ hiểu trước chi tiết kỹ thuật; gắn với code và kết quả thử nghiệm khi chúng tồn tại.

- **Đã chốt:** đã thống nhất hướng hoặc chính sách; ghi rõ phạm vi chốt.
- **Chọn để kiểm chứng:** đồng ý thử ứng viên; chưa chứng minh đáp ứng yêu cầu.
- **Đề xuất:** đang nghiêng về phương án này; chưa chốt.
- **Còn mở:** chưa chọn phương án.
- **Chọn cho triển khai ban đầu:** agent đã lựa chọn theo phạm vi được giao; chưa đồng nghĩa kiểm chứng đạt.
- **Được thay thế:** quyết định cũ được giữ lại và liên kết sang quyết định mới cùng lý do thay đổi.

Trạng thái lựa chọn và bằng chứng kiểm chứng là hai thông tin riêng. Đã chốt không đồng nghĩa với đã triển khai hoặc test đạt. Khi đổi hướng, không xóa lý do cũ; thêm diễn biến và kết quả mới. Phân biệt phương án chưa phù hợp hiện tại với phương án sai nói chung.

Agent chịu trách nhiệm nghiên cứu, đề xuất, triển khai và kiểm chứng trong phạm vi được giao. Không yêu cầu chủ dự án phê duyệt từng cơ chế kỹ thuật chưa hiểu; hỏi khi cần quyết định về mục tiêu, trải nghiệm, chi phí hoặc thay đổi phạm vi. Chưa chốt số lượng DBMS; mỗi thành phần bổ sung phải có vai trò và lợi ích cụ thể.

## 2. Danh mục

| ID | Nội dung | Trạng thái |
|---|---|---|
| ADR-001 | Xử lý video bất đồng bộ | Đã chốt hướng |
| ADR-002 | Direct upload kết hợp multipart và resume | Đã chốt hướng |
| ADR-003 | SeaweedFS một node cho storage local | Chấp nhận với cấu hình đã thử; hành vi storage khác còn chưa kiểm chứng |
| ADR-004 | Bảng job PostgreSQL so với broker riêng | Đã chọn; sửa đổi admission đạt test hồi quy, chờ review độc lập |
| ADR-005 | Chuẩn bị nhiều mức chất lượng và phát ABR | Đã chốt hành vi; công cụ/giao thức còn mở |
| ADR-006 | FFmpeg/ffprobe cho xử lý và kiểm tra media | Chọn làm công cụ ban đầu; chưa triển khai |
| ADR-007 | HLS và hls.js cho playback MVP | Chọn làm thiết kế ban đầu; chưa triển khai |
| ADR-008 | Backend có module và worker riêng; chưa tách microservices | Đã chốt hướng kiến trúc |
| ADR-009 | Đặt chỗ trước cho upload và giữ slot khi retry | Đã chọn; sửa đổi claim đạt test hồi quy, chờ review độc lập |
| ADR-010 | Tách video, phiên upload, job và attempt | Đã chốt hướng mô hình dữ liệu |
| ADR-011 | HTTP/JSON, polling và thao tác ghi có thể gọi lại an toàn | Đã chốt hướng API; route chưa triển khai |
| ADR-012 | Baseline Python/FastAPI, PostgreSQL và bộ công nghệ triển khai | Được thay thế bởi ADR-013; giữ lý do lịch sử |
| ADR-013 | Node.js + TypeScript + Express | Backend đã chốt; pin thư viện database đã ghi, tích hợp rộng còn thiếu |
| ADR-014 | Tổ chức docs theo nhóm và Mermaid dùng chung | Đã tổ chức tài liệu |
| ADR-015 | Vòng đời tài liệu bền vững | Đã chốt |
| ADR-016 | Frontend React + TypeScript + Vite | Đã chọn; UI upload ban đầu và resume sau reload đã triển khai, resume chờ review độc lập |

Các mục giữ lại phương án và quyết định qua thời gian. ADR-012 là lịch sử đã được thay thế; ADR-013 ghi stack backend, ADR-015 quy định vòng đời docs, ADR-016 ghi lựa chọn frontend. Trạng thái lựa chọn và bằng chứng triển khai là hai thông tin riêng.

## ADR-001 — Xử lý video bất đồng bộ

**Bài toán dễ hiểu:** upload xong không nên phải giữ request chờ hệ thống chuẩn bị video; nếu việc chuẩn bị thất bại, cần biết để làm lại.

**Bối cảnh:** máy RAM 16 GB, giới hạn một job chuyển mã đang chạy; cần học recovery và hoàn thành trong hai tuần.

**Phương án:** xử lý ngay trong request upload; hoặc lưu công việc rồi xử lý bất đồng bộ.

**Quyết định và lý do:** chọn bất đồng bộ để tách thời gian upload khỏi thời gian xử lý và quản lý số công việc chạy. Người dùng xem trạng thái và mở video khi sẵn sàng.

**Đánh đổi:** phải quản lý job, trạng thái và phục hồi. Bất đồng bộ không tự làm chuyển mã nhanh hơn hay giải quyết backlog quá tải. Công cụ lưu/giao job chưa chốt.

**Kiểm chứng:** upload không chờ chuyển mã; dừng worker rồi khởi động lại vẫn xử lý được công việc đã nhận. **Xem xét lại:** nếu phạm vi đổi sang chỉ phục vụ file đã chuẩn bị sẵn và bỏ yêu cầu xử lý.

## ADR-002 — Direct multipart upload và resume

**Bài toán dễ hiểu:** mất mạng không nên khiến người dùng phải gửi lại toàn bộ file; backend không cần chuyển tiếp mọi byte video.

**Phương án đã cân nhắc:** backend nhận file nguyên khối (baseline); tự xây API upload từng phần; dùng tus; hoặc client upload multipart trực tiếp đến object storage.

**Quyết định và lý do:** chọn hướng cuối theo API S3 để thực hành retry từng phần, quản lý phiên và tách luồng dữ liệu khỏi backend, phù hợp mục tiêu tìm hiểu cách tích hợp AWS.

**Vì sao chưa chọn các hướng khác:** baseline chưa đáp ứng resume đã chốt; API tự xây kéo theo tự thiết kế giao thức; tus là lựa chọn resumable hợp lệ nhưng hiện ưu tiên học multipart của storage. Đây là ưu tiên học tập, chưa có benchmark chứng minh hướng nào nhanh hơn.

**Đánh đổi:** thêm quản lý phiên, URL tạm, CORS và nhất quán storage/database. Multipart không tự giải quyết resume sau reload. Sau khi mất phản hồi tạo phiên, UI khôi phục title và request key đã lưu; xác minh nội dung file chọn lại bằng SHA-256 toàn file; đối chiếu storage sau PUT không rõ kết quả trước khi retry. Các sửa đổi này đang chờ review độc lập lại.

**Kiểm chứng:** Chrome local xác nhận ngắt/reload chỉ gửi phần thiếu và đối soát storage tìm thấy part đã PUT thành công nhưng mất response. Mất response complete vẫn chưa kiểm chứng. **Xem xét lại:** storage local không đáp ứng hoặc chi phí tích hợp vượt quỹ thời gian. [Nghiên cứu và nguồn](../03-research/technical-research-upload.vi.md) và [bằng chứng resume](../05-implementation/experiments/upload-resume.md).

## ADR-003 — SeaweedFS để kiểm chứng local

**Bài toán dễ hiểu:** cần một kho video chạy local, giữ được dữ liệu và cung cấp những API upload cần thiết, không tốn cloud.

**Phương án đã đối chiếu:** LocalStack, SeaweedFS, Adobe S3Mock và Moto.

**Lựa chọn hiện tại:** SeaweedFS 4.55 một node với volume local bền vững cho storage của project. Các kiểm tra Chrome đã ghi nhận multipart ba phần, ETag/CORS, byte/SHA-256 khớp, URL bị sửa/hết hạn bị từ chối và object còn sau restart. Bằng chứng resume riêng bao gồm reload/chọn lại và đối soát part trên cấu hình local này; giới hạn tài nguyên và mọi hành vi S3 vẫn chưa được kiểm chứng. Xem [thực nghiệm storage](../05-implementation/experiments/local-runtime-and-storage.md) và [bằng chứng resume](../05-implementation/experiments/upload-resume.md).

**Vì sao chưa ưu tiên các hướng khác:** bảng gói LocalStack hiện không có local persistence trong Hobby; S3Mock không kiểm tra chữ ký/thời hạn URL và không chính thức hỗ trợ tái dùng dữ liệu qua restart; persistence của Moto chưa được xác minh. Không coi việc chưa xác minh là bằng chứng Moto không làm được.

**Đánh đổi:** tương thích API S3 không đồng nghĩa tái hiện toàn bộ AWS; thêm một dịch vụ và phải đo tài nguyên thực tế.

**Còn cần kiểm chứng:** review độc lập resume browser, abort/recovery và đo tài nguyên. **Xem xét lại:** các bài thử này không đạt hoặc cấu hình vượt khả năng máy/quỹ thời gian. [Nghiên cứu](../03-research/technical-research-upload.vi.md).

## ADR-004 — Đề xuất bảng job PostgreSQL

**Bài toán dễ hiểu:** cần một sổ công việc bền vững để worker lấy việc và làm lại sau sự cố, đồng thời hạn chế tạo trùng.

**Phương án đã cân nhắc:** bảng job trong PostgreSQL; RabbitMQ + database; SQS + database.

**Quyết định và lý do:** metadata và job trong cùng PostgreSQL, worker riêng, nhằm giảm số dịch vụ và ghi video/job trong cùng transaction. Giới hạn hai tuần và tải local nhỏ là cơ sở của lựa chọn. Sửa đổi admission hiện đã đạt test hồi quy PostgreSQL trong schema cô lập; cần review độc lập trước khi chấp nhận.

**Vì sao chưa ưu tiên broker riêng:** thêm cấu hình, kiểm chứng và khoảng hở giữa ghi database với gửi message; có thể phải dùng outbox. Broker vẫn hữu ích nếu mục tiêu chuyển sang học messaging hoặc yêu cầu giao nhận phức tạp hơn.

**Đánh đổi:** ứng dụng tự làm claim, lease, heartbeat, retry và kiểm soát tiến trình chuyển mã. PostgreSQL không tự biến thành job system hoàn chỉnh. Không khẳng định một DBMS luôn đủ; đề xuất này chưa quyết định toàn bộ nhu cầu dữ liệu.

**Kiểm chứng:** crash/restart, trùng job, mất lease, worker cũ quay lại và công bố READY đúng. **Xem xét lại:** muốn ưu tiên broker, cần nhiều consumer/routing, hoặc quản lý queue tự xây không còn phù hợp. [Thiết kế nháp và nguồn](../03-research/technical-research-jobs.vi.md).

## ADR-005 — Nhiều mức chất lượng và ABR

**Bài toán dễ hiểu:** bản video rõ nhưng nặng có thể không phù hợp mạng yếu; cần trình phát chọn bản phù hợp khi điều kiện mạng thay đổi.

**Các hướng đã thảo luận:** phát một MP4 tương thích theo baseline; hoặc chuẩn bị nhiều mức chất lượng và đóng gói để phát thích ứng.

**Quyết định và lý do:** đã thống nhất hành vi nhiều mức chất lượng và ABR để thực hành media streaming. Dùng clip mẫu 1080p nghiệm thu hai mức 360p/720p; không upscale nguồn thấp hơn.

**Đánh đổi:** tốn thêm CPU, đĩa, thời gian xử lý và phải chuẩn bị output phù hợp cho chuyển chất lượng. Một MP4 vẫn là baseline hợp lệ nếu yêu cầu trải nghiệm đơn giản hơn, nhưng chưa đủ cho mục tiêu ABR của project.

**Còn mở:** bitrate, encoder settings và kết quả đo. HLS/FFmpeg là baseline công nghệ hiện tại ở ADR-006/007; segment khoảng bốn giây là điểm bắt đầu thử nghiệm, chưa phải kết luận hiệu năng. [Nghiên cứu media](../03-research/technical-research-media.vi.md).

**Kiểm chứng:** phát/tua được, tự chuyển chất lượng trong thử nghiệm mạng và ghi buffering. **Xem xét lại:** kết quả máy thực tế buộc giảm phạm vi; phải ghi nhận rõ thay đổi yêu cầu. [Yêu cầu liên quan](../01-context/requirements-and-constraints.vi.md).

## ADR-006 — FFmpeg và ffprobe

**Bài toán:** cần công cụ chuẩn bị video và đọc thông tin thật trong file để kiểm tra đầu vào/output.

**Phương án:** dùng FFmpeg để chuyển mã và đóng gói, ffprobe để kiểm tra; hoặc thêm Shaka Packager sau bước chuyển mã.

**Lựa chọn/lý do:** FFmpeg/ffprobe cho pipeline MVP, giữ số công cụ ít và hỗ trợ các vai trò cần thiết. Chưa cần packager riêng khi chỉ một giao thức, hai mức chất lượng và không có yêu cầu DRM.

**Đánh đổi:** phải quản lý lệnh, tài nguyên, timeout và tiến trình con; một process chuyển mã vẫn có thể chiếm nhiều CPU. Không tuyên bố nhanh hơn phương án khác khi chưa đo.

**Kiểm chứng:** fixture có/không audio, độ phân giải, output đầy đủ, kill/retry và CPU/RAM chưa chạy. **Xem xét lại:** phát sinh yêu cầu đóng gói chuyên biệt hoặc thử nghiệm không đạt. [So sánh, nguồn và bài thử](../03-research/technical-research-media.vi.md). Chưa pin FFmpeg vì worker media chưa được triển khai.

## ADR-007 — HLS và hls.js

**Bài toán:** trình phát trên Chrome cần đọc được nhiều mức chất lượng, tự chọn mức và tua video.

**Phương án:** HLS + hls.js; DASH + player phù hợp như Shaka; cả hai giao thức; hoặc tự viết ABR. Shaka cũng có thể phát HLS.

**Lựa chọn/lý do:** HLS + hls.js, dùng thuật toán ABR sẵn có, tập trung vào một pipeline. Không chọn DASH đồng thời vì chưa có yêu cầu cần hai giao thức. Shaka vẫn hợp lệ nhưng khả năng nhiều giao thức chưa cần cho MVP; tự viết ABR vượt trọng tâm hiện tại.

**Cấu hình khởi đầu đề xuất:** segment MPEG-TS, tránh thêm file khởi tạo fMP4 ở bản đầu; fMP4 là phương án thay thế hợp lệ. Khoảng 4 giây/segment chỉ dùng bắt đầu đo, bitrate chưa chốt. Không có kết luận hiệu năng giữa các định dạng.

**Đánh đổi:** chưa học triển khai DASH; phụ thuộc môi trường browser và thư viện; vẫn phải chuẩn bị segment đúng và cấu hình CORS/phân phối.

**Kiểm chứng:** Chrome, tua, mạng nhanh/chậm, chất lượng thực sự được phát và buffering chưa chạy. **Xem xét lại:** thêm nền tảng/giao thức hoặc không đạt test. [Nguồn và bài thử](../03-research/technical-research-media.vi.md). Chưa thêm hls.js vào frontend.

## ADR-008 — Backend có module và worker riêng

**Bài toán:** tách công việc tốn CPU khỏi request, đồng thời giữ hệ thống đủ nhỏ để triển khai/học trong hai tuần.

**Phương án:** tất cả chạy trong một process; backend và worker riêng nhưng chung codebase/module; hoặc chia nhiều microservice cho upload/video/job.

**Quyết định/lý do:** phương án giữa, giữ ranh giới trách nhiệm mà giảm cấu hình giao tiếp và vận hành. API và worker là hai process trong cùng repository; có thể chia sẻ module/image và dùng chung CPU/RAM máy. Restart riêng giúp kiểm chứng recovery nhưng cần ownership bền vững và giám sát process con. Ngôn ngữ và DBMS được ghi ở các quyết định sau.

**Đánh đổi:** chia sẻ code/schema cần kỷ luật; chưa luyện triển khai microservices đầy đủ. **Kiểm chứng:** worker lỗi không làm mất job, API vẫn trả trạng thái khi tài nguyên được giới hạn hợp lý. **Xem xét lại:** có nhu cầu triển khai/scale/đội ngũ độc lập thực tế. [Thiết kế tổng thể](../02-design/system-design.vi.md).

## ADR-009 — Đặt chỗ upload và giữ slot qua retry

**Bài toán:** nhiều upload hoàn tất cùng lúc không được vượt 5 job chờ; job đang chạy thất bại cũng không được chen vào hàng đợi đã đầy.

**Phương án:** chỉ đếm backlog lúc tạo phiên; kiểm tra lại lúc complete nhưng có thể từ chối công việc đã nhận; hoặc đặt chỗ bền vững ngay lúc tiếp nhận.

**Quyết định/lý do:** đặt chỗ trong ngân sách 5 chỗ chờ, chuyển holder từ session sang job mà không thêm sức chứa. Khi bắt đầu chạy, chuyển sang slot thực thi duy nhất; giữ slot này qua thời gian chờ retry để không tạo hàng đợi vượt giới hạn. Implementation hiện có lỗi đã tái hiện: claim được job không có reservation. Cần sửa và kiểm tra hồi quy invariant này trước khi nghiệm thu.

**Đánh đổi:** upload chậm giữ chỗ lâu; retry làm các job sau phải chờ; cần expiration và cập nhật capacity nguyên tử. Giữ slot qua retry là thiết kế đã chọn, nhưng retry chưa được triển khai/kiểm chứng.

**Kiểm chứng:** tạo/complete đồng thời, job lỗi khi đủ 5 chỗ chờ, restart và cleanup không rò reservation/slot. **Xem xét lại:** cần fairness/throughput cao hơn; có thể thiết kế lại retry capacity hoặc admission. [Chi tiết](../02-design/system-design.vi.md).

## ADR-010 — Tách vòng đời video, upload và xử lý

**Bài toán:** một video có thể upload xong nhưng chưa hợp lệ, xử lý nhiều lần hoặc để lại output dở dang. Cần phục hồi mà không làm người dùng thấy nhiều video trùng.

**Phương án:** một bản ghi/trạng thái gộp; hoặc các nhóm video, upload session, job và attempt có liên kết.

**Đề xuất/lý do:** tách các vòng đời, giữ một job logic cho mỗi video/phiên bản, lưu từng attempt và công bố bằng con trỏ đến output đã xác minh. Có thể giải thích từng sự cố mà không ghi đè mất lịch sử lần chạy.

**Đánh đổi:** nhiều bản ghi và quy tắc chuyển trạng thái hơn, cần cập nhật điều phối nguyên tử. Không suy ra mỗi nhóm cần một database; schema vật lý hiện tại dùng PostgreSQL. Nếu tách kho điều phối phải thiết kế lại tính nhất quán.

**Kiểm chứng:** đã chạy PostgreSQL test cho replay create, admission đồng thời và claim; review độc lập phát hiện đường claim thiếu reservation và lỗi rollback migration. Route chưa triển khai. Xem [lần chạy ban đầu](../05-implementation/experiments/database-admission.md) và [review](../05-implementation/experiments/database-admission-review.md). **Xem xét lại:** thay đổi yêu cầu thay nguồn/xử lý lại hoặc chi phí mô hình vượt phạm vi. [Mô hình cụ thể](../02-design/data-and-states.vi.md).

## ADR-011 — API điều phối HTTP/JSON và polling

**Bài toán:** browser cần điều khiển upload, quan sát xử lý và phục hồi khi mất phản hồi mà không tạo công việc trùng.

**Phương án:** HTTP/JSON và polling; HTTP kết hợp server-sent events; WebSocket cho cập nhật hai chiều. Với thao tác tạo phiên, có thể tạo lại sau timeout hoặc giữ request key để tìm lại cùng kết quả.

**Quyết định/lý do:** HTTP/JSON và polling, request key bền vững cho create, complete idempotent theo session. Ghi ý định complete trước khi trả `202` rồi tiếp tục bằng tác vụ điều phối. Đủ cho trạng thái upload/xử lý local và không cần quản lý kết nối cập nhật lâu dài.

**Đánh đổi:** polling thêm request và có độ trễ; phải quản lý key, trạng thái trung gian và recovery đúng. SSE vẫn là lựa chọn nếu sau này cần cập nhật tức thời; WebSocket chưa có nhu cầu hai chiều riêng.

**Kiểm chứng:** mất phản hồi/reload, key cùng/khác payload, hoàn tất khi đóng tab, không gia hạn phiên bằng GET. **Xem xét lại:** nhiều client, độ trễ cập nhật hoặc tải polling không đạt. [Hợp đồng, nguồn HTTP và bài thử](../02-design/api-contract.vi.md). Chưa triển khai endpoint.

## ADR-012 — Chọn bộ công nghệ triển khai ban đầu

**Diễn biến:** đã được ADR-013 thay thế sau khi người dùng cho biết không thích Python và chọn Node.js + TypeScript + Express. Nội dung bên dưới giữ nguyên lý do lựa chọn trước đó để đọc lại, không phải baseline hiện hành.

**Bài toán:** ghép các vai trò đã thiết kế thành một hệ thống triển khai được trên RAM 16 GB/100 GB đĩa trong hai tuần, cân bằng backend và media; chủ dự án học qua chạy thử thay vì phải duyệt từng công nghệ.

**Lựa chọn:** Python/FastAPI; PostgreSQL cho metadata/job; SQLAlchemy/Psycopg/Alembic; worker Python riêng; SeaweedFS chờ kiểm chứng; Boto3; FFmpeg/ffprobe; HLS/hls.js; vanilla TypeScript/Vite; Docker Compose. Media đọc qua API có kiểm tra publication, static frontend do API phục vụ. Chưa pin phiên bản.

**Phương án thay thế:** Java/Spring, Node/TypeScript hoặc Go cho backend; SQLite/RDBMS server khác hoặc nhiều DBMS; broker riêng; framework frontend; direct media read/reverse proxy. [Bảng so sánh và nguồn](technology-selection.vi.md).

**Lý do:** ưu tiên tích hợp và kiểm chứng correctness trong thời gian giới hạn. Một kho điều phối giữ transaction metadata/job; FFmpeg làm việc media; thêm dịch vụ khi có nhu cầu đo được. Chưa có yêu cầu bắt buộc DBMS thứ hai hoặc broker.

**Đánh đổi:** quản lý queue/recovery do ứng dụng chịu trách nhiệm; không luyện Spring/Go/messaging framework trong baseline; media qua API tiêu tốn tài nguyên và cần streaming đúng. Lựa chọn không chứng minh Python/PostgreSQL tốt nhất cho mọi quy mô.

**Kiểm chứng:** các spike storage/database/media và browser, pin phiên bản, đo tài nguyên, sau đó nghiệm thu luồng dọc và lỗi. **Xem xét lại:** tích hợp không đạt, yêu cầu học thay đổi, tài nguyên hoặc thời gian không phù hợp. Giữ ADR-004/006/007/008/009/010/011 làm lý do lịch sử, không xóa các phương án trước đó. Đây là lựa chọn triển khai của agent, không ghi nhận như một lượt người dùng phê duyệt từng sản phẩm.

## ADR-013 — Node.js + TypeScript + Express

**Bài toán/bối cảnh:** lựa chọn ngôn ngữ phải hỗ trợ động lực học trong dự án thực hành. Người dùng không thích Python, đã dùng Java nhiều và chọn rõ Node.js + TypeScript + Express. Baseline trước chưa tính đến sở thích này.

**Quyết định:** dùng Node.js/TypeScript/Express cho API và Node.js/TypeScript process riêng cho worker. Dùng PostgreSQL/job table, SeaweedFS theo cấu hình local đã thử, FFmpeg/ffprobe, HLS/hls.js và Compose. Các phiên bản phụ trợ đã pin trong manifest/lockfile; kiểm chứng tích hợp/media rộng vẫn còn thiếu. Chưa có benchmark.

**Thư viện phụ trợ:** Express 5 và Knex/pg hiện có; migration dùng API chương trình của Knex. AWS SDK JavaScript v3 là client storage dự kiến. Vitest/Playwright là lựa chọn test dự kiến, chưa cài. Không đổi ngầm Express thành NestJS/Fastify. Chưa dùng ORM; cần nhìn rõ transaction/locking trong phần học job/recovery.

**Phương án/lý do thay đổi:** Python/FastAPI được rút do không phù hợp sở thích; Java/Spring không phải trải nghiệm mới người dùng muốn; Go/Rust vẫn là lựa chọn kỹ thuật có thể thực hiện nhưng không được người dùng ưu tiên. Không có kết luận ngôn ngữ nào tốt hơn nói chung; yêu cầu upload/job/media không bắt buộc Python.

**Đánh đổi:** Express cần khai báo validation/error/OpenAPI riêng; TypeScript không thay runtime validation. Phải giữ event loop không bị chặn, dùng stream với backpressure và quản lý process FFmpeg đúng. Async/Promise không làm công việc bền vững; trạng thái vẫn phải lưu database.

**Kiểm chứng:** kiểm tra transaction cùng connection, claim/race/retry, SDK multipart/presign/CORS, streaming và child process/heartbeat, sau đó chạy các spike/acceptance đã có. **Xem xét lại:** bằng chứng tích hợp/tài nguyên cho thấy cần điều chỉnh; không tự đổi ngôn ngữ trái lựa chọn người dùng. [Baseline cập nhật và nguồn](technology-selection.vi.md).

## ADR-014 — Tổ chức tài liệu và bàn giao triển khai

**Bài toán:** nhiều file ở root, thiết kế vẫn có điểm chưa đủ cụ thể để code, và chủ dự án cần đọc lại bằng diagram/bằng chứng sau khi triển khai.

**Phương án:** giữ file phẳng và giao toàn project một lần; hoặc nhóm docs theo bối cảnh/thiết kế/nghiên cứu/quyết định/triển khai, có index và chia mốc kiểm chứng.

**Quyết định/lý do:** chọn phương án nhóm docs, chuyển và sửa liên kết các cặp EN/VI. Mermaid dùng một nguồn chung trong repo để version cùng code và tránh hai bản hình lệch nhau; chưa cần tạo file Figma hay ảnh vẽ thủ công. Implementation plan ghi đầu ra, phụ thuộc và gate; reviewer đối chiếu bằng chứng thực tế.

**Đánh đổi:** đường dẫn cũ thay đổi; link nội bộ cần dẫn qua docs index. Mermaid cần viewer hỗ trợ. Cặp EN/VI cần đồng bộ khi thay thiết kế. Mặc định kỹ thuật lâu dài phải nằm trong design phù hợp; handoff chỉ trỏ link thay vì là nơi duy nhất giải thích.

**Kiểm chứng:** link docs và cú pháp Mermaid đã được kiểm tra; runtime evidence được lưu trong báo cáo thực nghiệm. **Xem xét lại:** tài liệu quá lớn cần tách từng ADR hoặc cần SVG cho nơi không render Mermaid. [Index](../README.md), [plan](../05-implementation/implementation-plan.vi.md), [handoff](../05-implementation/implementation-handoff.md).

## ADR-015 — Vòng đời tài liệu bền vững

**Bài toán:** thiết kế lâu dài phải còn dễ hiểu sau khi xóa plan, issue hoặc thay người/model thực hiện.

**Quyết định:** context, design/API, quyết định, nghiên cứu và hướng dẫn chạy nằm cùng codebase, giải thích hành vi hiện tại, lý do, bằng chứng và giới hạn. Plan/handoff điều phối task có phạm vi và trỏ tới nguồn bền vững; progress chỉ lưu trạng thái/link; experiment giữ kết quả tái hiện được, gồm cả lỗi/finding chưa xử lý. Đặt tên file/heading lâu dài theo nghiệp vụ/hành vi, không theo milestone, issue hoặc người thực hiện. [AI-assisted SDLC trong AGENTS.md](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session) là quy trình chuẩn.

**Đánh đổi:** một số nội dung cần cặp EN/VI nên phải cập nhật đồng bộ và rà link. Evidence lịch sử tách khỏi thiết kế hiện tại; ADR tóm tắt quyết định và trỏ tới nghiên cứu để tránh lặp nội dung.

**Kiểm chứng:** index nêu rõ nguồn/vòng đời; khi sửa docs thì kiểm tra cặp EN/VI và link local. Chỉ thu hồi file điều phối sau khi mọi quyết định/evidence riêng của nó đã có nguồn chính và link cũ được sửa.

## ADR-016 — Frontend React + TypeScript + Vite

**Bài toán:** tổ chức UI upload, trạng thái và playback theo cách dễ học, có ranh giới rõ.

**Quyết định:** dùng React + TypeScript + Vite. Build static assets để Express phục vụ; chỉ dùng Vite dev server khi phát triển. Tách component hiển thị khỏi module upload/resume, tính hash incremental và vòng đời player. Dùng hls.js khi đến playback. Không thêm runtime service.

**Phương án/lý do:** vanilla TypeScript ít dependency hơn nhưng tự điều phối DOM/state nhiều hơn; Vue cũng phù hợp; Angular chưa có mục tiêu học riêng. Mô hình component/state của React phù hợp UI upload và trạng thái dự kiến. Đây là đánh giá phù hợp, không phải benchmark hay kết luận React luôn tốt hơn. Chưa cần Next.js/SSR, Redux hoặc bộ UI component nếu chưa có nhu cầu thực tế.

**Trạng thái/kiểm chứng:** lựa chọn đã chốt; hiện chưa cài dependency React và chưa có UI behavior. Chỉ chọn phiên bản hỗ trợ tương thích và pin manifest/lockfile sau khi đạt cổng database trước đó. Kiểm tra hash không chặn UI thread và dùng bộ nhớ hữu hạn; dọn đúng tài nguyên player khi lifecycle thay đổi.

## ADR-017 — Trách nhiệm layer rõ và đảo ngược phụ thuộc từng phần

**Bài toán:** chia workspace đã hữu ích, nhưng intake policy nằm ở route, core phụ thuộc DB cụ thể và lỗi mang HTTP, wrapper làm mất kiểm tra kiểu, orchestration browser gộp nhiều việc khiến trách nhiệm chưa thống nhất. Người dùng muốn tham khảo open source và áp dụng SOLID/pattern phù hợp.

**Quyết định:** giữ stack/workspace hiện có. Quy định trách nhiệm và phụ thuộc trong [tổ chức code](../02-design/code-organization.vi.md), từng bước tách nghiệp vụ ứng dụng qua contract persistence/storage/capacity nhỏ do application sở hữu. Bootstrap nối adapter cụ thể. Áp dụng SRP, khả năng thay thế theo contract, interface segregation và dependency inversion bằng hàm/composition; giữ factory/adapter hiện có. Repository dùng thao tác domain nguyên tử, chuyển trạng thái có kiểu rõ.

**Phương án/lý do:** chỉ sửa style vẫn giữ coupling quan sát được; full DDD/Clean Architecture framework, generic CRUD base class, DI container tăng độ phức tạp chưa có yêu cầu. Phân lớp nhỏ giải quyết ranh giới hiện tại trong thời gian hai tuần. [Nguồn chính đã đọc và giới hạn](../02-design/code-organization.vi.md#nguồn-open-source-và-giới-hạn) cung cấp tham khảo cho đánh giá này, không phải template bê nguyên sang.

**Đánh đổi:** thêm một ít contract/mapping và regression check. Giữ transaction/ownership tường minh; repository không được chia nhỏ thay đổi reservation nguyên tử hoặc giấu storage I/O trong transaction. Không kéo theo CQRS/event sourcing/saga framework, DBMS mới, đổi framework hoặc thêm runtime service.

**Trạng thái/kiểm chứng:** ranh giới upload đã chuyển sang port repository/storage/capacity do core sở hữu. API bootstrap ghép adapter một lần qua `createUploadService`; DB adapter vẫn giữ ownership và transaction. Core test đạt 12/12, API integration/contract đạt 24/24 với PostgreSQL và storage đã cấu hình; typecheck đạt. Kiểm chứng browser end-to-end sau refactor còn mở. Đợt này chưa triển khai worker recovery/job processing. ADR-018 làm rõ cách dùng DI mà vẫn giữ ranh giới layer này.

## ADR-018 — Cách nối dependency dễ đọc

**Bài toán:** áp dụng dependency inversion ở mọi nơi có thể buộc người học lần theo object gồm nhiều hàm qua các helper không có vòng đời hay nhu cầu thay thế riêng. Ranh giới layer vẫn cần adapter tường minh và quyền sở hữu có thể kiểm tra.

**Quyết định:** giữ hướng workspace, layer, port và tính nguyên tử của ADR-017. Làm rõ mặc định: ưu tiên import trực tiếp operation ổn định, chỉ dùng trong feature khi việc thay thế không tạo thêm cô lập hoặc quản lý vòng đời có ý nghĩa. Inject hạ tầng có trạng thái và policy thực sự thay đổi tại ranh giới ghép nối. Không bắt mọi operation nhận object dependency. Dùng comment ngắn cho thứ tự system design và invariant không hiển nhiên. Giữ nguyên validation, ownership transaction và ranh giới recovery.

**Phương án/lý do:** bắt buộc inject mọi thứ khiến đường gọi đơn giản khó đọc mà không tạo seam hữu ích; bỏ toàn bộ injection sẽ ghép chặt vòng đời hạ tầng và làm yếu test tập trung. Cách chọn lọc giữ ranh giới bảo vệ hành vi thật, giảm indirection tình cờ cho người học.

**Đánh đổi:** một số operation ổn định ở tầng lá sẽ khó thay riêng lẻ hơn. Nếu xuất hiện implementation thứ hai, nhu cầu vòng đời hoặc test hành vi khó, tạo seam tường minh đúng ranh giới đó thay vì mặc định khôi phục dependency bag. Quyết định này không cho phép đổi stack, API, data model hay hành vi runtime.

**Trạng thái/kiểm chứng:** chấp nhận làm hướng dẫn khả năng đọc. Upload/resume/completion trên browser dùng hàm module và import trực tiếp trong feature; backend upload dùng service giữ adapter trong closure sau một lần nối. Web/core test đạt 30/30 và 12/12; API integration đạt 24/24, typecheck đạt. API suite chạy với PostgreSQL và storage đã cấu hình. Kiểm chứng browser end-to-end sau refactor còn mở. Giữ hướng layer của ADR-017 và dùng quy tắc hẹp hơn này khi không có nhu cầu thay thế/vòng đời cần inject.
