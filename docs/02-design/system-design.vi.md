# Thiết kế hệ thống — Bản tổng hợp ban đầu

**Trạng thái:** Express có liveness/readiness, điều phối upload, route completion và đọc trạng thái video tối thiểu. Code completion lưu quyền sở hữu, băm object theo luồng và ghi một job nguyên tử. Worker khôi phục `CREATING`/`COMPLETING` và hết hạn upload bị bỏ dở qua owner/phase bền vững. PostgreSQL, SeaweedFS và restart worker con đã qua kiểm tra local; browser acceptance từng được hoãn vẫn còn mở. Chạy job, playback và publication chưa triển khai. Xem [tiến độ](../05-implementation/progress.md), [bằng chứng recovery](../05-implementation/experiments/upload-recovery.md), [bằng chứng completion](../05-implementation/experiments/upload-completion.md), [bằng chứng storage](../05-implementation/experiments/local-runtime-and-storage.md), [bằng chứng database](../05-implementation/experiments/database-admission-corrections.md), [upload ban đầu](../05-implementation/experiments/upload-initial-upload.md) và [resume](../05-implementation/experiments/upload-resume.md)

[Yêu cầu](../01-context/requirements-and-constraints.vi.md) · [Nhật ký quyết định](../04-decisions/technical-decisions.vi.md) · [Bản tiếng Anh](system-design.md).

## 1. Các vai trò

Xem [diagram kiến trúc và các luồng dùng chung](diagrams.md). Theo thiết kế, phần phục vụ media nằm trong API, không phải service runtime thứ năm.

| Vai trò | Hiểu đơn giản | Công nghệ hiện tại |
|---|---|---|
| Trang web | UI upload/resume, trạng thái và playback | React + TypeScript + Vite hash bằng Web Worker, khôi phục session sau reload, đối chiếu PUT mơ hồ, kiểm tra lại nhận diện file/receipt trước completion rồi poll trạng thái đã lưu |
| Backend API | Điều phối HTTP, kiểm tra, trạng thái và đọc media đã công bố | Node.js + TypeScript + Express có completion và route đọc trạng thái video tối thiểu; chưa có media delivery |
| Kho dữ liệu bền vững | Thông tin video/session/job | PostgreSQL 18.6 và Knex admission, completion ownership, queue admission nguyên tử và receipt đã có; chưa chạy job |
| Object storage | Byte nguồn/output | Adapter S3 cho SeaweedFS 4.55 hỗ trợ multipart, xác minh/list part, ký URL và stream nguồn; upload browser ban đầu đã qua kiểm tra CORS/ETag và receipt |
| Worker | Công việc chạy lâu | Process Node.js/TypeScript riêng phục hồi `CREATING`/`COMPLETING`, hết hạn upload bỏ dở và quét session kết thúc có thể còn multipart tạo muộn theo batch tuần tự, hữu hạn; chưa có claim job và FFmpeg/ffprobe |
| Điểm phục vụ media | Playlist/segment | Route API kiểm tra publication là thiết kế dự kiến; chưa triển khai/kiểm chứng |

Đây là trách nhiệm logic, không phải yêu cầu thêm service. API và worker là hai process/entrypoint trong cùng repository; có thể dùng chung module và image nhưng chạy lệnh khác nhau. Chúng vẫn dùng chung CPU/RAM máy. Tách process giúp thử restart/recovery và ranh giới trách nhiệm, nhưng cần ownership bền vững và quản lý process con. Không tách upload/video/job thành microservice.

### Ranh giới frontend dự kiến

Dùng React component để hiển thị màn hình và trạng thái hiện tại. Module upload retry có giới hạn, tối đa hai PUT đồng thời, và tính SHA-256 toàn file incremental trong browser Web Worker với bộ nhớ hữu hạn. Sau reload, người dùng chọn lại file; client khôi phục title và request key đã lưu, xác minh SHA-256 toàn file, đọc trạng thái session bền vững và các part thực tế trên storage rồi chỉ gửi part còn thiếu. Thời điểm sửa file chỉ là metadata, không xác định nội dung. Khi PUT lỗi với phản hồi không rõ ràng, client đợi các request cùng batch kết thúc/hủy rồi đối chiếu storage trước khi gửi lại; part hợp lệ đã có sẽ được ghi receipt mà không truyền byte lần nữa. Player vẫn là phần tiếp theo. Browser Web Worker này khác backend media worker và Node.js `worker_threads`.

## 2. Một video đi qua hệ thống

1. **Tạo phiên:** API kiểm tra metadata khai báo và sức chứa, đặt chỗ bền vững, tạo video/phiên rồi khởi tạo multipart storage. Ghi các bước có thể phục hồi; database và storage không nằm trong một transaction.
2. **Upload:** browser nhận URL tạm, gửi part trực tiếp. API lưu nhận diện phiên và part đã xác nhận; trạng thái storage được kiểm tra lại khi resume/complete. Sau reload, người dùng chọn lại file nếu cần và so sánh SHA-256 toàn file trước khi resume.
3. **Theo dõi hoạt động:** browser báo tiến độ/heartbeat cho API; API chỉ gia hạn phiên còn hợp lệ. Khi resume/complete, kiểm tra part thực tế. Đây là thiết kế đề xuất để áp dụng hết hạn theo hoạt động dù byte không đi qua API.
4. **Hoàn tất upload:** API chuyển phiên sang diện đang hoàn tất bằng cập nhật có điều kiện, tự gọi storage complete, xác minh object rồi ghi video đủ điều kiện kiểm tra và tạo một job duy nhất trong cùng transaction database. Callback lặp không tạo thêm job.
5. **Xử lý:** worker nhận slot thực thi và job, kiểm tra media thực tế trước khi chuyển mã. Input không hợp lệ kết thúc FAILED; input hợp lệ được chuẩn bị thành các mức chất lượng và đóng gói.
6. **Công bố:** worker ghi output vào vùng riêng của attempt, kiểm tra đủ mọi file cần thiết; transaction database có điều kiện sở hữu cập nhật job thành công, video READY và con trỏ đến output hợp lệ.
7. **Xem:** API chỉ trả URL xem khi READY. Điểm phục vụ media phải kiểm tra output được công bố hoặc áp dụng quy tắc truy cập tương đương; chỉ giấu URL trong UI không đủ bảo vệ output dở dang. Player đọc playlist và segment, tự quyết định chất lượng.
8. **Dọn dữ liệu:** lệnh cleanup nhận quyền dọn từng đối tượng một cách có điều kiện; kiểm tra lại tham chiếu/trạng thái trước khi xóa. Nguồn chỉ đủ điều kiện dọn sau READY; output đang chạy hoặc đang được công bố phải được giữ.

Worker có thể thực hiện kiểm tra nội dung trong job bất đồng bộ để API không chờ quét cả file. Điều này vẫn tuân thủ kiểm tra trước transcoding. UI hiển thị bước kiểm tra thay vì coi upload xong là đã xác nhận file hợp lệ.

## 3. Những dữ liệu cần giữ

Xem [thiết kế dữ liệu và trạng thái](data-and-states.vi.md) để đọc trường dữ liệu, điều kiện chuyển trạng thái và các cập nhật cần nguyên tử. Migration PostgreSQL/Knex là baseline vật lý hiện tại; sửa đổi admission/claim và rollback đã qua regression test cô lập và review độc lập. Xem [bằng chứng sửa database](../05-implementation/experiments/database-admission-corrections.md).

Đây là các trách nhiệm dữ liệu; chi tiết bảng/constraint vật lý nằm trong migration và data model.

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

**Thiết kế:** mỗi phiên upload đã tiếp nhận giữ trước một chỗ trong ngân sách chờ. Tổng số reservation chưa chuyển thành job chạy cộng job đang chờ không vượt 5. Khi worker bắt đầu job, nó chuyển sang slot thực thi duy nhất. Phiên hết hạn/thất bại chỉ nhả reservation qua transition có điều kiện. Implementation từ chối claim nếu không chuyển đúng một reservation và test up/rollback/up trong schema cô lập đã đạt; các sửa đổi này cũng đã qua review độc lập. Xem [bằng chứng sửa database](../05-implementation/experiments/database-admission-corrections.md).

Nếu job đang chạy cần retry, nó giữ slot thực thi trong RETRY_WAIT đến lần thử tiếp theo hoặc kết thúc; không chen thêm vào 5 chỗ chờ đã đầy. Điều này bảo toàn giới hạn nhưng làm các job phía sau phải chờ khi có lỗi tạm thời. Retry hữu hạn và timeout sẽ giới hạn việc chiếm slot; giá trị thời gian cần kiểm chứng.

Thao tác giữ/chuyển/giải phóng chỗ phải được bảo vệ bằng transaction/khóa hoặc cơ chế tương đương. Cách chỉ đọc số job rồi tạo phiên có thể vượt giới hạn khi request đồng thời. Đã có schema vật lý PostgreSQL/Knex cùng regression fix cho claim thiếu reservation và migration rollback.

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

- Sửa claim, rollback migration và các lỗi resume đã qua review độc lập. Upload ban đầu, resume sau reload và completion có bằng chứng browser/integration thật tại máy local; xem [nghiệm thu completion](../05-implementation/experiments/upload-completion.md#chrome-completion-acceptance-and-test-isolation). Recovery hiện xử lý `CREATING`, `COMPLETING` và expiration phiên upload bị bỏ dở. Test race PostgreSQL và kiểm tra thu hồi trên SeaweedFS đã qua; restart process và lần chạy browser từng được hoãn vẫn còn mở.
- Baseline hiện tại ở [lựa chọn công nghệ](../04-decisions/technology-selection.vi.md): backend/worker Node.js/TypeScript, Express cho API, PostgreSQL metadata/job; chưa cần DBMS thứ hai hoặc microservices theo yêu cầu hiện tại.
- Các kiểm tra browser đã ghi nhận multipart storage, CORS/ETag, từ chối chữ ký/hết hạn, dữ liệu còn sau restart, resume sau reload và completion tạo đúng một job chờ. Test resume chèn phản hồi URL hết hạn tại biên browser; chưa chứng minh SeaweedFS tự từ chối URL hết hạn trong luồng này. Đo tài nguyên và xử lý media chưa được kiểm chứng.
- Triển khai và kiểm chứng đường API streaming đã chọn cho output được công bố. Nếu bucket/prefix cho đọc trực tiếp thì cần cơ chế riêng để bảo vệ staging; chỉ giấu URL không đủ.
- Hoàn tất OpenAPI trước khi triển khai từng route; thử các mặc định timing worker/media và giới hạn disk admission bằng fixture/tài nguyên thực.
- Chốt số đo baseline rồi ngưỡng nghiệm thu; không tuyên bố thiết kế này đã đạt hiệu năng.

Triển khai sau khi ghép lựa chọn tổng thể: luồng nhỏ upload → job → một output xem được; thêm resume, hai mức ABR, recovery và cleanup theo từng bước. Một output chỉ là mốc phát triển trung gian, không thay thế yêu cầu nghiệm thu ABR hai mức.
