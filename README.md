# Video Streaming — Engineering Practice

Dự án VOD local để học backend, hệ thống phân tán và media streaming qua triển khai/thử nghiệm lỗi. Backend đã chốt **Node.js + TypeScript + Express**; PostgreSQL cho metadata/job, SeaweedFS đã qua kiểm chứng multipart/CORS M0, FFmpeg/HLS/hls.js cho media.

**Hiện trạng:** M0 và M1 đã được nghiệm thu. M0 đã xác minh API/PostgreSQL readiness và SeaweedFS multipart trên Chrome. M1 đã áp migration trên PostgreSQL 18.6 và đạt replay/conflict, giới hạn năm reservation đồng thời, một execution slot. Xem [bằng chứng M0](docs/05-implementation/experiments/m0-environment.md), [bằng chứng M1](docs/05-implementation/experiments/m1-database.md) và [tiến độ](docs/05-implementation/progress.md). Tiếp theo là M2, upload API và resume.

## Bắt đầu đọc

- [Chỉ mục tài liệu và thứ tự đọc](docs/README.md).
- [Kế hoạch triển khai cho Luna — tiếng Việt](docs/05-implementation/implementation-plan.vi.md).
- [Luna implementation handoff](docs/05-implementation/luna-handoff.md).
- [Diagram kiến trúc, luồng và dữ liệu](docs/02-design/diagrams.md).
- [Nhật ký quyết định và phương án thay thế](docs/04-decisions/technical-decisions.vi.md).
- [Tiến độ và bằng chứng thực hiện](docs/05-implementation/progress.md).
- [Runbook môi trường M0](docs/05-implementation/runbook.md).

## Mục tiêu và giới hạn

Tối đa hai tuần; máy RAM 16 GB, khoảng 100 GB đĩa, Docker/WSL2; không tốn cloud. Upload tối đa 500 MB, 5 phút, 1080p; xử lý bất đồng bộ, upload có resume, hai chất lượng với clip 1080p, ABR và phục hồi lỗi. [Yêu cầu đầy đủ](docs/01-context/requirements-and-constraints.vi.md).

## M0 — chạy môi trường local

Đọc [runbook M0](docs/05-implementation/runbook.md) để dựng và kiểm chứng môi trường. Các cổng nghiệm thu M0/M1 đã đạt; tiếp tục lần lượt theo [kế hoạch](docs/05-implementation/implementation-plan.vi.md), bắt đầu với M2.

## Tổ chức repository

```text
docs/
  01-context/          Bài toán, phạm vi và yêu cầu
  02-design/           Kiến trúc, dữ liệu, API, Mermaid diagrams
  03-research/         Nghiên cứu và nguồn chính thức
  04-decisions/        ADR, lịch sử thay đổi, bộ công nghệ hiện tại
  05-implementation/   Kế hoạch, handoff, tiến độ và mẫu thực nghiệm
```

```text
apps/api/              Express health endpoints; readiness probes PostgreSQL
apps/worker/           Process boundary scaffold; durable runner arrives in M3
apps/web/              Vite placeholder; upload/player arrive later
packages/core/         Shared TypeScript package boundary
tools/storage-spike/   Browser multipart, signed URL and persistence experiment
infra/seaweedfs/       Local S3 auth configuration for the spike
```
