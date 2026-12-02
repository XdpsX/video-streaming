# Nghiên cứu kỹ thuật — Chuẩn bị video và playback ABR

**Ngày đối chiếu:** 01/12/2026. **Trạng thái:** Phân tích nguồn đã góp phần chọn thiết kế hiện tại: FFmpeg/ffprobe, HLS VOD và hls.js. Chưa triển khai, thử hoặc pin phiên bản hành vi encode/playback.

[Yêu cầu](../01-context/requirements-and-constraints.vi.md) · [Nhật ký lựa chọn và đánh đổi](../04-decisions/technical-decisions.vi.md) · [Bản tiếng Anh](technical-research-media.md).

## 1. Cách hiểu luồng hoạt động

Worker nhận file nguồn, kiểm tra nội dung, tạo những bản chất lượng phù hợp, chia thành segment và tạo file chỉ dẫn. Chỉ sau khi kiểm tra đủ output, hệ thống mới cho người xem mở video. Trình phát tải các đoạn, giữ dữ liệu dự trữ và lựa chọn bitrate phù hợp; backend không chuyển mã lại theo mạng của từng người xem.

Upload part và playback segment khác nhau: part dùng để chuyển file nguồn lên storage; segment là đơn vị media để phát, được tạo trong bước xử lý. Không dùng trực tiếp part upload làm segment playback.

## 2. Những lựa chọn được so sánh

| Quyết định | Các phương án | Đề xuất và lý do theo phạm vi hiện tại |
|---|---|---|
| Giao thức | HLS; MPEG-DASH; cả hai | HLS cho MVP; một giao thức đủ thực hành ABR, không nhân đôi đầu ra và bài kiểm chứng |
| Xử lý media | FFmpeg chuyển mã và đóng gói; hoặc FFmpeg chuyển mã rồi Shaka Packager đóng gói | FFmpeg và ffprobe; hai công cụ cùng bộ đáp ứng xử lý và kiểm tra, chưa cần thêm packager riêng |
| Player | hls.js; Shaka Player; tự viết logic ABR | hls.js gắn với thẻ video, khớp hướng HLS và mục tiêu Chrome; dùng ABR có sẵn, không tự viết thuật toán |
| Dạng segment HLS | MPEG-TS; fragmented MP4 (fMP4) | MPEG-TS cho bản đầu để chưa cần quản lý file khởi tạo fMP4; đổi nếu kiểm chứng cho thấy cần |

Đây là đánh giá về độ vừa phạm vi, không phải benchmark hoặc kết luận rằng DASH/Shaka/fMP4 kém hơn. FFmpeg hỗ trợ cả hai dạng segment HLS; ffprobe cung cấp thông tin container và các stream. [FFmpeg HLS](https://ffmpeg.org/ffmpeg-formats.html#hls-2), [ffprobe](https://ffmpeg.org/ffprobe.html).

HLS dùng playlist; DASH dùng mô tả MPD. Cả hai hỗ trợ VOD. hls.js hỗ trợ HLS qua MediaSource Extensions; Shaka Player hỗ trợ cả DASH và HLS. Shaka Packager có hướng dẫn đóng gói HLS/DASH riêng. [HLS](https://datatracker.ietf.org/doc/html/rfc8216), [MPEG-DASH](https://www.mpeg.org/standards/MPEG-DASH/), [hls.js](https://github.com/video-dev/hls.js), [Shaka Player](https://github.com/shaka-project/shaka-player), [Shaka Packager](https://shaka-project.github.io/shaka-packager/html/).

## 3. Pipeline đề xuất để triển khai sau thiết kế

1. Tải nguồn từ object storage vào thư mục tạm riêng cho attempt của worker. Chưa stream kết quả dở dang ra cho người xem.
2. Dùng ffprobe đọc container, video/audio, thời lượng và kích thước; kiểm tra bằng nội dung thực tế thay vì tên file. Xử lý input hỏng, xoay hình, tỷ lệ ảnh và các đặc tính chưa hỗ trợ cần được xác định rõ khi xây validator.
3. Dùng FFmpeg tạo output H.264, có AAC nếu nguồn có audio; không tự thêm tiếng cho video im lặng. Dùng clip 1080p làm mẫu nghiệm thu 360p/720p, giữ tỷ lệ hình và không upscale nguồn thấp hơn.
4. Đóng gói các rendition thành HLS VOD. Ranh giới segment và keyframe giữa các bản phải phù hợp cho chuyển chất lượng. Có playlist tổng và playlist cho từng bản.
5. Kiểm tra output, rồi ghi lên prefix riêng của attempt trong storage. Kiểm tra đầy đủ mọi file được playlist tham chiếu trước khi commit READY và công bố URL.
6. Trang xem lấy URL của bộ output đã công bố, gắn hls.js với thẻ video và ghi nhận chất lượng, thời gian bắt đầu, lượng buffer và các lần gián đoạn. Quyền đọc qua HTTP/bucket policy hoặc proxy hẹp sẽ được quyết định ở thiết kế phân phối; không suy ra phải công khai toàn bộ storage.

Một job có thể dùng nhiều CPU thread dù chỉ có một job đang chạy. Ban đầu ưu tiên CPU encoding với giới hạn tài nguyên rõ ràng để đo baseline; chưa dựa vào GPU chưa xác minh của máy.

## 4. Cấu hình cần đo trước khi chốt

- Dùng khoảng 4 giây/segment làm điểm bắt đầu cho thử nghiệm, chưa là tiêu chí bắt buộc. Đo trước khi quyết định giữ hay thay đổi.
- Bitrate hai mức phải khác nhau đủ để quan sát ABR; con số và cấu hình encoder được chọn khi có clip mẫu và baseline. Không suy ra bitrate chỉ từ độ phân giải.
- Chưa chốt số thread, encoder preset, thời gian xử lý tối đa hay ngưỡng startup/buffering. Ghi cấu hình cùng số đo để hiểu đánh đổi giữa CPU, thời gian và chất lượng.
- Chọn một phiên bản cụ thể của FFmpeg/ffprobe/hls.js khi làm spike và ghi kết quả; tài liệu current không phải cấu hình có thể tái lập.

## 5. Kiểm chứng cần thực hiện

| Thử nghiệm | Bằng chứng cần thu |
|---|---|
| Clip 1080p có tiếng và không tiếng | Có hai rendition hợp lệ, audio đúng với nguồn, phát hết được |
| Nguồn độ phân giải thấp | Không upscale, không méo tỷ lệ ảnh; số rendition đúng quy tắc đã chọn |
| Tua video | Tua đến các vị trí đầu/giữa/cuối và phát tiếp được |
| Mạng nhanh → chậm → nhanh | Ghi network log, segment/rendition được tải và thời điểm thực sự phát; quan sát tự chuyển chất lượng và buffering |
| Tránh hiểu nhầm cache | Kiểm soát cache và lượng video đã buffer; giảm mạng khi đã tải hết không chứng minh ABR |
| Dừng worker sau output một phần | Video chưa READY; retry tạo bộ output hoàn chỉnh, không trộn các attempt |
| Restart và 1–3 người xem | Output được công bố còn truy cập được; ghi startup/buffering và tài nguyên |

Không hứa hết buffering ở mọi điều kiện: khi mạng chậm hơn cả rendition thấp nhất, player vẫn có thể phải chờ. Chuyển chất lượng có thể trễ vì dữ liệu đã tải trước. Hiển thị nút 360p/720p không phải bằng chứng ABR hoạt động.

**Bằng chứng hiện tại:** nghiên cứu góp phần định hướng thiết kế đã chọn, nhưng chưa chạy thử chuyển mã hoặc playback. Baseline backend/frontend và database nằm trong [lựa chọn công nghệ](../04-decisions/technology-selection.vi.md). Fixture media, playback HLS/Chrome, ABR, seek và đo tài nguyên vẫn cần kiểm chứng; xem [tiến độ](../05-implementation/progress.md).
