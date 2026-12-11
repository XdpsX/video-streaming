# Kế hoạch refactor để học luồng upload dễ hơn

> Tài liệu điều phối tạm. Phiên triển khai đọc [AGENTS.md](../../AGENTS.md), dùng `superpowers:executing-plans` nếu có và làm từng phần bên dưới. Không tự tạo thêm agent, stage hoặc commit. Phiên lập plan chỉ ghi tài liệu, chưa sửa code.

**Mục tiêu:** Người học có thể lần từ nút trên giao diện tới nghiệp vụ và thao tác database/storage bằng tên hàm và thứ tự bước rõ ràng. Giảm việc phải hiểu cơ chế DI trước khi hiểu system design.

**Phạm vi:** Code upload/create, part transfer, resume, completion đang tồn tại ở FE và BE; các caller, test, export và tài liệu bị ảnh hưởng trực tiếp. Giữ Node.js + TypeScript + Express, React/Vite, PostgreSQL/Knex và SeaweedFS. Không đổi framework, thêm thư viện DI hay triển khai tính năng mới.

**Nguồn:** [Chỉ mục](../README.md), [tiến độ](progress.md), [API](../02-design/api-contract.md), [dữ liệu/trạng thái](../02-design/data-and-states.md), [quy ước code EN](../02-design/code-organization.md) / [VI](../02-design/code-organization.vi.md), [diagram](../02-design/diagrams.md), [bằng chứng completion](experiments/upload-completion.md). Quy trình bền vững vẫn ở AGENTS.md.

## Điểm xuất phát và giới hạn bằng chứng

- Upload và resume đã được nghiệm thu trong giới hạn của các báo cáo tương ứng. Các finding completion đã đóng trong phạm vi re-review; kiểm chứng PostgreSQL/SeaweedFS/Chrome completion vẫn chưa được ghi nhận đầy đủ.
- Người dùng cho biết đã upload thành công. Đây là thông tin hữu ích để thử lại trên môi trường hiện tại, không thay cho bằng chứng job duy nhất, reservation, assembled digest và các ca lỗi.
- Core hiện dùng `UploadDependencies`, repository/storage port và các hàm nhận object dependency. Browser có `createUploadController(overrides)` và tiếp tục truyền dependency xuống part transfer. Cần giảm thao tác lần theo các object này.
- `packages/db` hiện phụ thuộc `packages/core`. Không cho core import ngược DB để đạt vẻ ngoài “gọi trực tiếp”; điều đó tạo vòng phụ thuộc và làm quản lý client/transaction khó hơn.
- Đây là refactor hành vi tương đương. Nếu baseline có lỗi thực tế, ghi và sửa thành phần việc riêng với behavioral check thất bại trước; không âm thầm sửa thêm trong lúc di chuyển code.

## Các phương án và lựa chọn cho kế hoạch

| Phương án | Lợi ích | Đánh đổi / kết luận |
|---|---|---|
| Chỉ thêm comment, giữ toàn bộ cách truyền dependencies | Diff nhỏ | Người học vẫn phải lần qua nhiều tầng; chưa đáp ứng yêu cầu |
| Import trực tiếp mọi thứ ở cả FE/BE | Hàm gọi dễ lần theo | Core import DB hiện gây cycle; singleton DB/storage làm test cô lập và shutdown khó hơn. Không áp dụng đại trà |
| FE import trực tiếp; BE nối adapter một lần, các hàm nghiệp vụ dùng dependency đã được giữ trong closure | Giảm indirection mà vẫn giữ test sự cố và ownership | Còn một điểm inject ở bootstrap BE. Đây là lựa chọn đề xuất cho plan, không phải xóa toàn bộ DI |
| Chuyển NestJS hoặc thêm DI container/class hierarchy | Có cấu trúc framework quen thuộc | Tốn chuyển đổi, không loại bỏ DI hay độ phức tạp nghiệp vụ; ngoài phạm vi |

**Hướng triển khai:** Gọi các hàm nghiệp vụ bằng tham số nghiệp vụ. BE gom kết nối adapter vào factory service duy nhất cho feature; không chuyền object `dependencies` qua từng helper. FE dùng API/hash/persistence hiện có bằng import trực tiếp, không dựng một bộ interface/factory mới để thay bộ cũ. Chỉ tạo module mới khi tách được một trách nhiệm thật sự.

## Ràng buộc và cách viết comment

- Đọc từ trên xuống phải thấy các bước chính; không gom lại thành một file khổng lồ, cũng không tách mỗi bước thành một wrapper một dòng.
- Giữ lớp HTTP, nghiệp vụ, atomic persistence và SDK riêng về trách nhiệm. Bỏ bớt cách nối hàm không đồng nghĩa bỏ validation, domain error, DTO mapping hoặc transaction.
- Comment trước các block có ý nghĩa system design: lưu intent, acquire/renew ownership, storage call ngoài transaction, đối soát kết quả chưa rõ, đợi sibling request dừng, xác minh nguồn và finalize atomic.
- Comment giải thích vì sao cần bước/thứ tự/điều kiện, không dịch lại tên hàm. Không bắt buộc comment ở mọi if/loop. Dùng tiếng Anh nhất quán trong source hiện có; giải thích học tập bằng tiếng Việt trong tài liệu đọc code.
- Không ép logic nhiều dòng thành biểu thức ngắn khó hiểu. Biến có tên cụ thể như `session`, `claim`, `actualParts`, `verifiedSource`, tránh tên chung như `data`, `manager` khi có tên nghiệp vụ rõ hơn.
- Giữ nguyên SQL transaction cùng connection, token/state/lease guard, DB time và storage reconciliation. Không đưa network call vào transaction.
- Giữ năm waiting reservation, một runner/slot và tối đa ba execution attempts; completion tạo không attempt. Không hạ giới hạn/cắt recovery contract để làm code trông ngắn hơn.
- Giữ file tối đa 500,000,000 bytes, part 16,777,216 bytes, hai PUT đồng thời, ba batch attempt, hashing incremental và Web Worker, signed URL không quá 300 giây/quyền session.
- Không xóa test quan trọng vì test làm refactor khó hơn. Không biến test behavior thành test chỉ kiểm tra tên hàm hoặc thứ tự gọi implementation.

## Các nguy cơ phải review

1. Đơn giản hóa controller làm mất key khi create response bị mất, hoặc vô tình thay ý nghĩa upload mới/resume. Giữ regression idempotency hiện tại; sửa UX “upload lại cùng file” là việc riêng.
2. Import trực tiếp FE làm test rò mock, tạo Worker thật trong Node hoặc làm mất cancellation. Mock ở boundary có cleanup sau từng test; không thêm mutable service registry vào production.
3. Gom BE service làm API và test dùng nhầm client/schema, tạo dependency cycle hoặc mở client khi import. Bootstrap vẫn sở hữu vòng đời client; factory chỉ giữ object được truyền vào.
4. Di chuyển part transfer làm retry trước khi sibling PUT dừng hoặc không đối soát trước retransmit. Giữ các test concurrency, pause và lost receipt response.
5. Di chuyển completion làm mất abort reason, nuốt lỗi bất ngờ hoặc stale owner finalize. Giữ regression stream/timeout/lease loss và kiểm tra DB thật cho ownership/atomicity.

## Phần 1: ghi quy ước và baseline, rồi dừng nếu baseline chưa rõ

**File đọc/sửa:** `AGENTS.md`, `docs/02-design/code-organization{,.vi}.md`, `docs/04-decisions/technical-decisions{,.vi}.md`; báo cáo mới `docs/05-implementation/experiments/readability-refactor.md`.

- [x] Đọc source hiện tại, Git working tree và index. Tìm toàn bộ caller/test của `createUploadController`, `transferParts`, các export upload trong core và `createUploadRepository`. Ghi bản đồ thay đổi vào báo cáo; không sửa file ngoài phạm vi.
- [x] Chạy các check ở cuối plan trước refactor; ghi phiên bản, lệnh, exit code, runtime có/không có. Docker từng lỗi không chứng minh runtime hôm nay vẫn lỗi. Không tự dừng service hoặc xóa volume để có baseline sạch.
- [x] Cập nhật AGENTS.md và quy ước EN/VI để nêu rõ ưu tiên người học, comment theo bước system design, import trực tiếp khi phù hợp và inject có lý do cụ thể. Không xóa quy tắc transaction/ownership.
- [x] Bổ sung ADR tiếp theo cho mức áp dụng DI ưu tiên khả năng đọc; giữ ADR-017 làm lịch sử và chỉ rõ phần nào được điều chỉnh. Ghi các lựa chọn ở trên, giữ stack và trách nhiệm layer. Không tuyên bố code đã refactor.

**Điểm kiểm tra:** Quy ước không còn đồng thời bắt buộc “mọi operation phải nhận dependency object” và yêu cầu bỏ nó; baseline có kết quả thật hoặc giới hạn rõ ràng.

## Phần 2: frontend dùng hàm trực tiếp, rồi review riêng

**File:** `apps/web/src/upload/controller.ts`, `part-transfer.ts`, `useUpload.ts`, `api.ts`, `hash.ts`, `persistence.ts`, `completion-outcome.ts`; test trong `apps/web/test/`, `tests/e2e/`. Không bắt buộc thay tất cả file nếu không có caller bị ảnh hưởng.

**Giao diện đích:** Export các hàm module `upload(file, title, signal, onProgress)`, `resumeUpload(file, sessionId, signal, onProgress)` và `completeUpload(file, sessionId, signal, onProgress)`, giữ return `Promise<UploadSession>`. `transferParts(file, session, signal, onProgress)` giữ kết quả/hành vi cũ. Hook import các hàm này trực tiếp; không tạo controller factory ở React.

- [x] Dùng lại các regression hiện có làm characterization check. Bổ sung chỉ khi thiếu ca observable: key được giữ khi mất create response, pause đợi PUT dừng, retry đối soát trước gửi lại, polling terminal state và wrong-file rejection trước PUT.
- [x] Bỏ dependency bag và override API khỏi luồng production controller/transfer. Import `uploadApi`, `putPart`, `hashFile`, `loadDraft`, `saveDraft` tại module thật sự dùng chúng. Giữ `signal` và progress callback vì đó là đầu vào/vòng đời nghiệp vụ, không phải abstraction thừa.
- [x] Điều chỉnh test tại boundary thay vì thêm service locator: dùng `mock.method(uploadApi, ...)` cho HTTP operations và `mock.method(globalThis, 'fetch', ...)` khi kiểm tra PUT/transport; khôi phục mock sau từng test. Dùng localStorage test double và Worker test double ở môi trường test cho `hashFile`, không thêm tham số `testMode`/global override vào production.
- [x] Worker double trong test chỉ mô phỏng giao thức message/cancel bằng fixture digest; giữ test `hashBlob` với digest thật và Chrome Worker hiện có để không nhầm fake Worker chứng minh hashing thật. Không đọc/giữ cả file lớn trong production để làm test tiện hơn. Có thể dùng helper nhỏ dưới `apps/web/test/` cho các test dùng chung cùng boundary.
- [x] Viết comment cho các bước hash → lưu draft trước mutation → create/replay → transfer; trong transfer ghi rõ đối soát, giới hạn hai PUT và settle-before-retry. Giữ code phase rõ ràng thay vì bọc tất cả bằng một executor mới.
- [x] Cập nhật caller/test/import/exports trong cùng phần việc. `completionOutcome` vẫn xử lý union state rõ ràng; component chỉ render, hook giữ state/busy và abort khi unmount.
- [x] Chạy web test, typecheck, lint và browser upload/resume/completion khi runtime có sẵn. Review code và bằng chứng trước khi sang BE. Nếu runtime bị chặn, ghi rõ phần FE mới chỉ được xác minh đến đâu. (Web/unit và static check đạt; browser chưa chạy lại sau refactor vì API origin chưa listen. Review trước khi sang BE đã hoàn tất; xem báo cáo evidence.)

**Điều kiện dễ đọc:** Từ nút Start trong App có thể lần tới một hàm `upload`, rồi thấy API/hash/persistence thật qua import. Không cần mở file cấu hình dependency để biết hàm nào chạy.

## Phần 3: backend nối adapter một lần, rồi review riêng

**File:** `packages/core/src/uploads.ts`, `uploads/completion.ts`, `uploads/contracts.ts`, `index.ts`; `apps/api/src/main.ts`, `app.ts`, `routes/uploads.ts`; các test core/API và `apps/api/test/core-uploads.test.ts`. Chỉ sửa `packages/db/src/upload-repository.ts` và package/TS references khi thật sự bị ảnh hưởng.

**Giao diện đích:** `createUploadService({ repository, storage, capacity })` trả các method `createSession(input)`, `getSession(sessionId)`, `createPartUrls(...)`, `getParts(sessionId)`, `reportPartReceipt(...)`, `heartbeat(sessionId)`, `complete(sessionId)`, `getVideoStatus(videoId)`. Giữ kiểu input/output domain hiện có. Chữ ký part URLs/receipt lấy nguyên business arguments hiện có, bỏ dependency argument; không đổi HTTP schema.

- [x] Giữ test của core thông qua factory với repository/storage doubles ở điểm khởi tạo duy nhất. Không xóa fault injection hoặc đổi test PostgreSQL sang mock để tránh sửa caller.
- [x] Factory tạo service giữ adapter trong closure. Method và private helper dùng trực tiếp tên `repository`/`storage`; caller truyền session ID/input, không tiếp tục truyền object dependency qua mỗi bước. Không tạo singleton database/storage khi import.
- [x] Completion dùng factory riêng trong feature, nhận adapter một lần và được upload service nối một lần. API cũ và dependency bag đã bỏ khỏi public core exports; logic completion vẫn ở module riêng.
- [x] API bootstrap tạo concrete clients và service; app/router nhận service nghiệp vụ. Routes parse input, gọi `uploads.complete(sessionId)` và trình bày response. `createApp` giữ database readiness; SQL không nằm trong route.
- [x] Giữ core ports và chạy fault/integration tests; bỏ type dependency bag đã dư sau khi callers được đổi. DB adapter vẫn giữ thao tác domain nguyên tử.
- [x] Giữ các guard/source checks; thêm comment cho intent, lease ownership, storage I/O, ambiguous response và atomic finalization.
- [x] Kiểm tra production/dev/test workspace graph bằng typecheck/build; core không import DB/storage SDK. Cập nhật export, reference, import và API integration fixtures bị ảnh hưởng.
- [x] Core/API/DB/storage tests và static checks đạt. Code review xác nhận transaction/ownership flow vẫn đi qua repository và không có client singleton mới hoặc mutable test registry. Worker recovery không nằm trong refactor.

**Điều kiện dễ đọc:** Route gọi method nghiệp vụ bằng input cụ thể; đọc method thấy thứ tự các bước và tên repository/storage rõ. Việc chọn adapter chỉ phải đọc khi tìm hiểu khởi tạo hoặc kiểm thử, không phải mỗi lần lần luồng.

## Phần 4: comment các block quan trọng và tài liệu đọc code

**File:** Source đã chạm ở hai phần trước; `docs/05-implementation/code-reading-guide{,.vi}.md` (mới), `docs/README.md`, `docs/02-design/code-organization{,.vi}.md`, diagram số 8 trong `docs/02-design/diagrams.md`, `docs/05-implementation/runbook.md`.

- [x] Đọc lại từng flow create/upload/resume/complete, thêm comment ngắn cho thứ tự/guard nơi lý do không hiện từ lệnh gọi.
- [x] Comment giải thích intent trước storage, lease ownership, settle-before-retry, ambiguous response và commit nguyên tử theo owner token.
- [x] Viết guide EN/VI theo luồng tạo session và complete từ UI tới SQL/storage, gồm input/output, state, transaction và đường truyền bytes; guide không phụ thuộc plan này.
- [x] Cập nhật diagram, quy ước, chỉ mục và runbook; bổ sung lệnh migration cho máy mới và giữ acceptance limits.
- [x] Lần theo App bằng code và xác nhận chỗ lưu/dùng idempotency key, gửi bytes, lưu intent và chuyển reservation; tên service thể hiện rõ adapter được nối ở bootstrap.

## Phần 5: kiểm chứng và bàn giao

- [ ] Chạy toàn bộ lệnh dưới đây; đọc kết quả từng lệnh riêng, không để command sau che exit code của command trước. Ghi mọi lỗi setup, test chưa chạy và giới hạn vào báo cáo `experiments/readability-refactor.md`. Mọi lệnh đã chạy và đạt trừ browser E2E, chưa chạy do API origin không có listener.
- [ ] Chrome thật: upload ít nhất ba part, pause/reload/resume cùng file, từ chối khác bytes, complete và đọc lại trạng thái. Giữ kiểm tra lost response, hai PUT tối đa và Worker lifecycle từ suite hiện có. Chưa chạy lại sau refactor vì API không lắng nghe; hai lỗi baseline còn mở.
- [x] PostgreSQL/storage thật: API suite xác minh source digest, completion lặp/đồng thời, job và reservation; DB suite giữ stale owner/lease/rollback checks. Chrome vẫn là gate riêng.
- [x] Ghi việc đã làm, cách đọc code, kết quả/lệnh/giới hạn; cập nhật `progress.md` với báo cáo và guide. Completion vẫn đang chờ browser acceptance.
- [x] Review hành vi và khả năng lần theo; xác nhận không thêm singleton client, mutable test registry hoặc wrapper dư, comment phản ánh invariant thật.
- [x] Việc tiếp theo rõ ràng: chạy lại Chrome flow khi API/runtime hoạt động; chỉ sau khi completion gate đạt mới làm Recovery. Không stage/commit và giữ cache build ngoài thay đổi nguồn.

## Lệnh kiểm tra từ repository root

```powershell
npm run test --workspace packages/core
npm run test --workspace apps/web
npm run test --workspace packages/db
npm run test --workspace packages/storage
npm run test --workspace apps/api
npm run test:upload-browser
npm run typecheck
npm run lint
npm run build
git diff --check
```

Đối với prose-only: kiểm tra link, consistency EN/VI và diff, không chạy ứng dụng chỉ vì sửa tài liệu. Đối với refactor logic: dùng suite hiện có và regression thiếu có ý nghĩa; code di chuyển thuần túy không phải lỗi mới cần cố ý tạo RED. Nếu phát hiện bug trong lúc refactor, tách behavioral RED → fix → GREEN theo AGENTS.md.

## Tiêu chí kết thúc và những việc không làm

Plan đạt yêu cầu khi mỗi phần có file/caller/test cụ thể, hướng gọi dễ đọc hơn, comment giải thích lý do các block system design, và hành vi quan trọng không bị cắt. Số dòng giảm không tự chứng minh code dễ hiểu. Giữ lịch sử lựa chọn và các test thất bại có ý nghĩa.

Không đổi NestJS, thêm container/framework, viết lại schema, thay API, thêm auth, playback, cleanup tổng thể, cảnh báo đóng tab hay sửa UX upload lại cùng file. Không đổi nội dung database/video người dùng. Không xóa DI bằng mọi giá: chỉ giữ một điểm nối adapter BE có lý do rõ ràng và không rò cách nối đó vào từng lời gọi nghiệp vụ.

Tài liệu này mô tả công việc dự kiến, không phải bằng chứng refactor/test đã hoàn tất. Các skill tùy chọn hỗ trợ triển khai; không phải dependency runtime hoặc nguồn quyết định thay cho quy trình repository.
