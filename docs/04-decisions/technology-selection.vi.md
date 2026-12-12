# Lựa chọn công nghệ cho bản triển khai đầu tiên

**Trạng thái:** Node.js + TypeScript + Express là baseline backend đã chốt (ADR-013); React + TypeScript + Vite là baseline frontend đã chốt (ADR-016). Pin runtime, database và storage đã cố định. Môi trường/storage và upload ban đầu đã có bằng chứng; sửa đổi database admission đã qua suite hồi quy trong schema cô lập và review độc lập. Resume có bằng chứng local và đang chờ review độc lập; complete/recovery, tích hợp media rộng và benchmark còn thiếu.

[Thiết kế](../02-design/system-design.vi.md) · [API](../02-design/api-contract.vi.md) · [Nhật ký quyết định](technical-decisions.vi.md) · [Bản tiếng Anh](technology-selection.md).

## 1. Bộ công nghệ ban đầu

### Pin runtime, storage và công cụ nền tảng

Các pin chính xác dưới đây đã được ghi vào manifest/lockfile theo các nhánh phát hành ổn định còn hỗ trợ. Chưa phải tất cả đều được kiểm tra runtime. Node 24 vẫn là nhánh LTS và khớp Node 24.22.1 cài trong máy. Tag Compose là pin phiên bản, chưa xác minh digest của image.

| Thành phần | Pin ban đầu |
|---|---|
| Node | `24.22.1` (`node:24.22.1-bookworm-slim`) |
| FFmpeg / ffprobe | Cùng package Debian Bookworm `ffmpeg=7:5.1.9-0+deb12u1` |
| PostgreSQL | `postgres:18.6` |
| SeaweedFS | `chrislusf/seaweedfs:4.55` |
| Express | `5.3.0` |
| TypeScript / TSX | `5.9.3` / `4.23.0` |
| pg / @types/pg | `8.23.1` / `8.23.1` |
| Vite | `8.4.0` |
| ESLint / typescript-eslint | `10.16.0` / `8.74.0` |
| AWS SDK S3 / presigner | `3.1182.0` / `3.1182.0` |
| React / React DOM | `19.3.1` / `19.3.1` |
| React type definitions | `@types/react` `19.3.3`; `@types/react-dom` `19.3.0` |
| Incremental browser SHA-256 | `js-sha256` `1.0.0` |

`package-lock.json` ghi đầy đủ dependency bắc cầu. Xem [runbook local](../05-implementation/runbook.md) và [báo cáo thực nghiệm](../05-implementation/experiments/local-runtime-and-storage.md) để biết lệnh và giới hạn kiểm chứng.

Dockerfile chung của API/worker pin image Node bằng digest `sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c` và cài cả hai media tool từ cùng package Debian. Lựa chọn này tái sử dụng runtime Bookworm hiện có cùng hỗ trợ H.264/AAC đóng gói sẵn. `infra/debian.sources` cố định index archive Debian và Debian Security tại `20261211T000000Z`, bao gồm Bookworm updates, để phân giải package từ index và file đã lưu trữ. Base image đã pin cố định các package có sẵn. Build cần truy cập archive và npm registry. [Package Debian](https://packages.debian.org/bookworm/ffmpeg), [hướng dẫn phân phối FFmpeg](https://ffmpeg.org/download.html), [Debian Snapshot](https://snapshot.debian.org/).

Base image chưa có CA bundle hệ thống, nên apt dùng HTTP với chữ ký Release và hash package được kiểm chứng qua `debian-archive-keyring.gpg`. `Check-Valid-Until: no` chỉ áp dụng cho hai source đã đóng băng vì metadata Release lưu trữ hết hạn theo thời gian. Kiểm tra chữ ký vẫn bật. Khi chủ động cập nhật dependency media, cập nhật cùng timestamp snapshot, pin tool và evidence. [Hướng dẫn apt snapshot](https://snapshot.debian.org/#usage).

### Pin thư viện database

- Knex `3.3.0` và pg `8.23.1`, được ghim trong `packages/db/package.json` và `package-lock.json`.
- Runner migration gọi API migration của Knex. ESM loader của CLI lỗi với runtime Node 24; lỗi và cách thay thế được ghi tại [bằng chứng database](../05-implementation/experiments/database-admission.md). Review sau đó phát hiện rollback migration còn lỗi; xem [finding](../05-implementation/experiments/database-admission-review.md).

| Vai trò | Lựa chọn | Vì sao có mặt |
|---|---|---|
| Backend API | Node.js + TypeScript + Express 5; Zod kiểm tra request | HTTP/JSON, router, validation và middleware lỗi; OpenAPI cần được khai báo/kiểm tra riêng |
| Database điều phối | PostgreSQL | Video, upload, part, job, attempt, reservation và idempotency mapping cần transaction/khóa/ràng buộc duy nhất |
| Truy cập database | Knex + pg; Knex migrations | Query builder/SQL rõ ràng, transaction và lịch sử thay đổi schema; chưa dùng ORM |
| Hàng đợi công việc | Bảng job PostgreSQL | Cùng transaction với metadata, chưa thêm broker riêng |
| Worker | Node.js + TypeScript, process riêng, chung module nghiệp vụ với API | Claim, heartbeat, retry, reconciliation và điều khiển process media |
| Object storage | SeaweedFS một node, volume bền vững | Cấu hình local đã qua kiểm tra Chrome về multipart, CORS/ETag, chữ ký/hết hạn, dữ liệu sau restart và đối soát resume; resume chờ review độc lập, tài nguyên còn chưa đo |
| Client storage | AWS SDK for JavaScript v3: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` | Gọi API S3 và ký URL; phải kiểm chứng với endpoint SeaweedFS, không giả định mọi hành vi giống AWS |
| Xử lý media | FFmpeg + ffprobe | Kiểm tra, chuyển mã, đóng gói và kiểm tra output |
| Playback | HLS VOD + hls.js, H.264/AAC, segment MPEG-TS ban đầu | Một pipeline ABR hai mức để kiểm chứng trên Chrome |
| Giao diện | React + TypeScript + Vite | UI upload trực tiếp và resume sau reload đã triển khai, Express phục vụ dưới dạng static assets; resume chờ review, complete chưa làm |
| Chạy local | Docker Compose trên Docker/WSL2 | Khởi động API, worker, PostgreSQL và storage với cấu hình có thể lặp lại |
| Quan sát | Log có cấu trúc + request/video/job/attempt ID, thời gian và số đo tài nguyên | Điều tra lỗi và ghi kết quả thực nghiệm trước khi thêm monitoring stack |

Các workspace dùng test runner có sẵn của Node với schema PostgreSQL cô lập và SeaweedFS thật khi cần kiểm chứng tích hợp. Upload ban đầu cũng đã được kiểm tra trên Chrome thật qua DevTools tạm; project chưa cài Playwright. Tập trung bảo vệ hành vi, race và recovery thay vì viết test hình thức cho từng chi tiết tài liệu.

Nguồn về khả năng công cụ: [Express 5](https://expressjs.com/en/5x/api.html), [Zod](https://zod.dev/), [Knex transaction](https://knexjs.org/guide/transactions.html), [Knex migrations](https://knexjs.org/guide/migrations.html), [pg transaction](https://node-postgres.com/features/transactions), [AWS SDK JS v3](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/javascript_s3_code_examples.html), [Vitest](https://vitest.dev/guide/), [Vite](https://vite.dev/guide/), [Compose](https://docs.docker.com/compose/). Các lý do phù hợp với project là đánh giá thiết kế, không phải số đo hiệu năng.

## 2. Vì sao Node.js + TypeScript + Express?

| Phương án | Lý do cân nhắc | Vì sao chọn/chưa chọn hiện tại |
|---|---|---|
| Python/FastAPI | Baseline trước ưu tiên tích hợp API và orchestration | Đã bỏ vì người dùng không thích Python; sở thích học tập bị bỏ sót khi chọn ban đầu |
| Java/Spring Boot | Phù hợp nếu mục tiêu chính là học hệ sinh thái Java/Spring | Người dùng muốn đổi khỏi Java để có trải nghiệm mới |
| Node.js/TypeScript/Express | Người dùng chọn rõ ràng; TypeScript dùng cả API, worker và frontend | Chọn làm baseline hiện tại, khớp động lực học và các vai trò đã thiết kế |
| Go | Có thể xây API/worker bằng binary và mô hình concurrency riêng | Chưa có yêu cầu triển khai hoặc hiệu năng đo được khiến Go cần thiết |

Express được chọn theo yêu cầu người dùng, không đổi ngầm sang NestJS/Fastify. Chưa có benchmark chứng minh ngôn ngữ/framework nào nhanh nhất. Transcoding do FFmpeg process thực hiện; thời gian chuyển mã phải đo với cùng cấu hình, không suy ra từ ngôn ngữ backend.

API/worker dùng I/O bất đồng bộ; không gọi `spawnSync`, đọc cả video vào RAM hoặc làm việc CPU dài trực tiếp trong event loop. Transaction dùng cùng connection/transaction handle từ đầu đến cuối, không trộn lệnh ngoài transaction qua pool. Knex là query builder/migration; dùng SQL rõ ràng cho claim, row lock và cập nhật có điều kiện, chưa thêm ORM để che các cơ chế đang học. Express cần middleware validation/error và tài liệu OpenAPI được khai báo rõ; không giữ giả định FastAPI tự sinh chúng.

Không dùng Promise, timer hoặc task trong RAM thay cho job bền vững. Worker chạy bằng entrypoint riêng; các tác vụ điều phối vẫn dùng database làm nguồn sự thật. Dùng `child_process.spawn` với mảng argument và không qua shell để điều khiển FFmpeg, kèm timeout, log giới hạn và thu hồi process group trong Linux container. Heartbeat tiếp tục trong lúc chờ process media. [Node child process](https://nodejs.org/api/child_process.html).

## 3. Vì sao một PostgreSQL, chưa thêm DBMS?

| Phương án | Đánh giá theo bài toán hiện tại |
|---|---|
| PostgreSQL | Chọn cho metadata và job; ràng buộc, transaction và row locking phù hợp với thiết kế điều phối |
| SQLite | Tốt cho nhiều ứng dụng local đơn giản; project muốn thực hành API/worker cùng ghi và claim công việc theo mô hình server database |
| Một RDBMS server khác như MySQL | Là phương án thay thế hợp lệ; chưa có ràng buộc hệ sinh thái hay phép đo cần chuyển sang nó. Chưa thực hiện so sánh hiệu năng |
| Thêm document DB, Redis hoặc search engine | Chưa có nhu cầu document độc lập, cache có số đo, hoặc tìm kiếm trong MVP để biện minh thêm dịch vụ |

PostgreSQL có cơ chế `SKIP LOCKED` cho truy cập bảng dạng queue; SQLite nhấn mạnh mô hình embedded/local và có giới hạn về ghi đồng thời. [PostgreSQL](https://www.postgresql.org/docs/current/sql-select.html), [SQLite](https://www.sqlite.org/whentouse.html).

Đây là lựa chọn một DBMS **cho bản đầu**, không phải nguyên tắc cấm nhiều DBMS. Object storage không thay database metadata, và queue là một vai trò hiện đang được bảng job đảm nhiệm. Nếu thêm một DBMS/broker, cần chỉ rõ chủ sở hữu dữ liệu, nguồn sự thật và cách xử lý ghi giữa hai hệ thống.

## 4. Những thành phần chưa thêm

- RabbitMQ/SQS/Redis queue/Celery: giữ các phương án đã nghiên cứu, chưa triển khai vì bảng job đang đáp ứng vai trò đã thiết kế. Broker/outbox trở thành bài mở rộng nếu đổi trọng tâm học hoặc yêu cầu.
- Vue cũng phù hợp nhưng React là baseline đã chốt. Vanilla TypeScript ít dependency hơn nhưng cần tự điều phối DOM/state nhiều hơn. Hiện chưa có nhu cầu cụ thể cho Angular, Next.js/SSR, Redux hoặc UI component suite.
- Nginx/CDN/cache: chưa thêm cho bản đầu. API cung cấp đường đọc media có kiểm tra publication và đọc stream từ storage; phạm vi local 1–3 viewer được dùng kiểm chứng. Vì media đi qua API nên phải ghi nhận chi phí băng thông/tài nguyên của phương án này, không coi đây là thiết kế phân phối production.
- Kubernetes, Kafka, Elasticsearch và monitoring stack riêng: chưa có vai trò bắt buộc trong các yêu cầu hiện tại.

Đường đọc media phải giới hạn theo video/attempt đã công bố và danh sách resource hợp lệ; private storage không cho browser tự GET nguồn/output tạm. Frontend static build có thể do API phục vụ để giảm số service runtime. Truyền media phải streaming/bounded memory, hỗ trợ headers cần thiết và request hủy, không đọc toàn bộ video vào RAM.

## 5. Cách đóng gói local

Có 4 runtime service: `api`, `worker`, `postgres`, `storage`. API và worker là hai process riêng trong một codebase, có thể dùng chung image nhưng command khác nhau; chúng vẫn dùng chung CPU/RAM local và cần ownership bền vững cùng supervision subprocess. React không thêm runtime service. Build frontend static assets cho Express phục vụ; Vite dev server chỉ dùng khi phát triển UI.

PostgreSQL và storage có volume riêng. Worker có vùng tạm riêng, dọn được; startup không tự xóa volume. API và storage chỉ publish port cần thiết lên loopback máy host. Browser dùng endpoint storage truy cập được từ host, worker dùng endpoint nội bộ; URL đã ký không được đổi hostname tùy tiện.

Không cài toàn bộ tool trực tiếp vào Windows nếu container có thể đáp ứng. Compose local và storage browser spike đã được kiểm chứng; xem [runbook](../05-implementation/runbook.md) và [bằng chứng storage](../05-implementation/experiments/local-runtime-and-storage.md). Điều này chưa chứng minh xử lý media hoặc giới hạn tài nguyên.

## 6. Cửa kiểm chứng trước khi coi baseline là hoạt động

1. Pin phiên bản ổn định được hỗ trợ và ghi đúng runtime/image. Môi trường local, readiness PostgreSQL và storage browser spike đã đạt theo runbook/evidence.
2. Review độc lập sửa đổi database: từ chối claim không có reservation theo cách atomic; rollback migration an toàn; xác nhận up/rollback/up và test hồi quy trên schema PostgreSQL thật được cô lập.
3. Trước media implementation, kiểm tra fixture ngắn có/không audio, hai mức, HLS/Chrome, seek/throttling và đo tài nguyên/cấu hình encoder.
4. Sau khi database gate đạt, dựng luồng upload → job → playback và kiểm chứng dần recovery/race/cleanup.

Nếu spike không đạt, ghi rõ thất bại, phương án thay thế và lý do đổi trong nhật ký. Không coi một công nghệ đã chọn là đã chứng minh đúng.
