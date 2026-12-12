# System diagrams / SÃ†Â¡ Ã„â€˜Ã¡Â»â€œ hÃ¡Â»â€¡ thÃ¡Â»â€˜ng

**Status / TrÃ¡ÂºÂ¡ng thÃƒÂ¡i:** PostgreSQL claim/migration-rollback corrections and the initial upload/resume slices passed their recorded local checks and review gates. Completion persists ownership, verifies the assembled source and atomically queues one job. The worker recovers `CREATING`/`COMPLETING`, expires abandoned uploads through persisted revocation phases, and sweeps all `EXPIRED` sessions for late multipart artifacts. Earlier PostgreSQL race, SeaweedFS in-flight PUT/abort and child-process restart checks passed; current recovery corrections pass core/worker 25/25, typecheck and lint, while database and storage reruns await configured local services. The deferred browser acceptance remains pending. Job processing and playback remain later work. See [database correction evidence](../05-implementation/experiments/database-admission-corrections.md), [recovery evidence](../05-implementation/experiments/upload-recovery.md), [storage evidence](../05-implementation/experiments/local-runtime-and-storage.md), [initial upload evidence](../05-implementation/experiments/upload-initial-upload.md), [resume evidence](../05-implementation/experiments/upload-resume.md) and [completion evidence](../05-implementation/experiments/upload-completion.md). One shared Mermaid source for EN/VI docs. Use a Markdown viewer with Mermaid support. Labels use English to keep diagrams compact; explanations below are Vietnamese with English terms.

[Design](system-design.md) Ã‚Â· [ThiÃ¡ÂºÂ¿t kÃ¡ÂºÂ¿](system-design.vi.md) Ã‚Â· [Data/state model](data-and-states.md) Ã‚Â· [API](api-contract.md) Ã‚Â· [Current implementation handoff](../05-implementation/implementation-handoff.md).

## 1. Local architecture and runtime boundaries

Ã„ÂÃ¡Â»Âc tÃ¡Â»Â« browser: metadata qua API; byte upload Ã„â€˜i thÃ¡ÂºÂ³ng storage; playback Ã„â€˜i qua Ã„â€˜Ã†Â°Ã¡Â»Âng Ã„â€˜Ã¡Â»Âc kiÃ¡Â»Æ’m tra publication. BÃ¡Â»â€˜n service runtime; FFmpeg lÃƒÂ  process con cÃ¡Â»Â§a worker, khÃƒÂ´ng phÃ¡ÂºÂ£i service thÃ¡Â»Â© nÃ„Æ’m. CÃƒÂ¡c cÃ¡Â»â€¢ng cÃƒÂ´ng bÃ¡Â»â€˜ ra host chÃ¡Â»â€° bind loopback.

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
        worker -->|"Scan and claim upload recovery and expiration"| db
        worker -->|"Reconcile multipart, source and revocation"| storage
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

Request key giÃƒÂºp tÃƒÂ¬m lÃ¡ÂºÂ¡i cÃƒÂ¹ng phiÃƒÂªn khi mÃ¡ÂºÂ¥t phÃ¡ÂºÂ£n hÃ¡Â»â€œi. Resume Ã„â€˜Ã¡Â»â€˜i chiÃ¡ÂºÂ¿u storage thay vÃƒÂ¬ tin bÃ¡Â»â„¢ nhÃ¡Â»â€º browser. API/coordination task lÃƒÂ  vai trÃƒÂ² logic; cÃƒÂ´ng viÃ¡Â»â€¡c complete cÃƒÂ³ thÃ¡Â»Æ’ tiÃ¡ÂºÂ¿p tÃ¡Â»Â¥c sau khi tab Ã„â€˜ÃƒÂ³ng. Database commit vÃƒÂ  storage complete khÃƒÂ´ng phÃ¡ÂºÂ£i cÃƒÂ¹ng transaction.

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

MÃ¡Â»â„¢t job cÃƒÂ³ thÃ¡Â»Æ’ chÃ¡ÂºÂ¡y nhiÃ¡Â»Âu lÃ¡ÂºÂ§n nhÃ†Â°ng chÃ¡Â»â€° mÃ¡Â»â„¢t bÃ¡Â»â„¢ output Ã„â€˜Ã†Â°Ã¡Â»Â£c cÃƒÂ´ng bÃ¡Â»â€˜. Heartbeat chÃ¡ÂºÂ¡y song song vÃ¡Â»â€ºi process media, khÃƒÂ´ng Ã„â€˜Ã¡Â»Â£i FFmpeg kÃ¡ÂºÂ¿t thÃƒÂºc mÃ¡Â»â€ºi gia hÃ¡ÂºÂ¡n. Lease hÃ¡ÂºÂ¿t hÃ¡ÂºÂ¡n khÃƒÂ´ng chÃ¡Â»Â©ng minh process cÃ…Â© Ã„â€˜ÃƒÂ£ chÃ¡ÂºÂ¿t; dÃ¡Â»Â«ng/reap lÃƒÂ  Ã„â€˜iÃ¡Â»Âu kiÃ¡Â»â€¡n trÃ†Â°Ã¡Â»â€ºc khi thÃ¡Â»Â­ lÃ¡ÂºÂ¡i.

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

NÃ¡ÂºÂ¿u worker bÃ¡Â»â€¹ SIGKILL vÃƒÂ  khÃƒÂ´ng thÃ¡Â»Æ’ gÃ¡Â»Â­i lÃ¡Â»â€¡nh dÃ¡Â»Â«ng, init/container lifecycle phÃ¡ÂºÂ£i thu hÃ¡Â»â€œi process con; recovery phÃ¡ÂºÂ£i xÃƒÂ¡c minh trÃ†Â°Ã¡Â»â€ºc khi chÃ¡ÂºÂ¡y tiÃ¡ÂºÂ¿p. Worker cÃ…Â© khÃƒÂ´ng cÃƒÂ²n owner token hÃ¡Â»Â£p lÃ¡Â»â€¡ khÃƒÂ´ng Ã„â€˜Ã†Â°Ã¡Â»Â£c publish. Job Ã„â€˜iÃ¡Â»Âu phÃ¡Â»â€˜i thÃ¡ÂºÂ¥t bÃ¡ÂºÂ¡i do database outage phÃ¡ÂºÂ£i fail closed, khÃƒÂ´ng Ã„â€˜oÃƒÂ¡n Ã„â€˜ÃƒÂ£ ghi thÃƒÂ nh cÃƒÂ´ng.

## 4. Video state seen by the user

Video lÃƒÂ  trÃ¡ÂºÂ¡ng thÃƒÂ¡i tÃ¡Â»â€¢ng hÃ¡Â»Â£p. PROCESSING bao gÃ¡Â»â€œm kiÃ¡Â»Æ’m tra nÃ¡Â»â„¢i dung, chuyÃ¡Â»Æ’n mÃƒÂ£, chuyÃ¡Â»Æ’n output vÃƒÂ  chÃ¡Â»Â retry; `stage` giÃ¡ÂºÂ£i thÃƒÂ­ch chi tiÃ¡ÂºÂ¿t. QUEUED chÃ†Â°a bÃ¡ÂºÂ£o Ã„â€˜Ã¡ÂºÂ£m nÃ¡Â»â„¢i dung hÃ¡Â»Â£p lÃ¡Â»â€¡.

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

Hai bÃƒÂªn phÃ¡ÂºÂ£i tranh quyÃ¡Â»Ân bÃ¡ÂºÂ±ng cÃ¡ÂºÂ­p nhÃ¡ÂºÂ­t cÃƒÂ³ Ã„â€˜iÃ¡Â»Âu kiÃ¡Â»â€¡n. PhiÃƒÂªn COMPLETING khÃƒÂ´ng bÃ¡Â»â€¹ cleanup abort chÃ¡Â»â€° vÃƒÂ¬ hoÃ¡ÂºÂ¡t Ã„â€˜Ã¡Â»â„¢ng upload cuÃ¡Â»â€˜i Ã„â€˜ÃƒÂ£ cÃ…Â©. Recovery giÃ¡Â»Â¯ bÃ¡ÂºÂ±ng chÃ¡Â»Â©ng rÃ¡Â»â€œi Ã„â€˜Ã¡Â»â€˜i chiÃ¡ÂºÂ¿u storage khi kÃ¡ÂºÂ¿t quÃ¡ÂºÂ£ cÃ¡Â»Â§a thao tÃƒÂ¡c trÃ†Â°Ã¡Â»â€ºc chÃ†Â°a rÃƒÂµ.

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

Owner tokens/leases cho thao tÃƒÂ¡c hoÃƒÂ n tÃ¡ÂºÂ¥t vÃƒÂ  thu hÃ¡Â»â€œi Ã„â€˜Ã†Â°Ã¡Â»Â£c ghi bÃ¡Â»Ân vÃ¡Â»Â¯ng, kÃ¡Â»Æ’ cÃ¡ÂºÂ£ khi bÃƒÂªn xÃ¡Â»Â­ lÃƒÂ½ bÃ¡Â»â€¹ tÃ¡ÂºÂ¯t. Initializer gia hÃ¡ÂºÂ¡n quyÃ¡Â»Ân ngay trÃ†Â°Ã¡Â»â€ºc multipart create; session EXPIRED chÃ†Â°a attach upload ID vÃ¡ÂºÂ«n Ã„â€˜Ã†Â°Ã¡Â»Â£c worker quÃƒÂ©t Ã„â€˜Ã¡Â»Æ’ thu hÃ¡Â»â€œi artifact multipart Ã„â€˜Ã¡ÂºÂ¿n muÃ¡Â»â„¢n mÃƒÂ  khÃƒÂ´ng Ã„â€˜Ã¡Â»Â¥ng reservation Ã„â€˜ÃƒÂ£ trÃ¡ÂºÂ£. Loop UPLOADING chÃ¡Â»â€° hÃ¡Â»Â£p lÃ¡Â»â€¡ khi phiÃƒÂªn chÃ†Â°a hÃ¡ÂºÂ¿t hÃ¡ÂºÂ¡n; heartbeat muÃ¡Â»â„¢n khÃƒÂ´ng hÃ¡Â»â€œi sinh phiÃƒÂªn.

## 6. Durable job state and the execution slot

RETRY_WAIT giÃ¡Â»Â¯ slot Ã„â€˜Ã¡Â»Æ’ khÃƒÂ´ng Ã„â€˜Ã¡ÂºÂ©y retry trÃ¡Â»Å¸ lÃ¡ÂºÂ¡i 5 chÃ¡Â»â€” chÃ¡Â»Â Ã„â€˜ÃƒÂ£ Ã„â€˜Ã¡ÂºÂ§y. Attempt mÃ¡Â»â€ºi tÃ„Æ’ng bÃ¡Â»â„¢ Ã„â€˜Ã¡ÂºÂ¿m; tÃ¡Â»â€˜i Ã„â€˜a 3 lÃ¡ÂºÂ§n tÃ¡Â»â€¢ng cÃ¡Â»â„¢ng. Token cÃ…Â© khÃƒÂ´ng Ã„â€˜Ã†Â°Ã¡Â»Â£c thay Ã„â€˜Ã¡Â»â€¢i job/publication.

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

ERD dÃ†Â°Ã¡Â»â€ºi Ã„â€˜ÃƒÂ¢y mÃƒÂ´ tÃ¡ÂºÂ£ migration PostgreSQL hiÃ¡Â»â€¡n cÃƒÂ³. MÃ¡Â»â„¢t video cÃƒÂ³ mÃ¡Â»â„¢t upload session; mÃ¡Â»â„¢t job cho mÃ¡Â»â€”i video/processing version; nhiÃ¡Â»Âu attempt nhÃ†Â°ng tÃ¡Â»â€˜i Ã„â€˜a mÃ¡Â»â„¢t attempt Ã„â€˜Ã†Â°Ã¡Â»Â£c video tham chiÃ¡ÂºÂ¿u lÃƒÂ m output cÃƒÂ´ng bÃ¡Â»â€˜. NÃ„Æ’m capacity token lÃƒÂ  cÃƒÂ¡c hÃƒÂ ng reservation bÃ¡Â»Ân vÃ¡Â»Â¯ng; holder session/job Ã„â€˜Ã†Â°Ã¡Â»Â£c Ã„â€˜iÃ¡Â»Âu phÃ¡Â»â€˜i trong transaction. MÃ¡Â»â„¢t execution slot riÃƒÂªng dÃƒÂ nh cho job Ã„â€˜ang chÃ¡ÂºÂ¡y. `IDEMPOTENCY_RECORD` giÃ¡Â»Â¯ fingerprint vÃƒÂ  ÃƒÂ¡nh xÃ¡ÂºÂ¡ request key sang video/session. Claim vÃƒÂ  rollback migration Ã„â€˜ÃƒÂ£ cÃƒÂ³ test hÃ¡Â»â€œi quy Ã„â€˜Ã¡ÂºÂ¡t trÃƒÂªn PostgreSQL cÃƒÂ´ lÃ¡ÂºÂ­p vÃƒÂ  Ã„â€˜ÃƒÂ£ qua review Ã„â€˜Ã¡Â»â„¢c lÃ¡ÂºÂ­p theo [bÃ¡ÂºÂ±ng chÃ¡Â»Â©ng](../05-implementation/experiments/database-admission-corrections.md).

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

**Implemented upload boundary / Ranh giÃ¡Â»â€ºi upload Ã„â€˜ÃƒÂ£ triÃ¡Â»Æ’n khai:** core owns upload contracts and admission/replay/headroom policy; API bootstrap calls `createUploadService` once with repository, storage and capacity adapters, and routes call named service operations. Completion is composed inside that feature service. The DB adapter implements atomic persistence operations. The API maps domain errors to HTTP, and readiness remains a direct infrastructure probe. Worker recovery reuses initialization/completion and runs expiration with durable revocation phases. PostgreSQL, SeaweedFS and process-restart checks pass. Media jobs are not implemented. Dotted arrows show contract conformance, not callbacks or new network hops. See [recovery evidence](../05-implementation/experiments/upload-recovery.md), [conventions EN](code-organization.md), [VI](code-organization.vi.md).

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

The browser component/hook/operation/transfer split and upload application/adapter boundary are implemented. Adapters supplied to `createUploadService` execute database/storage operations through their ports. Core/worker tests, PostgreSQL candidate/ownership checks, SeaweedFS reconciliation and child-process restart checks pass. The previously deferred browser acceptance remains open. Browser hashing remains a Web Worker, distinct from the backend worker process.

## Maintenance / CÃ¡ÂºÂ­p nhÃ¡ÂºÂ­t

Update sequence arrows when API/storage ownership changes; update state diagrams with transition guards/tests; update ERD with real migrations and constraint notes. Diagram rendering/syntax checks are distinct from runtime behavior checks. No diagram proves storage, transaction or recovery correctness on its own.
