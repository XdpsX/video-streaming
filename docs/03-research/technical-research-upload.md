# Technical Research — Resumable Upload

**Documentation checked:** 2026-12-01.

**Status:** This research records the candidate comparison and upload model. A local SeaweedFS `4.55` configuration has passed recorded Chrome multipart, ETag/CORS, byte-integrity, tampered/expired URL and restart-persistence checks. Reload/resume has separate local Chrome/PostgreSQL/SeaweedFS evidence and awaits independent review; abort/recovery and resource behavior remain unverified. See the [resume experiment](../05-implementation/experiments/upload-resume.md).

Related: [FR-01, FR-02 and upload policies](../01-context/requirements-and-constraints.md). [Vietnamese version](technical-research-upload.vi.md).

## 1. Agreed direction

The client sends video parts directly to storage. The backend manages sessions, temporary URLs, status and completion. S3 multipart exposes initiation, part upload/listing, completion and abort; individual parts can be retried independently. [S3 multipart documentation](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html).

Presigned URLs allow client uploads without distributing the backend's AWS credentials. URL signing alone does not implement application-level resume. [Presigned URL documentation](https://docs.aws.amazon.com/AmazonS3/latest/userguide/PresignedUrlUploadObject.html).

## 2. Local options

| Option | Documentation evidence | Project assessment |
|---|---|---|
| LocalStack | Hobby is free for non-commercial use; the current container requires a token. Hobby excludes local state persistence in the plan matrix | Useful for multiple AWS APIs, but not preferred for persistent media without a trial or paid dependency |
| SeaweedFS | README provides single-node operation and a Docker volume; API table lists multipart and CORS | First candidate for the local storage spike; S3-compatible storage, not whole-AWS emulation |
| Adobe S3Mock | Implements multipart, but does not validate presigned signatures/expiration; reuse of persisted data across restarts is not officially supported | Useful for API tests; not preferred as primary storage or evidence of URL expiration |
| Moto | Provides server mode and lists the necessary multipart APIs | Keep as a test option; media persistence across restart is unverified, so not selected as primary storage |

Sources: [LocalStack pricing](https://www.localstack.cloud/pricing), [LocalStack token](https://docs.localstack.cloud/aws/getting-started/auth-token/), [LocalStack plan matrix](https://docs.localstack.cloud/aws/licensing/), [SeaweedFS README](https://github.com/seaweedfs/seaweedfs), [SeaweedFS APIs](https://github.com/seaweedfs/seaweedfs/wiki/Amazon-S3-API), [S3Mock limitations](https://github.com/adobe/S3Mock#important-limitations), [Moto server](https://docs.getmoto.org/en/latest/docs/server_mode.html), [Moto APIs](https://docs.getmoto.org/en/latest/docs/services/s3.html).

**Recommendation:** use single-node SeaweedFS with a local volume for this local project, based on the recorded compatibility checks. Cluster deployment and storage internals are outside the MVP. The recorded checks do not establish browser resume, abort/recovery, resource usage or full S3 compatibility.

## 3. Proposed application flow for review

This early research flow is background; the current [API contract](../02-design/api-contract.md) and [data/state design](../02-design/data-and-states.md) are authoritative for intended application semantics.

1. The client requests a session; the backend checks declared size and admission capacity, creates an application session ID and a storage multipart upload ID.
2. The backend signs URLs for permitted session parts. The client sends part bytes only to storage.
3. The backend persists session information; the client retains the session ID for rediscovery after reload. Track confirmed part numbers and ETags, reconciling with storage as needed. Do not assume ETags are content checksums.
4. After interruption, the client rediscovers the session and confirmed parts through the backend, then sends missing parts. The implemented MVP asks the user to reselect the file after reload and verifies its full-file SHA-256 before resuming.
5. The client requests completion; the backend validates the part list and calls CompleteMultipartUpload itself. The API requires corresponding part numbers and ETags. [CompleteMultipartUpload documentation](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CompleteMultipartUpload.html).
6. The backend verifies the completed object, validates actual media before transcoding and records durable work in PostgreSQL. The transaction and recovery rules are in the [data/state design](../02-design/data-and-states.md); implementation findings remain open.
7. If storage completes before the backend records success, recovery must check the object before repeating completion or creating work; a client callback is not the only evidence.
8. Apply the agreed 24-hour inactivity expiration and manual cleanup. Explain how direct-upload activity reaches the backend and prevent races among completion, resume and cleanup.

Client metadata cannot establish actual codec/duration compliance. Perform preliminary checks before upload and content validation after assembly, before transcoding.

## 4. Minimum compatibility spike before selection

| Check | Required observation |
|---|---|
| Multipart | Initiate, upload at least 3 parts, list and complete; download the object and compare bytes/checksum with the source |
| Resume | Interrupt after some parts, restart the client, resume without resending confirmed parts |
| Browser | Upload from Chrome across origins; verify CORS preflight and ETag visibility |
| Temporary URLs | Valid URL succeeds; expired URLs and modified signatures fail with storage authentication enabled |
| Persistence | Restart storage with the same volume; verify completed objects and incomplete multipart sessions remain usable |
| Abort/cleanup | Abort an incomplete upload without affecting another session or ready object |
| Completion failure | Lose the response after completion; recognize the existing object without creating duplicate logical videos/jobs |
| Resources | Record CPU/RAM/disk and verify coexistence with backend/worker within the machine budget |

Pin the version/image digest when executing and retain results. The signed storage endpoint must be reachable by the browser; do not rewrite the hostname after signing. SDK success alone is not proof of browser/CORS compatibility.

## 5. Current evidence and next steps

- The section 4 matrix remains the broader verification plan. Recorded browser results are in the [storage experiment report](../05-implementation/experiments/local-runtime-and-storage.md); tests not run there remain incomplete.
- The current architecture and next gate are in [system design](../02-design/system-design.md) and [progress](../05-implementation/progress.md). PostgreSQL admission review must be resolved before upload routes.
