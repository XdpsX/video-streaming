# Tổ chức code và quy ước kỹ thuật

[English](code-organization.md) · [Thiết kế hệ thống](system-design.vi.md) · [Diagram phụ thuộc](diagrams.md#8-code-responsibilities-and-dependency-direction)

## Mục đích và trạng thái triển khai

Giúp tìm đúng nơi chịu trách nhiệm và dùng lại nghiệp vụ từ HTTP, worker, test. Giữ Node.js, TypeScript, Express, React và các workspace hiện có. Giới hạn hai tuần ưu tiên hàm rõ ràng và interface nhỏ.

Đây là quy ước cho code mới và refactor từng phần, không khẳng định code hiện tại đã tuân thủ đầy đủ. Nghiệp vụ upload hiện sở hữu port có kiểu, domain error, policy admission/replay/headroom và orchestration khởi tạo storage. `packages/db/src/upload-repository.ts` chuyển tiếp tới các thao tác DB nguyên tử hiện có; API bootstrap truyền adapter này cùng storage/capacity adapter bằng structural typing. Route chuyển domain error thành HTTP; readiness vẫn probe PostgreSQL trực tiếp vì đây là kiểm tra hạ tầng. Core không còn dependency runtime tới package DB hoặc storage. Các thao tác DB khác và xử lý job ở worker chưa được chuyển hoặc triển khai. Code completion hiện xác minh source theo luồng và ghi job nguyên tử, còn chờ nghiệm thu dịch vụ thật; recovery chưa triển khai.

Core trả kết quả session trung lập với transport, dùng field camelCase, state union kín và `Date`; core không dựng status URL hay serialize JSON công khai. API route sở hữu presenter, gồm JSON snake_case hiện tại và link `/api/v1/upload-sessions/...`. Integration test dùng PostgreSQL/SeaweedFS nằm trong project composition API, để policy test của core không tạo dependency workspace ngược.

Hướng tổ chức là phân lớp thực dụng, dùng port nhỏ tại ranh giới với hệ thống bên ngoài. Không bắt buộc tạo package domain riêng, interface cho mọi hàm hoặc đổi framework.

## Trách nhiệm và phụ thuộc được phép

| Vị trí / vai trò | Chịu trách nhiệm | Không đặt ở đây |
|---|---|---|
| `apps/api/src/main.ts`, bootstrap API/worker | Đọc config đã kiểm tra, tạo client/adapter, nối dependency, khởi động và dừng process | Quy tắc upload, SQL, tạo client theo từng request |
| Route và middleware API | Đọc HTTP, kiểm tra cấu trúc đầu vào, gọi nghiệp vụ, chuyển kết quả/lỗi thành HTTP/OpenAPI | SQL, gọi SDK trực tiếp, quyết định capacity/lease, retry mutation |
| Entrypoint `apps/worker` | Lập lịch batch reconciliation hữu hạn, truyền tín hiệu hủy, chờ shutdown | Bản sao orchestration upload hoặc SQL |
| Nghiệp vụ ứng dụng trong `packages/core` | Điều phối upload/admission/ownership/reconciliation; quyết định khi nào gọi DB/storage | Express request/response, HTTP status trong lỗi domain mới, SDK command, SQL/query builder |
| Hàm policy thuần trong feature của core | Tính kích thước part, kiểm tra dữ liệu/trạng thái và điều kiện retry từ tham số tường minh | I/O, biến môi trường, timer, tự đọc đồng hồ hệ thống |
| Port do core sở hữu | Mô tả đúng khả năng persistence/storage/capacity mà nghiệp vụ cần | Type Knex/S3, CRUD tổng quát, transaction ẩn |
| Adapter `packages/db` | SQL, row lock, giờ DB, mutation có điều kiện và chuyển reservation nguyên tử; đổi row thành record thuần | HTTP response, gọi storage, điều phối toàn bộ upload |
| Adapter `packages/storage` | Chuyển thao tác thành S3, phân trang, stream, timeout và chuẩn hóa lỗi SDK | Admission policy, chuyển trạng thái, truy cập DB |
| React component | Hiển thị form, tiến độ và thao tác | Retry multipart, hashing, giao thức storage |
| Hook theo feature, ví dụ `useUpload` | Trạng thái React, cancel/dọn khi unmount, nối action với controller | Lập lịch PUT hoặc chi tiết SQL/storage |
| Controller upload browser | Danh tính file/request đã lưu, điều phối session, truyền part và retry qua dependency | React hook, render DOM, fetch trực tiếp ngoài HTTP adapter |
| Adapter HTTP/hash/persistence browser | Fetch/PUT, hash qua Web Worker, lưu draft local đã kiểm tra | Quyết định toàn bộ workflow |

Luồng gọi: entrypoint → nghiệp vụ ứng dụng → port → adapter. Bootstrap tạo adapter cụ thể và truyền vào cho API/worker. Trong cấu trúc đích, core import contract của chính mình; adapter đáp ứng contract bằng structural typing hoặc import type. Không tạo vòng phụ thuộc workspace/project reference. Contract dùng ở browser không được kéo theo thư viện chỉ chạy trên Node.

Port chỉ cần là TypeScript interface nhỏ hoặc object chứa hàm. Factory ghép các thành phần, không cần DI container. Không đổi tên Knex thành repository rồi truyền nguyên query builder vào nghiệp vụ. Import cụ thể hiện tại có thể tồn tại trong giai đoạn chuyển đổi có kiểm chứng; không gọi giai đoạn đó là đã đảo ngược phụ thuộc hoàn toàn.

### Tính nguyên tử thuộc contract persistence

Repository cung cấp thao tác nguyên tử có ý nghĩa nghiệp vụ, như `claimInitialization`, `attachStorageUpload` và sau này `finalizeUpload`. Implementation kiểm tra ownership hiện tại, thực hiện toàn bộ SQL liên quan trên cùng transaction/connection. Core quyết định thứ tự các thao tác; DB adapter bảo đảm ranh giới nguyên tử đã cam kết.

Không tách chuyển reservation thành các lệnh `saveSession`, `saveJob`, `releaseToken` độc lập. Không giấu gọi storage trong SQL transaction. Chỉ thêm abstraction transaction liên repository khi có nhu cầu cụ thể; hiện giữ transaction tường minh. Interface repository không chứng minh row lock đúng; vẫn cần test PostgreSQL thật.

### Đầu vào, đầu ra, validation và lỗi

- Ở biên HTTP/local storage, bắt đầu từ `unknown`, kiểm tra cấu trúc cần thiết rồi trả dữ liệu có kiểu. `payload as T` không kiểm tra dữ liệu lúc chạy.
- Tách DTO giao tiếp khỏi record nghiệp vụ khi khác ý nghĩa; mapper có thể là hàm nhỏ, không bắt buộc class. Sau parse dùng request type cụ thể thay vì `Record<string, unknown>`.
- Dùng union hữu hạn cho state, discriminated union cho message/result. Kiểm tra state bên ngoài trước khi thu hẹp kiểu; không ép string tùy ý thành union.
- HTTP kiểm tra hình thức truyền tải; application/persistence vẫn bảo vệ invariant cho worker và caller khác. Kiểm tra lặp ở các biên tin cậy có thể cần thiết. Chia sẻ quy tắc thuần khi phù hợp, không để browser import client backend.
- Lỗi dự kiến có domain code hoặc typed result. API đổi thành HTTP; worker đổi thành quyết định recovery. Khi chuyển đổi phải giữ status/code/retry đã mô tả trong contract.
- `TypeError` ngoài dự kiến là lỗi nội bộ, không tự động là lỗi nhập liệu. Nhận diện riêng lỗi JSON/body limit. Ghi lỗi bất ngờ cùng request/session ID; không ghi credential hoặc signed URL.
- Giữ khả năng suy luận input/output của SDK. Không dùng `as never`, `any`, generic response tự chọn để vượt kiểm tra kiểu. Assertion cần thiết phải cục bộ và dựa vào validation hoặc contract thư viện.

## Áp dụng SOLID

SOLID nói về trách nhiệm và contract; có thể áp dụng bằng hàm và composition, không cần dựng cây kế thừa.

| Nguyên tắc | Áp dụng cụ thể | Giới hạn |
|---|---|---|
| Single responsibility | Tách điều phối truyền part, reconciliation, vòng đời heartbeat và state React | Tách theo lý do thay đổi, không theo hạn mức số dòng/file |
| Open/closed | Truyền implementation storage/hash/persistence; có thể thay adapter | Không tạo plugin registry cho provider giả định; sửa policy khi yêu cầu đổi là bình thường |
| Liskov substitution | Implementation/fake giữ cùng ý nghĩa cancel, lỗi, ownership và cam kết mutation | Cùng chữ ký hàm chưa chứng minh hành vi thay thế được |
| Interface segregation | Nghiệp vụ chỉ nhận khả năng initialization/upload/completion mà nó cần | Tách interface khi consumer khác nhau; không tạo interface cho mọi helper |
| Dependency inversion | Contract thuộc application; bootstrap nối DB/storage/capacity cụ thể | Truyền Knex vào là injection, nhưng chưa đảo ngược phụ thuộc đầy đủ |

## Pattern nên dùng và hoãn

| Pattern / thực hành | Quyết định và vị trí | Lý do / chi phí |
|---|---|---|
| Adapter | S3, mapping row DB, HTTP/hash/persistence browser | Chi tiết bên ngoài nằm một nơi; hiện đã có một phần |
| Repository | Interface persistence upload nhỏ với thao tác domain nguyên tử khi chuyển dependency của core | Contract rõ; tránh `BaseRepository<T>` và lớp CRUD tổng quát |
| Factory + composition root | Giữ `createApp`, `createUploadStorage`, `createUploadController`; nối khi startup | Vòng đời và khả năng thay dependency khi test rõ, không cần container/decorator |
| Application service / use case | Hàm đặt theo hành vi tạo session, đối chiếu part và sau này completion | Dùng chung API/worker; không thêm chuỗi controller/service/manager chỉ chuyển tiếp |
| State machine | Type state hữu hạn, guard chuyển trạng thái, mutation DB kiểm tra ownership | Giữ state bền vững; chưa cần thư viện hoặc class cho mỗi state |
| Strategy | Tham số hàm cho hành vi đã thực sự thay thế được, ví dụ hashing | Có policy thứ hai thật mới cân nhắc mở rộng; không tạo abstraction chỉ để có tên pattern |
| Observer / progress callback | Giữ callback tiến độ từ controller tới UI | Notification UI tạm thời không thay thế state session/job bền vững |
| Unit of work | Giữ DB transaction tường minh trong thao tác adapter nguyên tử | Chưa cần framework transaction tổng quát |
| CQRS/event sourcing, mediator/event bus, saga engine, abstract factory, singleton service locator | Hoãn | Chưa có nhu cầu cụ thể; tăng tầng gián tiếp và việc quản lý vòng đời/recovery |

Upload nhiều bước có bài toán recovery, nhưng không bắt buộc dùng saga framework. Dùng persisted intent, reconciliation và owner check đã thiết kế.

## Đặt tên, tổ chức và review

- Nhóm hành vi theo feature trong package hiện có khi code lớn lên; không chuyển toàn repo thành các thư mục toàn cục `controllers/services/repositories`. Public export có chủ đích; `index.ts` chủ yếu ghép/export, không tích lũy implementation không liên quan.
- Ưu tiên tên như `reconcileStoredParts`, `transferPartBatch`, `upload-admission`, `upload-sessions`. Tránh `helpers`, `common`, `manager`, `utils` chứa đủ thứ không cùng trách nhiệm.
- Đặt tên constant policy kèm đơn vị. Tính part theo thông số session đã kiểm tra hoặc kiểm tra rõ geometry được hỗ trợ; không âm thầm lệch cấu hình server. Không sửa migration lịch sử chỉ để gom constant.
- Tách kiến thức/hành vi lặp, không gom mọi cặp dòng giống nhau. Khi extract vẫn phải thấy thứ tự cancel, chờ request kết thúc trước retry, lease ownership và transaction.
- Trạng thái render React đến từ state/hook, không chỉ mutation ref. Ref giữ abort handle; hook còn phải quản lý busy state và dọn tài nguyên khi unmount.
- Typecheck cả test lẫn source, không emit test vào production. Chạy TypeScript lúc runtime không chứng minh type đúng. Fake bổ sung cho test DB/storage/browser thật.
- Trước khi nhận thay đổi, lần theo một request: HTTP ở route, quyết định ở core, mutation nguyên tử ở DB, SDK ở storage. Kiểm tra import, side effect và hành vi, không chỉ tên thư mục.

## Phương án và lý do lựa chọn

1. Giữ file hiện tại, chỉ sửa style/tên: rẻ trước mắt nhưng vẫn để intake policy trong route và core phụ thuộc DB cụ thể. Chưa giải quyết mục tiêu rõ layer.
2. **Hướng chọn: giữ workspace, refactor theo hành vi, thêm port nhỏ ở ranh giới hiện có.** Giải quyết coupling quan sát được, giữ transaction/recovery tường minh và giới hạn thời gian. Áp dụng dần qua regression check.
3. Full Clean Architecture/DDD framework, generic repository, DI container: có thể hợp sản phẩm lớn hơn nhưng tăng abstraction chưa có yêu cầu hiện tại. Chỉ xét lại khi độ phức tạp thực tế cần. Quyết định này không kéo theo đổi framework/DBMS.

Đây là đánh giá cho dự án này, không khẳng định mọi open source dùng chung một kiến trúc.

## Nguồn open source và giới hạn

Đọc ngày 2026-12-03. Link nhánh có thể đổi; đây là nguồn tham khảo, không phải pin dependency tái lập. Không sao chép hoặc chạy source bên ngoài.

| Nguồn chính đã đọc | Quan sát | Bài học cho dự án |
|---|---|---|
| [Kiến trúc Outline](https://github.com/outline/outline/blob/main/docs/ARCHITECTURE.md), [command tạo document](https://github.com/outline/outline/blob/main/server/commands/documentCreator.ts) | Tách route, command, policy, presenter; command vẫn dùng context và ORM model | Học cách gọi tên trách nhiệm; không coi là Clean Architecture thuần hoặc bê Koa/ORM/queue sang |
| [Route product Medusa](https://github.com/medusajs/medusa/blob/develop/packages/medusa/src/api/admin/products/route.ts), [workflow tạo product](https://github.com/medusajs/medusa/blob/develop/packages/core/core-flows/src/product/workflows/create-products.ts) | POST gọi workflow riêng; workflow ghép các bước có tên | Nghiệp vụ tái sử dụng ngoài HTTP; không cần workflow SDK/container của họ |
| [Node.js Best Practices: layer](https://github.com/goldbergyoni/nodebestpractices/blob/master/sections/projectstructre/createlayers.md) | Khuyến nghị tách entrypoint, logic, data access; đây là guide, không phải audit app đang vận hành | Củng cố cách phân lớp nhỏ với dữ liệu thuần qua biên |
| [Express: xử lý lỗi](https://expressjs.com/en/5x/guide/error-handling/) | Promise trả về từ handler Express 5 bị reject sẽ tới middleware lỗi | Khi sửa route có thể bỏ catch chỉ chuyển tiếp; giữ catch chuyển nghĩa lỗi/recovery |
| [TypeScript: narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html) | Runtime check thu hẹp unknown; discriminated union giúp xét trường hợp rõ ràng | Kiểm tra dữ liệu ngoài; ép kiểu không chứng minh dữ liệu đúng |

Chỉ đọc các file/luồng được dẫn; độ phổ biến không chứng minh code đúng. Chưa audit transaction/recovery của các repo đó. Chưa được cung cấp hoặc review source Procureflow; tài liệu này không chẩn đoán implementation của dự án đó.

## Ranh giới trình duyệt và lỗi đã kiểm chứng

Component render state từ `useUpload`; hook quản lý Start/Resume/Pause, busy tường minh, chống thao tác chồng và abort khi unmount. Controller giữ việc nhận dạng file/draft/session; kiểu request tạo phiên và progress dùng chung nằm trong `upload/contracts.ts`. `part-transfer` khai báo đúng các thao tác API và PUT storage nó cần, điều phối batch hai part, chờ sibling kết thúc trước khi đối chiếu/retry, gom cách dựng progress và quản lý rõ lúc bắt đầu/dừng heartbeat.

HTTP adapter parse response thành kiểu từ `unknown`, kiểm tra state session và geometry part, đồng thời dùng lỗi HTTP, network và protocol có kiểu. Adapter giữ nguyên AbortError khi đọc body; lỗi TypeError lúc đọc body thành công được xem là lỗi network có thể retry, còn JSON sai là lỗi protocol. Với phản hồi non-2xx, body lỗi hoặc không đọc được sẽ fallback về HTTP status đã biết; AbortError và lỗi bất ngờ vẫn được truyền lên. Request tạo phiên có kiểu riêng nên caller không thể truyền record tùy ý. Kiểm tra response không thay cho xác minh PostgreSQL/storage ở server; nó ngăn dữ liệu API sai hoặc chưa hỗ trợ đi vào luồng gửi part.

Storage gọi SDK trực tiếp để giữ inference command/output, dùng chung timeout options; stream Node được thu hẹp bằng `instanceof Readable`. Compiler kiểm tra cả source và test TypeScript; cấu hình test dùng `noEmit`. DB adapter chuyển lỗi validation, capacity, idempotency và session đã biết thành domain error; API map các mã đó về HTTP status hiện hành. TypeError bất ngờ trả 500 với detail chung. JSON sai/body quá lớn giữ 400/413; log lỗi bất ngờ chỉ chứa request ID và mã lỗi. Ranh giới application/adapter của luồng upload đã được chuyển và có bằng chứng PostgreSQL/SeaweedFS/API; xử lý job của worker và recovery vẫn ngoài phạm vi; completion còn chờ nghiệm thu dịch vụ thật. Xem [bằng chứng](../05-implementation/experiments/code-quality.md#backend-application-and-adapter-boundary).
