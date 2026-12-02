# Nghiên cứu kỹ thuật — Upload có resume

**Ngày đối chiếu tài liệu:** 01/12/2026.

**Trạng thái:** Đã thống nhất direct upload + multipart theo API S3 và chọn SeaweedFS cho bước kiểm chứng storage local. Đã pin SeaweedFS `4.55` trong Compose M0, nhưng việc dùng làm storage chính vẫn phụ thuộc kiểm chứng runtime; hiện chưa xác nhận hành vi storage nào.

Yêu cầu liên quan: [FR-01, FR-02 và chính sách upload](../01-context/requirements-and-constraints.vi.md). [Bản tiếng Anh](technical-research-upload.md).

## 1. Hướng đã thống nhất

Client gửi từng phần video trực tiếp đến storage. Backend quản lý phiên, cấp URL tạm, xác định trạng thái và điều phối hoàn tất. S3 multipart cung cấp các thao tác khởi tạo, upload part, liệt kê part, hoàn tất và hủy; mỗi part có thể được gửi lại độc lập. [Tài liệu S3 multipart](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html).

Presigned URL cho phép client upload mà không nhận bộ thông tin xác thực AWS của backend. Việc ký URL không tự tạo ra tính năng resume ở cấp ứng dụng. [Tài liệu presigned URL](https://docs.aws.amazon.com/AmazonS3/latest/userguide/PresignedUrlUploadObject.html).

## 2. Đối chiếu lựa chọn local

| Lựa chọn | Bằng chứng từ tài liệu | Đánh giá cho project |
|---|---|---|
| LocalStack | Gói Hobby miễn phí cho mục đích phi thương mại; container hiện yêu cầu token. Bảng gói không bao gồm local state persistence cho Hobby | Phù hợp để tìm hiểu nhiều API AWS, nhưng chưa phù hợp làm kho media lâu dài với mục tiêu không phụ thuộc trial/trả phí |
| SeaweedFS | README có chế độ một node và Docker volume; bảng API liệt kê multipart và CORS | Ứng viên ưu tiên cho bài kiểm chứng storage local; đây là storage tương thích S3, không phải giả lập toàn bộ AWS |
| Adobe S3Mock | Có API multipart, nhưng không kiểm tra chữ ký/thời hạn presigned URL; tái sử dụng dữ liệu qua restart không được hỗ trợ chính thức | Có thể dùng cho test API; không ưu tiên làm storage chính hoặc chứng minh URL hết hạn |
| Moto | Có server mode và liệt kê các API multipart cần thiết | Giữ làm lựa chọn test; chưa xác minh khả năng lưu media qua restart nên không chọn làm storage chính |

Nguồn: [giá LocalStack](https://www.localstack.cloud/pricing), [token LocalStack](https://docs.localstack.cloud/aws/getting-started/auth-token/), [bảng tính năng LocalStack](https://docs.localstack.cloud/aws/licensing/), [README SeaweedFS](https://github.com/seaweedfs/seaweedfs), [API SeaweedFS](https://github.com/seaweedfs/seaweedfs/wiki/Amazon-S3-API), [giới hạn S3Mock](https://github.com/adobe/S3Mock#important-limitations), [server Moto](https://docs.getmoto.org/en/latest/docs/server_mode.html), [API Moto](https://docs.getmoto.org/en/latest/docs/services/s3.html).

**Đề xuất kỹ thuật:** kiểm chứng SeaweedFS một node với volume local trước. Không xây cluster hoặc nghiên cứu sâu nội bộ storage trong MVP. Chỉ chốt sau khi các hành vi cần thiết chạy được; chưa suy ra mức CPU/RAM hoặc độ tương thích từ bảng API.

## 3. Luồng ứng dụng đề xuất để review

Đây là thiết kế nháp, chưa phải API contract hoặc state machine đã chốt.

1. Client yêu cầu tạo phiên; backend kiểm tra kích thước khai báo và giới hạn tiếp nhận, tạo ID phiên ứng dụng và multipart upload ID của storage.
2. Backend cấp URL ký sẵn cho các part được phép của phiên. Client chỉ gửi dữ liệu part đến storage.
3. Backend lưu thông tin phiên bền vững; client giữ ID phiên để tìm lại sau reload. Theo dõi part number và ETag được xác nhận, đối soát với storage khi cần. Không mặc định ETag là checksum nội dung.
4. Sau gián đoạn, client tìm lại phiên và xác định phần đã hoàn tất qua backend, rồi gửi phần còn thiếu. MVP có thể yêu cầu người dùng chọn lại cùng file sau reload; cần làm rõ UX này trước khi triển khai và kiểm tra đúng file, không chỉ dựa vào tên.
5. Client yêu cầu hoàn tất; backend xác minh danh sách part và tự gọi CompleteMultipartUpload. API này cần danh sách part number và ETag tương ứng. [Tài liệu CompleteMultipartUpload](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CompleteMultipartUpload.html).
6. Backend kiểm tra object đã hoàn tất, xác nhận media thực tế trước khi chuyển mã và ghi nhận công việc bền vững. Cách nối database với job sẽ được quyết định trong nghiên cứu processing.
7. Nếu storage hoàn tất nhưng backend chưa cập nhật trạng thái, cơ chế phục hồi phải kiểm tra object trước khi thử hoàn tất hoặc tạo job lại; không coi client callback là bằng chứng duy nhất.
8. Áp dụng hết hạn sau 24 giờ không hoạt động và lệnh cleanup đã chốt. Thiết kế phải giải thích cách backend nhận biết hoạt động upload trực tiếp và tránh tranh chấp giữa complete/resume/cleanup.

Giới hạn codec/thời lượng không thể chỉ dựa vào metadata client gửi. Chỉ kiểm tra sơ bộ trước upload; kiểm tra nội dung sau khi có file hoàn chỉnh, trước khi chuyển mã.

## 4. Bài kiểm chứng tối thiểu trước khi chốt storage

| Kiểm tra | Kết quả cần quan sát |
|---|---|
| Multipart | Tạo phiên, upload ít nhất 3 part, list và hoàn tất; tải lại object, so sánh byte/checksum với nguồn |
| Resume | Ngắt sau một số part, khởi động lại client, tiếp tục mà không gửi lại part đã xác nhận |
| Browser | Upload từ Chrome qua origin khác; kiểm tra CORS preflight và đọc được ETag |
| URL tạm | URL đúng hoạt động; URL hết hạn hoặc bị sửa chữ ký bị từ chối khi bật xác thực storage |
| Persistence | Restart storage với cùng volume; kiểm tra object hoàn chỉnh và phiên multipart đang dở có còn dùng được |
| Abort/cleanup | Hủy một multipart chưa hoàn tất; không ảnh hưởng phiên khác hoặc object đã sẵn sàng |
| Lỗi hoàn tất | Mô phỏng mất phản hồi sau complete; ứng dụng nhận ra object đã tồn tại và không tạo thêm video/job logic |
| Tài nguyên | Ghi CPU/RAM/đĩa; xác nhận có thể cùng chạy với backend và worker trong ngân sách máy |

Cần pin phiên bản/image digest lúc thực hiện và lưu kết quả. Địa chỉ storage dùng để ký phải truy cập được từ browser; không sửa hostname sau khi ký. Chưa coi test SDK thành công là đã chứng minh browser/CORS hoạt động.

## 5. Kết quả hiện có và bước tiếp theo

- Đã đối chiếu tài liệu chính thức; chưa chạy các bài kiểm chứng ở mục 4.
- Môi trường hiện tìm thấy Docker CLI, nhưng lệnh đọc phiên bản server bị từ chối truy cập Docker API. Điều này chưa chứng minh Docker chưa chạy; chưa thay đổi cài đặt hoặc khởi động container.
- Đã đồng ý chọn SeaweedFS để kiểm chứng local; chưa coi là đã đạt yêu cầu storage. Tiếp tục [nghiên cứu job bền vững](technical-research-jobs.vi.md) và pipeline ABR, rồi chốt kiến trúc sau khi xem xét cả ba phần.
