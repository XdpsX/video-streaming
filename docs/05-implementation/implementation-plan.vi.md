# Kế hoạch để Luna triển khai

**Trạng thái:** M0 và M1 đã được nghiệm thu ngày 2026-12-02. M0 đạt PostgreSQL/API readiness và các kiểm chứng Chrome với SeaweedFS (multipart, CORS/ETag, toàn vẹn dữ liệu, chữ ký/hết hạn và dữ liệu sau restart). M1 đạt migration PostgreSQL mới, replay/conflict, đồng thời giới hạn năm token và một execution slot. Có thể bắt đầu M2.

[Plan tiếng Anh chi tiết](implementation-plan.md) · [Bàn giao và mặc định triển khai](luna-handoff.md) · [Tiến độ/bằng chứng](progress.md) · [Diagram](../02-design/diagrams.md).

## 1. Cách làm

Luna triển khai từng mốc nhỏ bằng Node.js + TypeScript + Express. Agent điều phối/reviewer kiểm tra kết quả và tính đúng; bạn học qua bản chạy thử và giải thích. Không giao cả project trong một yêu cầu lớn rồi chờ đến cuối mới kiểm tra.

Tối đa hai tuần, làm hằng ngày; chưa biết số giờ mỗi ngày. Phân bổ bên dưới là mục tiêu sắp xếp, không phải cam kết đã đo. Ngày 1 là ngày bắt đầu triển khai, chưa gắn ngày lịch.

## 2. Các mốc

| Mốc | Thời gian dự kiến | Luna làm gì | Khi nào được coi là đạt? |
|---|---|---|---|
| M0 — Môi trường | Ngày 1 | Tạo project TS/Express, Compose, cấu hình phiên bản và kiểm chứng storage | Build/typecheck được; API/DB chạy thật; multipart/presigned/CORS/ETag và restart storage được thử trên Chrome |
| M1 — Sổ theo dõi | Ngày 2 | Schema/migration, service tạo phiên/chống trùng/giữ chỗ và nhận slot được test trực tiếp; route HTTP làm ở M2 | Gọi service đồng thời không vượt 5 chỗ chờ/1 slot; cùng mã yêu cầu không tạo thêm phiên; migration chạy từ database mới |
| M2 — Upload | Ngày 3–4 | API và giao diện upload nhỏ, resume, nhận diện file, heartbeat, hoàn tất/đối soát | Ngắt/reload rồi chọn lại file vẫn tiếp tục phần thiếu; file tải lại đúng nguồn; mất phản hồi complete không tạo job trùng |
| M3 — Người xử lý | Ngày 5 | Worker nhận việc, kiểm tra file, heartbeat, retry và quản lý process | Job còn sau restart; file không hợp lệ không chuyển mã/retry; tối đa 3 lần; chưa công bố kết quả giả |
| M4 — Video xem được | Ngày 6–7 | Tạo output riêng từng lần chạy, kiểm tra đủ, đường xem có kiểm soát; bắt đầu một bản rồi bổ sung hai bản | Phát/tua được; chưa READY không xem được; clip 1080p có hai mức, nguồn thấp không upscale |
| M5 — Playback ABR | Ngày 8 | hls.js, trạng thái/lỗi và số đo playback | Chrome tự đổi chất lượng khi mạng thay đổi, có bằng chứng segment/buffering, không chỉ nút 360p/720p |
| M6 — Thử sự cố | Ngày 9–11 | Kill/restart worker, trùng job, race complete/expire/cleanup, đĩa và dọn dữ liệu | Không mất việc đã nhận, không worker cũ ghi đè, không FFmpeg chạy chồng, không xóa dữ liệu đang dùng |
| M7 — Nghiệm thu | Ngày 12–14 | Chạy từ đầu, đo tài nguyên và 1–3 người xem, viết hướng dẫn/thực nghiệm | Mỗi yêu cầu có bằng chứng; phần chưa chạy phải ghi chưa đạt; docs/diagram khớp code |

## 3. Những điểm dừng để kiểm tra

- Docker từng bị từ chối truy cập API: kiểm tra quyền hợp lệ trước, không kết luận là Docker chưa chạy.
- Storage là rủi ro đầu tiên. Dành mốc đầu kiểm chứng; nếu không đạt sau cấu hình/phiên bản và một lần sửa có căn cứ, ghi lỗi và phương án thay thế qua ADR. Không tự đổi thành upload nguyên file qua backend hoặc giả lập bỏ qua kiểm tra URL ký sẵn rồi báo đạt.
- Có thể làm schema/tài liệu độc lập khi runtime bị chặn, nhưng các mốc phụ thuộc vẫn phải ghi bị chặn.
- Giữa tuần thứ hai đánh giá lại theo kết quả. Bỏ phần tùy chọn và abstraction thừa trước; không âm thầm bỏ resume, ABR, recovery hay cleanup.
- Cache/CDN, codec thứ hai, đăng nhập và UI phức tạp là phần mở rộng. Một rendition chỉ là bước phát triển, không thay nghiệm thu hai chất lượng.

## 4. Mỗi mốc bạn sẽ nhận được gì?

1. Một phần chạy được hoặc mô tả chính xác phần bị chặn.
2. Lệnh đã dùng và kết quả thực tế, có fixture/phiên bản để chạy lại.
3. Giải thích ngắn: phần này giải quyết gì, thử lỗi nào và kết quả chứng minh điều gì.
4. Cập nhật tiến độ, thiết kế, nhật ký lựa chọn và diagram liên quan.

Bạn không cần review mọi dòng code. Những câu hỏi học tập đi theo mốc sẽ là: “Mất mạng thì tìm lại phần thiếu ở đâu?”, “Worker chết thì ai biết cần làm lại?”, “Vì sao chưa đủ file thì chưa được xem?”
