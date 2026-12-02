# Thiết kế hệ thống — Bản tổng hợp ban đầu

**Trạng thái:** thiết kế dự kiến, chưa triển khai hoặc kiểm chứng runtime. [Stack hiện tại](../04-decisions/technology-selection.vi.md) theo ADR-013; [kế hoạch](../05-implementation/implementation-plan.vi.md) và handoff xác định các mốc thực hiện tiếp theo.

[Yêu cầu](../01-context/requirements-and-constraints.vi.md) · [Nhật ký quyết định](../04-decisions/technical-decisions.vi.md) · [Bản tiếng Anh](system-design.md).

## 1. Các vai trò

Xem [diagram kiến trúc và các luồng dùng chung](diagrams.md). Vai trò phục vụ media ban đầu nằm trong API, không phải service runtime thứ năm.

| Vai trò | Hiểu đơn giản | Công nghệ hiện tại |
|---|---|---|
| Trang web | Chọn file, xem trạng thái, mở video | Baseline HTML/CSS, TypeScript/Vite và hls.js |
| Backend API | Người quản lý: tiếp nhận, kiểm tra, điều phối và trả trạng thái | Node.js + TypeScript + Express theo lựa chọn người dùng |
| Kho dữ liệu bền vững | Sổ thông tin video, phiên upload và công việc | Baseline PostgreSQL; chưa có nhu cầu cụ thể cho DBMS thứ hai |
| Object storage | Kho chứa file nguồn và output | SeaweedFS được chọn để kiểm chứng |
| Worker | Người thực hiện công việc tốn thời gian | Node.js/TypeScript process riêng, điều khiển FFmpeg/ffprobe |
| Điểm phục vụ media | Trả playlist/segment cho người xem | Đường đọc stream qua API có kiểm tra publication; cần kiểm chứng |

Sơ đồ là vai trò logic, không yêu cầu mỗi ô thành một service/container. Backend và worker có thể chung repository, module nghiệp vụ và image nhưng chạy bằng hai lệnh riêng. Đề xuất một backend có module rõ ràng, chưa tách upload/video/job thành các microservice độc lập.

## 2. Một video đi qua hệ thống

1. **Tạo phiên:** API kiểm tra metadata khai báo và sức chứa, đặt chỗ bền vững, tạo video/phiên rồi khởi tạo multipart storage. Ghi các bước có thể phục hồi; database và storage không nằm trong một transaction.
2. **Upload:** browser nhận URL tạm, gửi part trực tiếp. API lưu nhận diện phiên và part đã xác nhận; trạng thái storage được kiểm tra lại khi resume/complete. Trước triển khai cần chốt cách chọn lại đúng file sau reload.
3. **Theo dõi hoạt động:** browser báo tiến độ/heartbeat cho API; API chỉ gia hạn phiên còn hợp lệ. Khi resume/complete, kiểm tra part thực tế. Đây là thiết kế đề xuất để áp dụng hết hạn theo hoạt động dù byte không đi qua API.
4. **Hoàn tất upload:** API chuyển phiên sang diện đang hoàn tất bằng cập nhật có điều kiện, tự gọi storage complete, xác minh object rồi ghi video đủ điều kiện kiểm tra và tạo một job duy nhất trong cùng transaction database. Callback lặp không tạo thêm job.
5. **Xử lý:** worker nhận slot thực thi và job, kiểm tra media thực tế trước khi chuyển mã. Input không hợp lệ kết thúc FAILED; input hợp lệ được chuẩn bị thành các mức chất lượng và đóng gói.
6. **Công bố:** worker ghi output vào vùng riêng của attempt, kiểm tra đủ mọi file cần thiết; transaction database có điều kiện sở hữu cập nhật job thành công, video READY và con trỏ đến output hợp lệ.
7. **Xem:** API chỉ trả URL xem khi READY. Điểm phục vụ media phải kiểm tra output được công bố hoặc áp dụng quy tắc truy cập tương đương; chỉ giấu URL trong UI không đủ bảo vệ output dở dang. Player đọc playlist và segment, tự quyết định chất lượng.
8. **Dọn dữ liệu:** lệnh cleanup nhận quyền dọn từng đối tượng một cách có điều kiện; kiểm tra lại tham chiếu/trạng thái trước khi xóa. Nguồn chỉ đủ điều kiện dọn sau READY; output đang chạy hoặc đang được công bố phải được giữ.

Worker có thể thực hiện kiểm tra nội dung trong job bất đồng bộ để API không chờ quét cả file. Điều này vẫn tuân thủ kiểm tra trước transcoding. UI hiển thị bước kiểm tra thay vì coi upload xong là đã xác nhận file hợp lệ.

## 3. Những dữ liệu cần giữ

Xem [thiết kế dữ liệu và trạng thái](data-and-states.vi.md) để đọc trường dữ liệu, điều kiện chuyển trạng thái và các cập nhật cần nguyên tử. Đây vẫn là mô hình logic, chưa chọn DBMS.

Đây là các nhóm dữ liệu logic, chưa phải schema hay cam kết dùng một DBMS cho tất cả.

| Nhóm | Thông tin chính | Dùng khi nào |
|---|---|---|
| Video | ID, tên, trạng thái, lỗi, nguồn, output được công bố | Danh sách/trạng thái và xin playback |
| Phiên upload | ID phiên, video ID, storage upload ID, kích thước, nhận diện file, hoạt động cuối, part/ETag, trạng thái | Resume, complete, hết hạn |
| Job | ID, video/phiên bản xử lý, trạng thái, lượt chạy, lịch retry, owner token, lease, lỗi | Worker và phục hồi |
| Attempt | ID lần chạy, thư mục tạm/prefix output, thời gian, thông số và kết quả | Cô lập output, điều tra lỗi, đo đạc |
| Sức chứa | Reservation upload/job và slot thực thi toàn hệ thống | Tránh vượt giới hạn khi request đến cùng lúc |

Database giữ vị trí file và metadata; byte video nằm ở storage. Cache, search engine, DBMS thứ hai chỉ được thêm khi có nhu cầu cụ thể; hiện chưa có yêu cầu bắt buộc chúng.

## 4. Trạng thái đề xuất

Tách trạng thái video, phiên upload và job để không buộc một cột mô tả mọi sự kiện.

| Đối tượng | Luồng chính và ngoại lệ |
|---|---|
| Video | UPLOADING → QUEUED → PROCESSING → READY; có FAILED hoặc EXPIRED |
| Phiên | CREATING → UPLOADING → COMPLETING → COMPLETED; có EXPIRING → EXPIRED hoặc FAILED |
| Job | QUEUED → RUNNING → SUCCEEDED; có RETRY_WAIT → RUNNING hoặc FAILED |

Video PROCESSING bao gồm giai đoạn kiểm tra nội dung và chờ thử lại của job đã bắt đầu; UI có thông tin bước cụ thể. Đây là state machine nháp, cần kiểm tra các chuyển trạng thái và race trước khi code.

### Giữ giới hạn 5 job chờ và 1 job chạy

**Đề xuất:** mỗi phiên upload đã tiếp nhận giữ trước một chỗ trong ngân sách chờ. Tổng số reservation chưa chuyển thành job chạy cộng job đang chờ không vượt 5. Khi worker bắt đầu job, nó chuyển sang slot thực thi duy nhất và giải phóng chỗ chờ. Phiên hết hạn/thất bại giải phóng reservation sau khi thu hồi đúng cách.

Nếu job đang chạy cần retry, nó giữ slot thực thi trong RETRY_WAIT đến lần thử tiếp theo hoặc kết thúc; không chen thêm vào 5 chỗ chờ đã đầy. Điều này bảo toàn giới hạn nhưng làm các job phía sau phải chờ khi có lỗi tạm thời. Retry hữu hạn và timeout sẽ giới hạn việc chiếm slot; giá trị thời gian cần kiểm chứng.

Thao tác giữ/chuyển/giải phóng chỗ phải được bảo vệ bằng transaction/khóa hoặc cơ chế tương đương. Cách chỉ đọc số job rồi tạo phiên có thể vượt giới hạn khi request đồng thời. Chưa chốt schema và câu lệnh.

## 5. Các điểm lỗi và phục hồi

| Lỗi | Cách xử lý theo thiết kế đề xuất |
|---|---|
| Mất mạng khi upload | Tìm lại phiên, đối chiếu part và tiếp tục phần thiếu trong thời hạn |
| API chết giữa tạo phiên và tạo multipart | Đối soát trạng thái CREATING với storage; tiếp tục hoặc hủy object/upload mồ côi bằng ID/prefix riêng, tránh tạo nhiều upload không theo dõi |
| Storage complete xong nhưng database chưa ghi | Phiên COMPLETING được kiểm tra object; ghi hoàn tất và job idempotent, không phụ thuộc client quay lại |
| Worker chết hoặc mất kết nối database | Lease/heartbeat phát hiện quyền sở hữu hết hiệu lực; quản lý/dừng tiến trình chuyển mã cũ trước khi chạy lại trong mô hình local |
| Output xong nhưng READY chưa commit | Output chưa công bố không được xem; phục hồi hoặc chạy lại bằng attempt mới, rồi dọn output không được tham chiếu |
| Worker cũ quay lại | Owner token cũ không được công bố hoặc đổi trạng thái mới |
| Complete đồng thời cleanup | Chuyển trạng thái có điều kiện quyết định bên sở hữu; không vừa hoàn tất vừa abort cùng phiên |
| Cleanup lỗi giữa chừng | Giữ bản ghi tiến độ để chạy lại; xóa idempotent, không xóa metadata điều phối trước khi xử lý xong dữ liệu |

Đối soát là một tác vụ định kỳ nhẹ trong ứng dụng/worker, không mặc định là service mới. Nó phục hồi các trạng thái trung gian, tôn trọng owner/lease và retry hữu hạn, đồng thời ghi lỗi cần điều tra. Không gọi thao tác storage bên trong transaction database kéo dài.

## 6. Lựa chọn còn mở và bước tiếp theo

- Baseline hiện tại ở [lựa chọn công nghệ](../04-decisions/technology-selection.vi.md): backend/worker Node.js/TypeScript, Express cho API, PostgreSQL metadata/job; chưa cần DBMS thứ hai hoặc microservices theo yêu cầu hiện tại.
- Kiểm chứng storage, công cụ media và browser với phiên bản cụ thể.
- Chọn cách phục vụ media. Hướng kiểm chứng đầu tiên là một đường đọc có kiểm soát cho output đã công bố; nếu dùng bucket/prefix đọc trực tiếp phải có cơ chế ngăn truy cập output tạm. Chưa coi API giấu URL là cơ chế công bố đủ mạnh.
- Hoàn thiện hợp đồng API/schema, media validation, thời gian heartbeat/lease/backoff, ngân sách tài nguyên và giới hạn đĩa khi tiếp nhận.
- Chốt số đo baseline rồi ngưỡng nghiệm thu; không tuyên bố thiết kế này đã đạt hiệu năng.

Triển khai sau khi ghép lựa chọn tổng thể: luồng nhỏ upload → job → một output xem được; thêm resume, hai mức ABR, recovery và cleanup theo từng bước. Một output chỉ là mốc phát triển trung gian, không thay thế yêu cầu nghiệm thu ABR hai mức.
