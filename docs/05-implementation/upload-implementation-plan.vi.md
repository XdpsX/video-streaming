# Kế hoạch triển khai hoàn tất upload và phục hồi

[Bản tiếng Anh](upload-implementation-plan.md). Tài liệu điều phối tạm; hai bản có cùng phạm vi và cổng review.

> Phiên triển khai dùng `superpowers:executing-plans` nếu có, thực hiện từng phần một. Không tạo thêm agent, stage hay commit. Tuân theo [AGENTS.md](../../AGENTS.md#ai-assisted-sdlc-durable-workflow-for-every-session).

**Mục tiêu:** Ghép và xác minh file gốc, tạo đúng một job xử lý bền vững, sau đó phục hồi upload bị gián đoạn mà không cần browser hoặc API còn chạy.

**Kiến trúc:** API lưu ý định thực hiện; core dùng port do core sở hữu để điều phối storage. DB adapter chịu trách nhiệm chuyển trạng thái atomic có kiểm tra quyền. Process worker riêng hiện có sẽ chạy đối soát hữu hạn. React hiển thị trạng thái đã lưu; Express phục vụ static build.

**Công nghệ:** Giữ Node.js + TypeScript + Express, React/Vite, Knex/PostgreSQL và SeaweedFS/S3 đã pin. Kế hoạch không yêu cầu thêm framework, DBMS, broker hay dependency.

**Nguồn thiết kế:** [Yêu cầu](../01-context/requirements-and-constraints.vi.md), [API](../02-design/api-contract.vi.md), [dữ liệu/trạng thái](../02-design/data-and-states.vi.md), [hệ thống](../02-design/system-design.vi.md), [quy ước code](../02-design/code-organization.vi.md), [diagram chung](../02-design/diagrams.md).

## Tiếp tục từ bằng chứng

Upload ban đầu và resume đã nghiệm thu trong giới hạn ghi tại [review upload](experiments/upload-initial-review.md), [review resume](experiments/upload-resume-review.md), [sửa đổi browser/backend](experiments/code-quality.md). Checklist cũ được thay bằng các kết quả này, không còn là công việc đang chờ. Giữ các regression về initialization, truyền part và cancellation tiếp tục pass. Completion/recovery chưa triển khai hoặc kiểm chứng.

| Thứ tự | Phần việc | Cổng review |
|---|---|---|
| Tiếp theo | Completion: lưu intent, xác minh object, một job chờ, trạng thái browser | Dừng sau kiểm tra integration/browser thật; tự phục hồi khi process chết vẫn chưa hoàn tất |
| Sau review completion | Recovery: worker đối soát, tiếp quản ownership, hết hạn và bằng chứng restart | Dừng trước xử lý job/media; chỉ sau đó mới nghiệm thu toàn bộ vòng đời upload |

Ngoài phạm vi: FFmpeg/ffprobe, kiểm tra codec/duration, transcoding, playback, danh sách video đầy đủ, auth, cleanup tổng thể/thủ công và cloud. QUEUED chứng minh bytes đúng và job đã lưu, chưa chứng minh media hợp lệ/phát được. Không đánh dấu READY hay tạo processing attempt ở đây.

## Ràng buộc chung

- Năm waiting reservation gồm session đang upload và job chờ; một execution slot vẫn rảnh. Giới hạn ba lần xử lý giữ nguyên; phần này tạo không attempt.
- File gốc tối đa 500,000,000 bytes; part 16,777,216 bytes, tối đa hai PUT đồng thời từ browser. Kiểm tra size từng part/tổng và SHA-256 toàn file bằng stream, không giữ toàn file trong RAM.
- UPLOADING hết hạn sau 24 giờ không hoạt động; heartbeat khoảng 30 giây, GET không gia hạn. URL tối đa 300 giây và không vượt quyền session. Heartbeat trễ không hồi sinh phiên hết hạn.
- Lưu CREATING/COMPLETING trước side effect storage. Dùng DB time, operation token và lease 120 giây, renew khoảng 20 giây. Storage call nằm ngoài SQL transaction, có timeout hữu hạn; cancellation/timeout phải bao phủ cả lúc đọc stream body.
- Lease hết hạn không chứng minh storage call cũ đã dừng. Đối soát storage và request còn chạy trước complete/abort/delete xung đột. Mỗi lần ghi sau storage phải kiểm tra state/token hiện tại.
- Core trả domain record có kiểu rõ ràng, không trả HTTP status/URL hay kiểu Knex/S3. API ánh xạ HTTP DTO. DB giữ transaction cùng connection, gồm chuyển reservation; bootstrap inject adapter, không tạo vòng phụ thuộc workspace.
- Service chỉ bind loopback. Giữ dữ liệu ứng dụng, file và Git index hiện có; test dùng PostgreSQL schema/storage prefix riêng có UUID, chỉ dọn tài nguyên của chính test. Không xóa volume hay dừng process không liên quan.
- Đồng bộ thiết kế EN/VI và diagram chung nếu hành vi đổi. Không dùng tên issue/milestone/model trong code/docs lâu dài. Plan tạm không mặc nhiên là mục tiêu commit.

## Trọng tâm review

1. Complete lặp/đồng thời và mất HTTP response: một intent/job, cùng session, không tăng số reservation (Completion).
2. PUT/URL cũ còn chạy, part thiếu hoặc đổi: xác minh cuối từ storage dưới ownership; upload chưa đủ không được QUEUED (Completion).
3. Storage đã complete nhưng mất response hoặc DB finalize lỗi: đối soát source key xác định, size và digest; không complete mù hoặc tin HEAD 200 bất kỳ (Completion; chứng minh restart ở Recovery).
4. Mất ownership khi stream/finalize: owner cũ không được commit, xóa state hoặc giải phóng reservation của owner mới (cả hai phần).
5. Race hết hạn, API chết, worker restart: không hồi sinh phiên, mất reservation hay xóa source của completed/job; phục hồi không cần tab/API (Recovery).

## File và hợp đồng

Đây là các chỉnh sửa dự kiến; đọc export hiện tại trước khi mở rộng. Tái sử dụng adapter đang chạy, không dựng lại upload ban đầu.

| Đường dẫn | Trách nhiệm |
|---|---|
| `packages/core/src/uploads/contracts.ts`, `errors.ts`, `packages/core/src/index.ts` | Port completion/recovery nhỏ, state/result có kiểu đóng, domain error và export |
| `packages/core/src/uploads/completion.ts` (mới) | Sở hữu một operation completion, kiểm tra part và stream identity, đối soát kết quả storage chưa rõ |
| `packages/db/src/upload-completion.ts` (mới), `upload-repository.ts`, `index.ts` | Claim/renew, rollback/failure có guard, finalize session/video/job/reservation atomic |
| `packages/storage/src/multipart.ts` | Dùng completeMultipart/headSource/readSource/abortMultipart hiện có; chỉ mở rộng khi thiếu capability thực tế |
| `apps/api/src/routes/uploads.ts`, `middleware/problems.ts`, `app.ts`, `apps/api/openapi.yaml` | Complete/status HTTP, trình bày response, ánh xạ domain error |
| `apps/web/src/upload/api.ts`, `contracts.ts`, `controller.ts`, `useUpload.ts`, `apps/web/src/App.tsx` | Validate complete request/result, polling hữu hạn, cancellation và trạng thái đã lưu |
| `packages/core/src/uploads/recovery.ts` (mới), `packages/db/src/upload-recovery.ts` (mới) | Batch hữu hạn, đối soát và hết hạn có ownership |
| `apps/worker/src/main.ts`, `upload-recovery.ts` (mới), manifest/TS config | Bootstrap worker, loop tuần tự, shutdown và reference không vòng |
| `apps/api/test/upload-completion.test.ts`, `upload-recovery.test.ts` (mới), `packages/db/test/upload-completion.test.ts` (mới) | HTTP/fault test PostgreSQL/storage thật; harness API có thể import adapter cụ thể, core vẫn độc lập |
| `apps/web/test/api.test.ts`, `upload-controller.test.ts`, `tests/e2e/upload-completion.test.ts` (mới) | Validate response runtime, polling/cancel và Chrome completion thật |

Entrypoint dự kiến trong core:

- `requestUploadCompletion(dependencies: CompletionDependencies, sessionId: string): Promise<UploadSessionDetails>`: lưu/dùng lại intent, trả state có kiểu sau commit. Chỉ API chọn 202 đang chờ hay 200 hoàn tất và tạo link.
- `reconcileUploadCompletion(dependencies: CompletionDependencies, sessionId: string, signal: AbortSignal): Promise<void>`: claim/renew, đối soát/xác minh source rồi gọi finalize atomic. Harness integration có thể gọi trực tiếp trước khi nối worker.
- `reconcileUploads(dependencies: RecoveryDependencies, options: { signal: AbortSignal; batchSize: number }): Promise<void>`: một batch hữu hạn, không giấu loop vô hạn. RecoveryDependencies bao gồm capability completion cần để tái sử dụng.

Mở rộng repository hiện có bằng thao tác claim/renew/finalize atomic theo nghiệp vụ, claim/source record có kiểu rõ ràng. Finalize nhận session ID, operation token hiện tại và bằng chứng source đã xác minh; DB adapter tự mở transaction. Không truyền Knex transaction vào core. Dùng lại `UploadSessionDetails` và adapter hiện có; kiểu capability thuộc core, không đặt ở HTTP route.

## Completion: triển khai tiếp theo, sau đó dừng review

- [ ] **Viết behavioral check thất bại trước.** Với PostgreSQL/SeaweedFS thật và tài nguyên test cô lập, kiểm tra: complete lặp/đồng thời chỉ có một job; session hết hạn không bắt đầu complete; thiếu/sai size part không QUEUED; digest mismatch là terminal; finalize lỗi để lại COMPLETING phục hồi được; stale token finalize không đổi dữ liệu. Chạy `npm run test --workspace apps/api` và `npm run test --workspace packages/db` trước; ghi assertion thất bại thật, không chỉ lỗi hạ tầng/import.
- [ ] **Định nghĩa HTTP trước route.** Hoàn chỉnh OpenAPI và contract EN/VI cho complete và đọc video-status tối thiểu phục vụ UI. Chỉ trả 202 sau lưu intent, 200 khi hoàn tất; ánh xạ domain error ở API. Không trả operation token/credential. Chưa làm danh sách video đầy đủ.
- [ ] **Implement ownership trong persistence.** Atomic UPLOADING còn hạn sang COMPLETING trước ListParts cuối; gọi lặp thấy intent hiện có. Renew và guard mọi transition theo state/token/lease DB time. Finalize session COMPLETED + video QUEUED + unique job `(video_id, processing_version)` + chuyển reservation session sang job trong một transaction; sai invariant phải rollback toàn bộ.
- [ ] **Implement orchestration dùng chung.** Xác minh actual parts/geometry, complete ngoài SQL transaction, HEAD và stream/hash source xác định trước finalize. Chỉ về UPLOADING khi xác minh chưa complete và multipart còn dùng được; giữ expiry gốc. Khi mất storage response hoặc NoSuchUpload, kiểm tra source và identity session đã lưu trước quyết định; source-key association, size và digest phải khớp. Không giả định metadata tồn tại nếu initialization chưa ghi. Lỗi transport chưa rõ kết quả giữ trạng thái phục hồi được, không tự kết luận terminal.
- [ ] **Thử lỗi storage/ownership.** Inject storage complete thành công nhưng mất response, DB lỗi sau ghép, mất lease khi stream, signed part PUT cũ tranh với complete. Gọi lại shared reconciler từ harness để chứng minh một job, reservation đã chuyển, slot rảnh, không attempt. Size/digest mismatch không được queue; giữ failure/cleanup evidence, không xóa artifact chưa rõ quyền hoặc giải phóng reservation sớm.
- [ ] **Nối browser complete và polling.** Chỉ cho complete sau khi mọi part được confirmed. Giữ identity/session; gọi lại/reload quan sát cùng intent. Validate từ unknown, hiển thị COMPLETING/QUEUED/terminal error; polling với backoff hữu hạn, abort khi pause/unmount và settle việc đang chạy trước restart. Giữ hashing, giới hạn hai PUT và regression mất response. Nếu worker chưa nối, hiển thị/ghi trạng thái pending rõ ràng, không báo tự phục hồi đã chạy.
- [ ] **Kiểm chứng và ghi cổng này.** Chạy toàn bộ lệnh bên dưới, Chrome thật upload ít nhất ba part qua đường complete thực tế của app. API có thể khởi chạy shared reconciliation hữu hạn sau intent commit; intent còn khi process mất, nhưng tự phục hồi restart thuộc Recovery. So SHA-256 source/object; đúng một job/reservation owner và không attempt. Ghi kết quả thật tại `experiments/upload-completion.md`, cập nhật progress/runbook và thiết kế EN/VI/diagram liên quan. **DỪNG review.** Process death và automatic takeover chưa được nghiệm thu ở cổng này.

## Recovery: chỉ sau review completion

- [ ] **Viết recovery check thất bại trước.** PostgreSQL/SeaweedFS thật: restart sau intent commit; restart sau storage complete trước finalize; stale owner sau takeover; complete-vs-expire; initialization hết hạn; expiration bị gián đoạn; heartbeat trễ. Ghi điểm inject tái lập và lỗi thật bằng `npm run test --workspace apps/api`, `npm run test --workspace packages/db` trước khi implement recovery.
- [ ] **Implement một batch hữu hạn.** Đọc CREATING/COMPLETING và UPLOADING đến hạn/EXPIRING bằng DB time, truy vấn có index và giới hạn. Claim có điều kiện, bỏ qua owner còn quyền. Tái sử dụng initialization/completion đã nghiệm thu. Giữ renew ownership trước từng abort orphan trong initialization. Không tạo session/job mới để phục hồi intent cũ.
- [ ] **Implement expiration an toàn.** Atomic UPLOADING sang EXPIRING cạnh tranh với complete/heartbeat; không expire COMPLETING chỉ vì inactivity. Đối soát signed/in-flight request và artifact, lưu tiến độ cleanup, chỉ kết thúc EXPIRED + release reservation sau xác minh thu hồi xong. URL còn hạn có thể tạo lại artifact sau abort: phải chờ/đối soát qua thời gian quyền còn lại trước release capacity. Không xóa source completed/job. Cleanup chưa rõ kết quả giữ khả năng phục hồi và token; retention source terminal/cleanup thủ công tổng thể vẫn để sau.
- [ ] **Nối worker hiện có.** Bootstrap tạo DB/storage adapter; gọi batch tuần tự khoảng 5 giây với error backoff hữu hạn. Honor cancellation, timeout storage/body stream; SIGTERM/SIGINT hủy và chờ việc đang chạy trước đóng client. Không tick chồng, queue chỉ trong RAM, claim transcoding hoặc process.exit bỏ cleanup.
- [ ] **Chứng minh restart.** Đóng tab, dừng API, restart worker tại điểm inject đã ghi, chỉ tác động process/tài nguyên do test sở hữu. Phục hồi phải hoàn tất không nhờ API/browser. Kiểm tra một video/job, reservation đúng owner, slot rảnh và không attempt; owner cũ không được finalize/release/abort công việc owner mới. Kiểm tra riêng complete/expire chỉ có một bên thắng và cleanup giữ source completed. Không thay bằng gọi helper khi cần bằng chứng restart; nếu thiếu quyền điều khiển process phải ghi lỗi thật.
- [ ] **Kiểm chứng và đóng cổng upload.** Chạy toàn bộ lệnh bên dưới, Chrome completion/reload và worker restart thật. Ghi `experiments/upload-recovery.md`, gồm check còn lỗi/bị chặn/chưa chạy và giải thích ngắn tiếng Việt. Cập nhật progress/runbook và thiết kế EN/VI/diagram; chỉ thêm ADR khi có quyết định mới/đổi. **DỪNG review trước job runner/media.** Chỉ retire note tạm sau khi chuyển nội dung hữu ích và sửa incoming link.

## Lệnh kiểm chứng và bằng chứng nghiệm thu

Chạy từ repository root, PostgreSQL/SeaweedFS local và application schema đã migrate theo runbook. Integration test phải dùng schema riêng, không migrate/rollback application DB làm lối tắt.

```powershell
npm run test --workspace packages/db
npm run test --workspace packages/storage
npm run test --workspace packages/core
npm run test --workspace apps/api
npm run test --workspace apps/web
npm run test:upload-browser
npm run lint
npm run typecheck
npm run build
```

Đưa file test mới vào script/config liệt kê test tường minh để các lệnh thực sự chạy/typecheck chúng. Chỉ thêm worker test script nếu cần check lifecycle riêng, rồi chạy ở cổng Recovery. Điều kiện đạt: assertion hành vi pass, static command exit 0 và bằng chứng Chrome/storage/restart đáp ứng cổng; không hứa số test cố định. Ghi cách tạo fixture, phiên bản thật, output, failure inject, SHA-256, quan sát tài nguyên và phạm vi cleanup. Không ghi signed URL/credential hoặc media lớn. Lỗi setup, mock và check chưa chạy không phải bằng chứng pass.

## Tự kiểm tra kế hoạch

Completion bao phủ byte identity, intent bền vững, queue admission atomic và lặp an toàn; Recovery bao phủ restart ownership và upload expiration. Cả hai giữ behavior admission/resume/cancellation và ranh giới layer hiện có. Media validity, attempt execution, READY/publication, ABR và cleanup tổng thể thuộc phần sau. Đây là check dự kiến, không phải kết quả triển khai hay test mới đã chạy.
