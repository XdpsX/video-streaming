# Media Job Runner Implementation Plan

**Mục tiêu** — Tiếp nhận job `QUEUED` từ luồng upload hiện tại, xác thực nguồn MP4 và chứng minh worker có thể phục hồi an toàn sau khi tiến trình bị dừng.

**Kiến trúc** — API tiếp tục hoàn tất upload và ghi job. Worker claim job trong PostgreSQL, tải nguồn từ SeaweedFS vào thư mục tạm của attempt, rồi gọi ffprobe và kiểm tra decode. Bước này nghiệm thu đến điểm bàn giao nguồn hợp lệ cho encoder qua chương trình kiểm thử riêng. Luồng worker mặc định tiếp tục xử lý upload recovery cho đến khi pipeline có đường xử lý đầy đủ.

**Tham chiếu** — [Yêu cầu FR-02, FR-03, FR-06 và FR-08](../01-context/requirements-and-constraints.md), [thiết kế trạng thái và giao dịch](../02-design/data-and-states.md), [quyết định công nghệ](../04-decisions/technical-decisions.md), [tiến độ](progress.md) và [quy trình AGENTS.md](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session). Thực hiện tuần tự theo từng deliverable khi bắt đầu triển khai.

## Điểm tiếp tục sau review ngày 2026-12-12

`packages/media/src/process.ts` và `packages/media/test/process.test.ts` chạy child bằng mảng đối số, giới hạn stdout/stderr, hỗ trợ timeout/hủy, gửi SIGKILL khi cần và chờ `close`. [Bằng chứng Linux](experiments/media-job-runner.md#linux-direct-child-termination-checks-2026-12-12) lưu kiểm tra tiện ích. Bước A đã nối package và pin FFmpeg/ffprobe. Các bước B–D cho local-file inspection đã qua fixture matrix, error contract, full decode, local-only network checks và build/typecheck/lint; kết quả cuối ở [evidence](experiments/media-job-runner.md#local-file-inspection-acceptance-2026-12-13). Worker thực tế tại `apps/worker/src/main.ts` vẫn chạy upload recovery.

Recovery đã có lần chạy với dịch vụ thật đạt core 22/22, PostgreSQL 15/15, worker 3/3 và restart/revocation 5/5. [Bằng chứng](experiments/upload-recovery.md#rerun-with-services-available-2026-12-12) giữ nguyên giới hạn browser còn mở. Phần 1 bên dưới lưu lại các ca nghiệm thu liên quan; dùng kết quả mới này khi tiếp tục, rồi kiểm tra thay đổi kể từ lần chạy trước để quyết định ca cần chạy lại.

**Deliverable B–D đã nghiệm thu** — `@video-streaming/media` kiểm tra file local, fixture matrix và full decode. Duration tính theo timeline chung gồm start time và điểm kết thúc của container cùng stream được chọn. Ca AAC kết thúc sau giây 300 dù movie header là 100 giây bị từ chối; ca kết thúc đúng giây 300 được nhận. Linux suite cuối 21/21, build/typecheck/lint đạt. [Bằng chứng](experiments/media-job-runner.md#presentation-timeline-duration-correction-2026-12-13).

**Cách thực hiện** — Làm tuần tự theo quy trình AGENTS.md. Giữ các thay đổi/index hiện có. Plan điều phối công việc triển khai; staging và commit cần yêu cầu riêng.

### A. Nối package và chốt runtime media

**File** — Tạo `packages/media/package.json`, `tsconfig.json`, `tsconfig.test.json`, `src/index.ts`; sửa root `package.json`, `package-lock.json`, `tsconfig.json` và `Dockerfile`. Dùng cấu hình `packages/core` làm mẫu. Sửa Compose nếu cần runtime riêng để chạy media test.

- [x] Thêm `@video-streaming/media` vào workspace, root build references và `typecheck:tests`; export tiện ích process hiện có. Thêm script root `test:media` gọi test workspace để có một entrypoint kiểm thử dùng lại được.
- [x] Pin cùng package FFmpeg/ffprobe `7:5.1.9-0+deb12u1` trong image Node đã pin digest; dựng image, kiểm tra version và tạo/probe/decode clip H.264/AAC. Sau review, nguồn apt được cố định tại Debian Snapshot `20261211T000000Z`; build `--no-cache`, hash file source, version tool và Linux 8/8 đều đạt. Test media dùng riêng `tsconfig.test.json`; lint qua khi thêm một file test. [Bằng chứng sửa review](experiments/media-job-runner.md#media-lint-growth-and-archived-package-sources-2026-12-12).
- [x] Suite process qua entrypoint mới đạt 8/8 Linux; root build/typecheck/lint đạt. Windows đạt 6 pass và hai Linux-only skip sau khi chạy lệnh nguyên bản qua đường thực thi được cấp quyền.

### B. Chốt predicate bằng fixture và kiểm tra metadata

**File** — Tạo `scripts/generate-media-fixtures.mjs`, `packages/media/src/probe.ts`, `packages/media/test/input-validation.test.ts`. Ghi fixture recipe, tool version, output và predicate vào `experiments/media-job-runner.md`; cập nhật phần chính sách media trong cặp `data-and-states{,.vi}.md` khi đã đo thực tế.

**Interface đã triển khai** — `inspectLocalMedia(file, { workspace, signal, sizeLimit, durationLimit, ffprobePath, ffmpegPath })` trong `probe.ts` trả `Inspection` gồm display size, duration bảo thủ, thông tin audio và stream index. Dữ liệu ffprobe được kiểm tra cấu trúc trước khi predicate đọc từng field. Validation ném lỗi có mã ổn định và giữ cause; package export type/error để runner dùng chung hợp đồng.

- [x] Tạo fixture ngắn trong thư mục tạm riêng bằng generator: H.264/AAC, silent, rotation+SAR, 480p, dưới 360p, sai container/codec, nhiều video/audio, subtitle/attached picture, HDR, 10-bit, empty video/audio và payload corrupt. Track `data` được kiểm tra qua phản hồi ffprobe JSON có kiểm soát; muxer fixture không tạo track data phù hợp. Fixture lớn dùng sparse `free` box; test chỉ dọn thư mục riêng.
- [x] Quan sát probe JSON thật và kiểm tra container brand, stream topology, pixel format, metadata HDR, display matrix, duration và SAR. Fixture SDR không khai báo màu được nhận; rotation không hỗ trợ/mâu thuẫn bị từ chối; fixture thật SAR 2:1 + rotation 90° hiển thị 360×1280.
- [x] Boundary byte, dimension và timeline duration đạt trên Linux suite 21/21. AAC start 298.872s/end 301s với movie header 100s bị từ chối; stream kết thúc đúng 300s được nhận và trả duration 300s. [Finding và correction evidence](experiments/media-job-runner.md#presentation-timeline-duration-correction-2026-12-13).
- [x] Predicate dùng realpath, kích thước file và probe data thật: một H.264 `yuv420p`, tối đa một AAC; từ chối track khác, HDR/high-bit-depth, QuickTime brand/container không hỗ trợ và metadata sai cấu trúc. Media package giữ độc lập với upload domain trong core; caller truyền được giới hạn riêng.
- [x] Linux suite và standalone generator xác nhận fixture hợp lệ trả metadata đúng, fixture sai trả mã lỗi dự kiến. [Bằng chứng local-file inspection](experiments/media-job-runner.md#local-file-inspection-acceptance-2026-12-13).

### C. Probe và full decode qua tiện ích process

**File** — Hoàn thiện `probe.ts`, tạo `packages/media/test/input-inspection.test.ts`, bổ sung exports trong `src/index.ts`.

**Interface dự kiến** — `inspectMediaInput(filePath: string, options: { workspaceRoot: string; signal?: AbortSignal }): Promise<ValidatedMediaInput>`. Hàm kiểm tra kích thước file local, gọi ffprobe, parse/validate, rồi decode toàn bộ video và audio đã chọn trước khi trả thành công. Resolve đường dẫn thực của workspace/file, kiểm tra containment bằng path-relative theo nền tảng và chỉ nhận file thường; từ chối directory, FIFO/device và đường dẫn hoặc symlink thoát workspace trước khi spawn. File thuộc workspace riêng của caller; caller bảo đảm nguồn và đường dẫn giữ nguyên trong thời gian inspection. Download, hash và quyền sở hữu attempt được triển khai ở phần runner.

- [x] ffprobe và FFmpeg đều dùng `-protocol_whitelist file`, `-enable_drefs 0` và `-use_absolute_path 0`. Playlist HTTP bị probe/decode từ chối; loopback listener nhận 0 request. MP4 có external `url ` data-reference entry được inspect từ bytes nội bộ mà listener vẫn nhận 0 request; symlink thoát workspace bị từ chối trước spawn. Tham chiếu [protocol options](https://ffmpeg.org/ffmpeg-protocols.html#Protocol-Options) và [MOV demuxer](https://ffmpeg.org/ffmpeg-formats.html#mov_002fmp4_002f3gp).

- [x] File có header/probe đọc được nhưng payload video hoặc audio hỏng đều bị từ chối. Mỗi stream được chọn kiểm tra riêng: video framecrc phải có frame; AAC PCM phải có sample; full decode sau đó dùng `-xerror`, `-abort_on empty_output_stream` và null output. Video rỗng/audio sample table rỗng bị từ chối; silent clip hợp lệ được nhận. [FFmpeg CLI](https://ffmpeg.org/ffmpeg.html#Advanced-options).
- [x] Dùng `runMediaProcess` với argv array, stdin đóng, signal, stderr cap 64 KiB, probe stdout cap 1 MiB, probe timeout 30 giây, full decode timeout 20 phút và stdout null; fixture kiểm chứng các cờ decode.
- [x] Metadata được kiểm tra trước decode; stream mapping theo index. Có regression cho tên file đặc biệt, stdout overflow, JSON/stream shape lỗi, binary biến mất, probe exit/signal, cancellation và timeout.
- [x] Error code phân biệt input/runtime/cancel/timeout, giữ cause. Caller chờ child `close`/reap trước khi trả; test timeout/cancel xác nhận PID child đã thoát.
- [x] Fixture chạy trên image Linux đã pin. Cancellation và timeout probe được kiểm tra qua inspection; timeout bỏ qua SIGTERM và bị reap trước khi trả `MEDIA_TIMEOUT`.

| Tình huống | Kết quả tại ranh giới inspection | Ý nghĩa cho runner |
|---|---|---|
| Metadata sai chính sách | `MediaInputError`, `MEDIA_UNSUPPORTED` hoặc `MEDIA_METADATA_INVALID` | Terminal input |
| File hỏng, decode lỗi hoặc stream rỗng | `MediaInputError`, `MEDIA_DECODE_FAILED` | Terminal input |
| File ngoài workspace hoặc không phải file thường | `MediaInputError`, `MEDIA_FILE_INVALID` | Từ chối trước spawn |
| Binary thiếu/không khởi chạy được | `MediaInspectionError`, `MEDIA_TOOL_UNAVAILABLE`, giữ nguyên OS code trong cause | Runtime/configuration |
| Child đóng bởi signal ngoài cơ chế hủy/timeout | `MediaInspectionError`, `MEDIA_TOOL_SIGNAL`, giữ signal | Runtime interruption |
| stdout vượt cap | `MediaInspectionError`, `MEDIA_OUTPUT_LIMIT` | Giới hạn vận hành, cần chẩn đoán |
| Quá thời gian | `MediaInspectionError`, `MEDIA_TIMEOUT` | Runner quyết định theo attempt/context |
| Caller hủy | `MediaInspectionError`, `MEDIA_CANCELLED` | Dừng theo caller, giữ abort cause |
| Probe exit khác 0 khi đọc file | `MediaInputError`, `MEDIA_PROBE_FAILED` | Terminal sau khi runtime/cấu hình tool được xác minh |
| JSON tool không parse được | `MediaInspectionError`, `MEDIA_PROBE_OUTPUT_INVALID` | Hợp đồng tool/runtime |

Lỗi do cờ không hỗ trợ hoặc cấu hình launcher được kiểm tra khi khởi động runtime; giữ loại runtime/configuration khi phát hiện. Chỉ map exit lỗi thành lỗi input khi command đã qua kiểm tra cấu hình. Với nhiều nguyên nhân đồng thời, nguyên nhân đầu tiên đã xác lập được giữ nguyên.

### D. Nghiệm thu và bàn giao

- [x] `npm.cmd run build`, `npm.cmd run typecheck` và `npm.cmd run lint` đạt. Media host command gặp `uv_os_get_passwd returned ENOMEM` trong tsx; suite tương đương trên image Linux đã pin đạt 21/21, không skip. Tool version và lệnh đầy đủ nằm trong evidence.
- [x] Generator, cách gọi package với file local, metadata/error codes, fixture output, phạm vi và giới hạn được ghi trong evidence/runbook. Cặp data/state EN/VI đã cập nhật; không đổi luồng hệ thống nên không cần sửa diagram. Fixture sinh tạm bằng recipe.
- [x] Review lại duration theo timeline, rotation/SAR, track phụ, corruption, error mapping và child cleanup; regression suite cuối đạt. Bàn giao package tại ranh giới local-file inspection; runner/storage integration thuộc deliverable sau.

**Điều kiện hoàn thành** — Root build/test nhận package; suite process Linux 8/8 còn đạt; matrix fixture nhận/từ chối đúng chính sách; cả hai tool chỉ nhận file thường trong workspace và bài HTTP listener nhận 0 request; file hỏng hoặc một stream đã chọn rỗng bị decode chặn; timeout/hủy kết thúc child; hợp đồng mã lỗi qua đủ các ca trong bảng; tool/fixture/lệnh chạy được ghi để tái lập. FR-02 được kiểm chứng ở ranh giới file local. Nghiệm thu FR-02 qua nguồn storage và job thật nằm ở phần 4.

**Thứ tự sau deliverable này** — Xác minh process tree khi worker chết và cơ chế ngăn takeover khi child còn sống → quyền xử lý/heartbeat/retry PostgreSQL ở phần 3 → runner đọc nguồn thật ở phần 4 → HLS và publish nguyên tử → player/ABR → cleanup và nghiệm thu đầu cuối. Browser upload vẫn là gate mở cần khép trước nghiệm thu tích hợp toàn luồng.

## Ràng buộc

- Node.js + TypeScript worker riêng với Express API. Tối đa 1 runner, 5 reservation chờ và 3 attempt mỗi job, kể cả lần đầu.
- Dùng giờ PostgreSQL. Lease 30 giây, heartbeat khoảng 5 giây, poll khoảng 5 giây với backoff khi lỗi. Retry lần 2 sau 5 giây và lần 3 sau 20 giây. Job giữ execution slot trong `RETRY_WAIT`.
- Nguồn tối đa 500.000.000 byte và 300 giây. Sau chuẩn hóa rotation, cạnh dài tối đa 1920 px và cạnh ngắn tối đa 1080 px. Đầu vào MP4, đúng một video H.264, tùy chọn một audio AAC. Báo lỗi rõ cho HDR, high-bit-depth và track ngoài phạm vi.
- Chạy media tool bất đồng bộ với mảng đối số, giới hạn thời gian chạy và dung lượng log giữ lại. Thiết kế đặt giới hạn FFmpeg ban đầu là 20 phút và stderr tail 64 KiB.
- Giữ nguồn qua các lần retry. Tạo fixture riêng, dùng tài nguyên local và chỉ dọn file, storage key, schema hoặc container của bài kiểm thử.

## 1. Chạy lại nghiệm thu upload ở commit hiện tại

Lần chạy ngày 2026-12-12 với dịch vụ sẵn sàng đã xác minh sửa đổi late multipart. Lỗi Docker access ở lần trước được giữ trong experiment như lịch sử. Kết quả hiện hành ở [recovery evidence](experiments/upload-recovery.md#rerun-with-services-available-2026-12-12).

- [x] Build và recovery với PostgreSQL/SeaweedFS thật đã chạy. Core 22/22, PostgreSQL 15/15, worker 3/3 đạt sau khi sửa fixture vượt capacity.
- [x] Revocation/restart thật đạt 5/5, bao gồm held PUT và worker replacement trong phạm vi experiment. Chạy lại check bị ảnh hưởng khi có thay đổi runtime tiếp theo.
- [ ] Chạy browser suite và kiểm tra ca completion dùng file tạm, upload/resume và cleanup fixture. Ghi kết quả mới vào [bằng chứng recovery](experiments/upload-recovery.md), [bằng chứng completion](experiments/upload-completion.md) và [tiến độ](progress.md). Nếu runtime vẫn bị chặn, phần thiết kế hoặc kiểm thử độc lập có thể tiếp tục, còn nghiệm thu tích hợp giữ trạng thái mở.

Lần browser gần nhất đạt cleanup 2/2 rồi báo fail cả bốn ca; command bị ngắt khi teardown còn chạy, nguyên nhân chi tiết chưa được xác minh. Browser acceptance tiếp tục mở.

```powershell
npm.cmd run test:upload-recovery
node --env-file-if-exists=.env --import tsx --test tests/recovery/upload-restart.test.ts apps/api/test/upload-process-restart.test.ts
npm.cmd run test:upload-browser
```

## 2. Xác minh vòng đời child trước takeover

Probe/decode và workspace theo checklist A–D ở trên. Phần này kiểm chứng vòng đời worker/process tree trước reclaim tự động.

- [x] Direct-child utility có bằng chứng Linux 8/8 cho bounded output, timeout/hủy và chờ child thoát khi parent còn sống. Process tree sau worker chết cần check riêng bên dưới.
- [x] Linux/Compose đạt 3/3 với SIGTERM, SIGKILL và ngắt kết nối PostgreSQL. Worker mới bị chặn khi FFmpeg cũ còn giữ khóa, kể cả khi Node đã chết. [Bằng chứng và giới hạn](experiments/media-job-runner.md#worker-process-lifetime). Kiểm tra lease và giữ slot trong DB thuộc phần 3, chưa bật reclaim tự động.

## 3. Hoàn thiện quyền xử lý và retry trong PostgreSQL

**File dự kiến** — tái sử dụng `claimNextQueuedJob(database, leaseSeconds?)` trong `packages/db/src/index.ts`; các thao tác duy trì quyền và kết thúc attempt đặt ở `packages/db/src/processing-jobs.ts`. Viết `packages/db/test/processing-jobs.test.ts` với helper schema riêng hiện có. Kiểm tra schema trước khi quyết định thêm migration.

**Biểu diễn slot trong `RETRY_WAIT`** — Giữ `job_id`, token cũ và lease cũ trên slot để thỏa constraint hiện có. Token được lưu chỉ biểu diễn slot đang được giữ. Mọi renew/finalize/publish của owner phải kiểm tra job và current attempt còn `RUNNING`, đúng attempt/token và lease còn hiệu lực. Chuyển retry làm attempt cũ hết quyền trong cùng giao dịch với job `RETRY_WAIT`. Giao dịch retry due khóa slot/job, xác nhận child cũ đã dừng, rồi thay token/lease và tạo attempt mới nguyên tử. Nếu quá trình triển khai cần biểu diễn khác, thêm migration được kiểm tra để giữ nguyên bất biến capacity.

- [ ] Test PostgreSQL thật chứng minh token cũ bị từ chối trong `RETRY_WAIT` dù slot vẫn giữ token đó, job khác còn `QUEUED`, và hai worker tranh retry chỉ tạo một attempt mới. Bao phủ commit không chắc chắn và kiểm tra lại trạng thái theo attempt ID.

- [ ] Viết kiểm tra thất bại với kết nối riêng cho hai claimer, heartbeat cạnh tranh với recovery và owner cũ ghi sau takeover. Giữ giao dịch claim hiện có: chuyển job/video sang xử lý, tạo attempt/token, nhận slot và giải phóng đúng waiting reservation trong cùng giao dịch.
- [ ] Thêm thao tác renew với `jobId`, `attemptId` và `ownerToken`. Renew chỉ khi lease còn hiệu lực và đồng bộ lease của job/slot trong cùng giao dịch. Khi renew bị từ chối hoặc không còn xác nhận được quyền trong thời hạn, worker hủy tải/probe/decode và chờ child dừng.
- [ ] Ghi lỗi retryable hoặc terminal bằng điều kiện quyền tương ứng. Lỗi terminal đóng attempt, ghi `FAILED` cho job/video và giải phóng slot nguyên tử. Lỗi retryable đóng attempt cũ, giữ slot cho cùng job và đặt `next_attempt_at`. Khi đủ điều kiện và đã xác minh tiến trình cũ ngừng, tạo attempt/token mới và tăng count đúng một lần.
- [ ] Kiểm tra thứ tự lấy khóa nhất quán và các bất biến: attempt 2 và 3 đúng hạn, job khác vẫn `QUEUED` trong lúc chờ, lần 3 thất bại thì kết thúc, stale token không thay đổi job/video/slot. Với kết quả commit không chắc chắn, đọc lại trạng thái theo định danh attempt trước khi quyết định bước tiếp theo.

## 4. Kiểm tra đường chạy từ nguồn upload đến đầu vào encoder

**File dự kiến** — `apps/worker/src/media-job-runner.ts`, `apps/worker/test/media-job-runner.test.ts` và một bài kiểm thử tích hợp child-process cho media runner. Tái dùng `headSource`/`readSource` từ storage và metadata nguồn đã xác minh khi hoàn tất upload.

- [ ] Qua entrypoint kiểm thử, đưa một job có nguồn thật qua claim, đọc stream vào file tạm riêng, chặn vượt kích thước trong lúc đọc, đối chiếu kích thước/digest, probe và decode. Kiểm tra heartbeat vẫn chạy khi child hoặc I/O bị giữ và vòng upload recovery tiếp tục xử lý batch. Lỗi hủy/cleanup chỉ tác động tới workspace của attempt.
- [ ] Với nguồn hợp lệ, bài tích hợp giữ tại điểm bàn giao cho encoder để quan sát `PROCESSING`, sau đó dùng fixture để kiểm tra shutdown hoặc takeover. Khẳng định `published_attempt_id` vẫn null. Với nguồn sai, kiểm tra `FAILED`, một attempt duy nhất, slot được giải phóng, nguồn còn và quyền xử lý chuyển được cho job kế tiếp.
- [ ] Kill worker trong lúc media child đang chạy. Worker thay thế phục hồi cùng job sau khi xác nhận child cũ đã dừng. Kiểm tra bằng PostgreSQL và quan sát tiến trình thực: tối đa một child media đang hoạt động, owner cũ không ghi được, cùng logical job và attempt mới đúng số.
- [ ] Chạy `npm.cmd run build`, `npm.cmd run typecheck`, `npm.cmd run lint`, các suite DB/worker/media và bài tích hợp trên PostgreSQL/SeaweedFS thật. Ghi tên lệnh media/integration sau khi nối workspace. Lưu lệnh, phiên bản, fixture, kết quả và giới hạn trong `experiments/media-job-runner.md`, cập nhật tiến độ, runbook và tài liệu thiết kế EN/VI hoặc Mermaid nếu hành vi được triển khai thay đổi.

Sau khi duyệt runner, phần kế tiếp là một lát HLS phát được: encode vào prefix riêng của attempt, xác thực playlist/segment, công bố `READY` nguyên tử và phát qua route chỉ phục vụ output đã công bố. Nghiệm thu FR-06 đầu cuối cần chạy lại restart với video phát được.
