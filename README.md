# Video Streaming — Engineering Practice

Dự án VOD local để học backend, hệ thống phân tán và media streaming qua triển khai/thử nghiệm lỗi. Backend đã chốt **Node.js + TypeScript + Express**, frontend đã chốt **React + TypeScript + Vite**; PostgreSQL cho metadata/job, SeaweedFS cho storage local đã kiểm chứng, FFmpeg/HLS/hls.js cho media.

**Hiện trạng:** Môi trường và storage local đã được nghiệm thu; database admission chưa đạt vì review tìm thấy claim job không có reservation và lỗi rollback migration. Ba test ban đầu pass nhưng chưa bắt được hai lỗi này. Xem [bằng chứng storage](docs/05-implementation/experiments/local-runtime-and-storage.md), [lần chạy PostgreSQL ban đầu](docs/05-implementation/experiments/database-admission.md), [review](docs/05-implementation/experiments/database-admission-review.md) và [tiến độ](docs/05-implementation/progress.md). Tiếp theo là sửa việc nhận job không có reservation và rollback migration, rồi review trước khi triển khai upload.

## Bắt đầu đọc

- [Chỉ mục tài liệu và thứ tự đọc](docs/README.md).
- [Kế hoạch triển khai — tiếng Việt](docs/05-implementation/implementation-plan.vi.md).
- [Bàn giao implementation hiện tại](docs/05-implementation/implementation-handoff.md).
- [Diagram kiến trúc, luồng và dữ liệu](docs/02-design/diagrams.md).
- [Nhật ký quyết định và phương án thay thế](docs/04-decisions/technical-decisions.vi.md).
- [Tiến độ và bằng chứng thực hiện](docs/05-implementation/progress.md).
- [Runbook môi trường local](docs/05-implementation/runbook.md).

## Mục tiêu và giới hạn

Tối đa hai tuần; máy RAM 16 GB, khoảng 100 GB đĩa, Docker/WSL2; không tốn cloud. Upload tối đa 500 MB, 5 phút, 1080p; xử lý bất đồng bộ, upload có resume, hai chất lượng với clip 1080p, ABR và phục hồi lỗi. [Yêu cầu đầy đủ](docs/01-context/requirements-and-constraints.vi.md).

## Chạy môi trường local

Đọc [runbook](docs/05-implementation/runbook.md) để dựng và kiểm chứng môi trường. Môi trường/storage đã đạt; xử lý các finding database trước khi bắt đầu upload theo [kế hoạch](docs/05-implementation/implementation-plan.vi.md).

## Tổ chức repository

```text
docs/
  01-context/          Bài toán, phạm vi và yêu cầu
  02-design/           Kiến trúc, dữ liệu, API, Mermaid diagrams
  03-research/         Nghiên cứu và nguồn chính thức
  04-decisions/        ADR, lịch sử thay đổi, bộ công nghệ hiện tại
  05-implementation/   Kế hoạch, handoff tạm, trạng thái và bằng chứng thực nghiệm
```

```text
apps/api/              Express health endpoints; readiness probes PostgreSQL
apps/worker/           Process boundary scaffold; durable runner implementation is pending
apps/web/              Vite placeholder; React UI and upload/player are not implemented
packages/core/         Shared TypeScript package boundary
tools/storage-spike/   Browser multipart, signed URL and persistence experiment
infra/seaweedfs/       Local S3 auth configuration for the spike
```
