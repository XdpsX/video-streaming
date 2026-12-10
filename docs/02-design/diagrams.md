# System diagrams / Sơ đồ hệ thống

**Status / Trạng thái:** PostgreSQL claim/migration-rollback corrections and the initial upload/resume slices passed their recorded local checks and review gates. Completion code persists ownership, verifies the assembled source and atomically queues one job. The worker now has bounded `CREATING`/`COMPLETING` recovery code with passing unit tests, but PostgreSQL/SeaweedFS and process-restart acceptance are pending. Expiration is withheld until storage revocation is proven. Job processing and playback remain later work. See [database correction evidence](../05-implementation/experiments/database-admission-corrections.md), [recovery evidence](../05-implementation/experiments/upload-recovery.md), [storage evidence](../05-implementation/experiments/local-runtime-and-storage.md), [initial upload evidence](../05-implementation/experiments/upload-initial-upload.md), [resume evidence](../05-implementation/experiments/upload-resume.md) and [completion evidence](../05-implementation/experiments/upload-completion.md). One shared Mermaid source for EN/VI docs. Use a Markdown viewer with Mermaid support. Labels use English to keep diagrams compact; explanations below are Vietnamese with English terms.

[Design](system-design.md) · [Thiết kế](system-design.vi.md) · [Data/state model](data-and-states.md) · [API](api-contract.md) · [Current implementation handoff](../05-implementation/implementation-handoff.md).

## 1. Local architecture and runtime boundaries

Đọc từ browser: metadata qua API; byte upload đi thẳng storage; playback đi qua đường đọc kiểm tra publication. Bốn service runtime; FFmpeg là process con của worker, không phải service thứ năm. Các cổng công bố ra host chỉ bind loopback.

```mermaid
flowchart LR
    browser["Browser: upload, status, hls.js"]
    subgraph compose["Local Docker Compose"]
        api["API: Node.js, TypeScript, Express"]
        worker["Worker: Node.js and TypeScript"]
        db[("PostgreSQL: metadata and jobs")]
        storage[("Private SeaweedFS: source and output")]
        encoder["FFmpeg and ffprobe child processes"]
        dbVolume["Database volume"]
        mediaVolume["Media volume"]
        scratch["Attempt scratch space"]
        api -->|"Transactions and status"| db
        api -->|"Multipart control and published-media reads"| storage
        worker -->|"Scan and claim upload recovery"| db
        worker -->|"Reconcile multipart and source"| storage
        worker -.->|"Future media execution"| encoder
        encoder --> scratch
        db --- dbVolume
        storage --- mediaVolume
    end
    browser -->|"HTTP JSON and static UI"| api
    browser -->|"Signed part PUT only"| storage
    browser -->|"HLS via publication-checked media route"| api
```

## 2. Upload, resume and cross-system completion

Request key giúp tìm lại cùng phiên khi mất phản hồi. Resume đối chiếu storage thay vì tin bộ nhớ browser. API/coordination task là vai trò logic; công việc complete có thể tiếp tục sau khi tab đóng. Database commit và storage complete không phải cùng transaction.

```mermaid
sequenceDiagram
    actor user as User
    participant browser as Browser
    participant api as API and coordinator
    participant db as PostgreSQL
    participant storage as S3-compatible storage
    user->>browser: Select file
    browser->>browser: Incremental digest and durable local request key
    browser->>api: POST upload-sessions with idempotency key
    api->>db: Atomic reservation, video and CREATING session
    api-->>browser: 201 session ID and status link
    api->>storage: Initiate multipart for unique source key
    storage-->>api: Storage upload ID
    api->>db: Session UPLOADING and upload ID
    browser->>api: Poll session and request part URLs
    api-->>browser: Signed URLs and required headers
    loop Each missing part, bounded concurrency
        browser->>storage: Signed PUT part bytes
        storage-->>browser: ETag
        browser->>api: PUT part receipt
        api->>storage: Verify part receipt and size
        api->>db: Confirm receipt while session is valid
    end
    opt Ambiguous PUT response
        browser->>browser: Settle or cancel sibling PUTs
        browser->>api: GET session parts before retransmitting
        api->>storage: List actual uploaded parts
        api->>db: Reconcile valid receipt
        api-->>browser: Confirm stored part or return it as missing
        browser->>storage: Retry only absent or invalid part, within attempt bound
    end
    opt Network interruption or page reload
        user->>browser: Reselect file if needed
        browser->>browser: Verify file digest
        browser->>api: GET session and parts
        api->>storage: List actual uploaded parts
        api->>db: Reconcile current valid receipts under live session lock
        api-->>browser: Confirmed parts and current state
        browser->>storage: Upload missing parts only
    end
    browser->>api: POST complete
    api->>db: Conditional COMPLETING intent and owner
    api->>storage: Verify part set under current completion ownership
    api-->>browser: 202 accepted, poll status
    api->>storage: Complete multipart
    alt Complete response received
        storage-->>api: Completed object
    else Response lost or coordinator restarted
        api->>db: Recover persisted COMPLETING intent
        api->>storage: Inspect object and remaining upload state
        storage-->>api: Actual completion evidence
    end
    api->>storage: Verify complete source size and identity metadata
    api->>db: Atomic COMPLETED, QUEUED video, unique job, token transfer
    browser->>api: GET video status
    api-->>browser: QUEUED or later state
```

## 3. Worker ownership, retry and publication

Một job có thể chạy nhiều lần nhưng chỉ một bộ output được công bố. Heartbeat chạy song song với process media, không đợi FFmpeg kết thúc mới gia hạn. Lease hết hạn không chứng minh process cũ đã chết; dừng/reap là điều kiện trước khi thử lại.

```mermaid
sequenceDiagram
    participant worker as Single worker runner
    participant db as PostgreSQL
    participant storage as Private storage
    participant media as FFmpeg and ffprobe
    participant lifecycle as Process supervision and recovery
    worker->>db: Atomically claim job, slot, attempt and owner token
    db-->>worker: Current ownership and lease
    worker->>storage: Stream source into attempt scratch
    worker->>media: Probe, validate and encode
    par Ownership maintenance
        loop While attempt is active
            worker->>db: Conditional heartbeat using owner token
            db-->>worker: Renewed or ownership lost
        end
    and Media execution
        media-->>worker: Progress, exit or interruption
    end
    alt Success and ownership still valid
        worker->>storage: Write attempt-specific playlists and segments
        worker->>storage: Verify every permitted media resource
        worker->>db: Atomic READY, published attempt, SUCCEEDED, release slot
    else Retryable failure or recovered interrupted attempt
        worker->>lifecycle: Verify old container and process-group termination
        lifecycle->>media: Stop and reap old process group if needed
        media-->>lifecycle: Termination evidence
        lifecycle-->>worker: Replacement safe, otherwise remain blocked
        worker->>db: Invalidate old attempt and persist retry time, retain slot
        worker->>db: When due, new attempt and token if below 3 attempts
    else Invalid input or exhausted attempts
        worker->>db: Atomic FAILED state and release slot
    end
```

Nếu worker bị SIGKILL và không thể gửi lệnh dừng, init/container lifecycle phải thu hồi process con; recovery phải xác minh trước khi chạy tiếp. Worker cũ không còn owner token hợp lệ không được publish. Job điều phối thất bại do database outage phải fail closed, không đoán đã ghi thành công.

## 4. Video state seen by the user

Video là trạng thái tổng hợp. PROCESSING bao gồm kiểm tra nội dung, chuyển mã, chuyển output và chờ retry; `stage` giải thích chi tiết. QUEUED chưa bảo đảm nội dung hợp lệ.

```mermaid
stateDiagram-v2
    [*] --> UPLOADING
    UPLOADING --> QUEUED: Source verified and unique job committed
    UPLOADING --> EXPIRED: Expiration and revocation complete
    UPLOADING --> FAILED: Terminal intake error
    QUEUED --> PROCESSING: Claim execution slot
    PROCESSING --> READY: Valid output and atomic publication
    PROCESSING --> FAILED: Invalid input or attempt limit
    READY --> [*]
    FAILED --> [*]
    EXPIRED --> [*]
```

## 5. Upload completion versus expiration

Hai bên phải tranh quyền bằng cập nhật có điều kiện. Phiên COMPLETING không bị cleanup abort chỉ vì hoạt động upload cuối đã cũ. Recovery giữ bằng chứng rồi đối chiếu storage khi kết quả của thao tác trước chưa rõ.

```mermaid
stateDiagram-v2
    [*] --> CREATING
    CREATING --> UPLOADING: Storage upload ID persisted
    CREATING --> FAILED: Initialization cannot recover
    UPLOADING --> UPLOADING: Valid heartbeat or verified receipt
    UPLOADING --> COMPLETING: Parts verified and completion owner acquired
    UPLOADING --> EXPIRING: Expired and cleanup owner acquired
    COMPLETING --> COMPLETED: Source verified and job committed
    COMPLETING --> UPLOADING: Proven incomplete and safe to resume
    COMPLETING --> FAILED: Confirmed terminal failure
    EXPIRING --> EXPIRED: Storage revocation complete and reservation released
    COMPLETED --> [*]
    EXPIRED --> [*]
    FAILED --> [*]
```

Owner tokens/leases cho thao tác hoàn tất và thu hồi được ghi bền vững, kể cả khi bên xử lý bị tắt. Loop UPLOADING chỉ hợp lệ khi phiên chưa hết hạn; heartbeat muộn không hồi sinh phiên.

## 6. Durable job state and the execution slot

RETRY_WAIT giữ slot để không đẩy retry trở lại 5 chỗ chờ đã đầy. Attempt mới tăng bộ đếm; tối đa 3 lần tổng cộng. Token cũ không được thay đổi job/publication.

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> RUNNING: Claim single slot and create attempt
    RUNNING --> SUCCEEDED: Publish validated output with current owner
    RUNNING --> RETRY_WAIT: Retryable failure and attempts remain
    RETRY_WAIT --> RUNNING: Due and old process stopped, new attempt
    RUNNING --> FAILED: Nonretryable error or 3 attempts consumed
    RETRY_WAIT --> FAILED: Recovery cannot continue
    SUCCEEDED --> [*]
    FAILED --> [*]
```

## 7. PostgreSQL physical schema

ERD dưới đây mô tả migration PostgreSQL hiện có. Một video có một upload session; một job cho mỗi video/processing version; nhiều attempt nhưng tối đa một attempt được video tham chiếu làm output công bố. Năm capacity token là các hàng reservation bền vững; holder session/job được điều phối trong transaction. Một execution slot riêng dành cho job đang chạy. `IDEMPOTENCY_RECORD` giữ fingerprint và ánh xạ request key sang video/session. Claim và rollback migration đã có test hồi quy đạt trên PostgreSQL cô lập và đã qua review độc lập theo [bằng chứng](../05-implementation/experiments/database-admission-corrections.md).

```mermaid
erDiagram
    videos ||--|| upload_sessions : has
    upload_sessions ||--o{ upload_parts : confirms
    videos ||--o{ jobs : processes_by_version
    jobs ||--o{ processing_attempts : records
    videos o|--o| processing_attempts : publishes
    upload_sessions o|--o| capacity_tokens : reserves
    jobs o|--o| capacity_tokens : waits_with
    jobs o|--o| execution_slots : holds
    upload_sessions ||--|| idempotency_records : created_by
    videos {
        uuid id PK
        string state
        string source_key
        string processing_version
        string published_attempt_id FK
        string published_manifest_key
    }
    upload_sessions {
        uuid id PK
        uuid video_id FK
        string state
        string storage_upload_id
        string file_digest
        datetime expires_at
        string operation_token
    }
    upload_parts {
        uuid session_id PK, FK
        int part_number PK
        string etag
        int size_bytes
    }
    jobs {
        uuid id PK
        uuid video_id FK
        string processing_version
        string state
        int attempt_count
        string owner_token
        datetime lease_until
        datetime next_attempt_at
    }
    processing_attempts {
        uuid id PK
        uuid job_id FK
        int attempt_number
        string state
        string output_prefix
    }
    capacity_tokens {
        int token_number PK
        string holder_type
        string holder_id
    }
    execution_slots {
        int slot_number PK
        string job_id FK
    }
    idempotency_records {
        string request_key PK
        string request_fingerprint
        uuid video_id FK
        uuid session_id FK
    }
```

## 8. Code responsibilities and dependency direction

**Implemented upload boundary / Ranh giới upload đã triển khai:** core owns upload contracts and admission/replay/headroom policy; API bootstrap calls `createUploadService` once with repository, storage and capacity adapters, and routes call named service operations. Completion is composed inside that feature service. The DB adapter implements atomic persistence operations. The API maps domain errors to HTTP, and readiness remains a direct infrastructure probe. Worker recovery reuses the same initialization/completion operations; real-service and process-restart acceptance is pending. Expiration and media jobs are not implemented. Dotted arrows show contract conformance, not callbacks or new network hops. See [recovery evidence](../05-implementation/experiments/upload-recovery.md), [conventions EN](code-organization.md), [VI](code-organization.vi.md).

```mermaid
flowchart TD
    bootstrap["API and worker bootstrap"] --> dbAdapter["DB adapter: atomic SQL and ownership"]
    bootstrap --> storageAdapter["Storage and capacity adapters"]
    bootstrap --> apiRoutes["API routes: HTTP mapping"]
    bootstrap --> workerEntry["Worker: schedule and cancel"]
    bootstrap --> application["Core upload service: adapters composed once"]
    apiRoutes --> application
    application --> ports["Core-owned typed ports"]
    dbAdapter -.->|"implements"| ports
    storageAdapter -.->|"implements"| ports
    component["React component: render"] --> hook["Feature hook: UI operation lifetime"]
    hook --> controller["Upload controller: browser orchestration"]
    controller --> transfer["Part transfer: reconcile, batch, retry and heartbeat"]
    transfer --> browserAdapters
    controller --> browserAdapters["Validated HTTP, hash and draft adapters"]
```

The browser component/hook/operation/transfer split and upload application/adapter boundary are implemented. Adapters supplied to `createUploadService` execute database/storage operations through their ports. Recovery unit tests pass; PostgreSQL candidate/ownership behavior, SeaweedFS reconciliation and process restart remain unverified because the local services are unavailable. Expiration and worker media jobs remain outside the implemented scope. Browser hashing remains a Web Worker, distinct from the backend worker process.

## Maintenance / Cập nhật

Update sequence arrows when API/storage ownership changes; update state diagrams with transition guards/tests; update ERD with real migrations and constraint notes. Diagram rendering/syntax checks are distinct from runtime behavior checks. No diagram proves storage, transaction or recovery correctness on its own.
