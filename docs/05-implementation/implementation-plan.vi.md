# Kế hoạch triển khai

**Trạng thái:** Môi trường local, admission database, upload ban đầu và resume đã được nghiệm thu trong giới hạn ghi tại [tiến độ](progress.md). Các sửa đổi ranh giới browser/backend upload đã qua review độc lập lại. Phần tiếp theo là completion, sau đó mới đến recovery với cổng review riêng; xem [bàn giao hiện tại](implementation-handoff.md) và [kế hoạch upload còn lại](upload-implementation-plan.vi.md). Completion, recovery, xử lý media và playback chưa triển khai. Phân bổ ngày bên dưới là mục tiêu ban đầu, không phải số ngày thực tế đã trôi qua.

[Plan tiếng Anh](implementation-plan.md) · [Bàn giao hiện tại](implementation-handoff.md) · [Tiến độ/bằng chứng](progress.md) · [Diagram](../02-design/diagrams.md).

## 1. Cách làm

Dùng API Node.js + TypeScript + Express và worker TypeScript là process riêng trong cùng repository; PostgreSQL lưu job; media xử lý bằng FFmpeg/ffprobe. Frontend thống nhất dùng React + TypeScript + Vite, build thành static assets do Express phục vụ; Vite dev server chỉ dùng khi phát triển. API điều phối HTTP; worker đọc job bền vững, điều khiển process media và phục hồi công việc. Hai process vẫn dùng chung tài nguyên máy, có thể chia sẻ module và image. Thực hiện tuần tự theo từng mốc có bằng chứng. Xem [thiết kế hệ thống](../02-design/system-design.vi.md), [lựa chọn công nghệ](../04-decisions/technology-selection.vi.md) và [quy trình dự án](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session).

Tối đa hai tuần, làm hằng ngày; chưa biết số giờ mỗi ngày. Phân bổ bên dưới là mục tiêu sắp xếp, không phải cam kết đã đo. Ngày 1 là ngày bắt đầu triển khai, chưa gắn ngày lịch.

## 2. Các mốc

| Mốc | Thời gian dự kiến | Công việc | Khi nào được coi là đạt? |
|---|---|---|---|
| M0 — Môi trường | Ngày 1 | Tạo project TS/Express, Compose, cấu hình phiên bản và kiểm chứng storage | Build/typecheck được; API/DB chạy thật; multipart/presigned/CORS/ETag và restart storage được thử trên Chrome |
| M1 — Admission database | Ngày 2 | Sửa và kiểm chứng migration PostgreSQL, admission, quyền reservation và claim execution slot | Up/rollback/up thành công trong schema cô lập; từ chối job không có reservation theo cách atomic; admission/claim đồng thời không vượt 5 reservation chờ/1 execution slot. Phải sửa và có bằng chứng hồi quy cho finding hiện tại trước khi tiếp tục |
| M2 — Upload | Ngày 3–4 | Upload API và giao diện browser tối giản bằng React + TypeScript; lưu request key, receipt part, nhận diện file incremental, heartbeat, complete bền vững/đối soát | Upload ít nhất 3 part đúng byte; ngắt/reload/chọn lại cùng file vẫn tiếp tục phần thiếu; file khác bị từ chối; mất phản hồi complete/restart vẫn chỉ một video/job; không báo content hợp lệ sớm |
| M3 — Người xử lý | Ngày 5 | Worker nhận việc, kiểm tra file, heartbeat, retry và quản lý process | Job còn sau restart; file không hợp lệ không chuyển mã/retry; tối đa 3 lần; chưa công bố kết quả giả |
| M4 — Video xem được | Ngày 6–7 | Tạo output riêng từng lần chạy, kiểm tra đủ, đường xem có kiểm soát; bắt đầu một bản rồi bổ sung hai bản | Phát/tua được; chưa READY không xem được; clip 1080p có hai mức, nguồn thấp không upscale |
| M5 — Playback ABR | Ngày 8 | UI React cho trạng thái/player với hls.js, fixture silent/AAC và số đo playback | Chrome tự đổi chất lượng khi mạng thay đổi, có bằng chứng segment/buffering, không chỉ nút 360p/720p |
| M6 — Thử sự cố | Ngày 9–11 | Kill/restart worker, trùng job, race complete/expire/cleanup, đĩa và dọn dữ liệu | Không mất việc đã nhận, không worker cũ ghi đè, không FFmpeg chạy chồng, không xóa dữ liệu đang dùng |
| M7 — Nghiệm thu | Ngày 12–14 | Chạy từ đầu, đo tài nguyên và 1–3 người xem, viết hướng dẫn/thực nghiệm | Mỗi yêu cầu có bằng chứng; phần chưa chạy phải ghi chưa đạt; docs/diagram khớp code |

## 3. Những điểm dừng để kiểm tra

- Docker từng bị từ chối truy cập API: kiểm tra quyền hợp lệ trước, không kết luận là Docker chưa chạy.
- M0 đã kiểm chứng multipart ba phần trên Chrome, ETag/CORS, tính toàn vẹn byte/SHA-256, từ chối URL sửa/hết hạn và dữ liệu còn sau restart SeaweedFS. Xem [bằng chứng M0](experiments/local-runtime-and-storage.md); các kết quả này không chứng minh resume toàn phiên hoặc resource budget.
- Có thể làm schema/tài liệu độc lập khi runtime bị chặn, nhưng các mốc phụ thuộc vẫn phải ghi bị chặn.
- Giữa tuần thứ hai đánh giá lại theo kết quả. Bỏ phần tùy chọn và abstraction thừa trước; không âm thầm bỏ resume, ABR, recovery hay cleanup.
- Cache/CDN, codec thứ hai, đăng nhập và UI phức tạp là phần mở rộng. Một rendition chỉ là bước phát triển, không thay nghiệm thu hai chất lượng.

## 4. Mỗi mốc bạn sẽ nhận được gì?

1. Một phần chạy được hoặc mô tả chính xác phần bị chặn.
2. Lệnh đã dùng và kết quả thực tế, có fixture/phiên bản để chạy lại.
3. Giải thích ngắn: phần này giải quyết gì, thử lỗi nào và kết quả chứng minh điều gì.
4. Cập nhật tiến độ, thiết kế, nhật ký lựa chọn và diagram liên quan.

Bạn không cần review mọi dòng code. Những câu hỏi học tập đi theo mốc sẽ là: “Mất mạng thì tìm lại phần thiếu ở đâu?”, “Worker chết thì ai biết cần làm lại?”, “Vì sao chưa đủ file thì chưa được xem?”

## 5. Khi kết thúc project

Sau nghiệm thu cuối, thu gọn hoặc retire plan/handoff khi chúng hết vai trò điều phối. Giữ một learner walkthrough mô tả kiến trúc thật, API, runbook, link kiểm chứng và giới hạn đã biết. Không viết tổng kết hoàn thành trước khi đủ việc và bằng chứng.
