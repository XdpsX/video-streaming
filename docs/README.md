# Documentation map / Chỉ mục tài liệu

Tài liệu đã được chuyển từ root vào các nhóm dưới đây; các liên kết nội bộ đã được cập nhật. `.vi.md` là bản tiếng Việt để học/review, `.md` là bản tiếng Anh cho triển khai. Diagram dùng chung một bản Mermaid để tránh hai hình diễn tả hai thiết kế khác nhau.

## Đọc nhanh cho chủ dự án

1. [Yêu cầu](01-context/requirements-and-constraints.vi.md): làm gì, giới hạn nào.
2. [Kiến trúc](02-design/system-design.vi.md) và [diagram](02-design/diagrams.md): các phần kết nối ra sao.
3. [Kế hoạch](05-implementation/implementation-plan.vi.md): làm từng mốc và học gì.
4. [Tiến độ](05-implementation/progress.md): thật sự đã chạy được gì.
5. [Nhật ký quyết định](04-decisions/technical-decisions.vi.md): phương án cũ, vì sao chọn/đổi, đánh đổi.

## Danh mục

| Nhóm | Tiếng Việt | English / shared |
|---|---|---|
| Bài toán | [Problem definition](01-context/problem-definition.vi.md) | [Problem definition](01-context/problem-definition.md) |
| Yêu cầu | [Requirements](01-context/requirements-and-constraints.vi.md) | [Requirements](01-context/requirements-and-constraints.md) |
| Kiến trúc | [System design](02-design/system-design.vi.md) | [System design](02-design/system-design.md) |
| Dữ liệu/trạng thái | [Data and states](02-design/data-and-states.vi.md) | [Data and states](02-design/data-and-states.md) |
| API | [API contract](02-design/api-contract.vi.md) | [API contract](02-design/api-contract.md) |
| Diagram | [Giải thích và Mermaid dùng chung](02-design/diagrams.md) | Same source |
| Nghiên cứu upload | [Upload](03-research/technical-research-upload.vi.md) | [Upload](03-research/technical-research-upload.md) |
| Nghiên cứu job | [Jobs](03-research/technical-research-jobs.vi.md) | [Jobs](03-research/technical-research-jobs.md) |
| Nghiên cứu media | [Media](03-research/technical-research-media.vi.md) | [Media](03-research/technical-research-media.md) |
| Quyết định | [ADR log](04-decisions/technical-decisions.vi.md) | [ADR log](04-decisions/technical-decisions.md) |
| Công nghệ | [Technology selection](04-decisions/technology-selection.vi.md) | [Technology selection](04-decisions/technology-selection.md) |
| Kế hoạch | [Implementation plan](05-implementation/implementation-plan.vi.md) | [Implementation plan](05-implementation/implementation-plan.md) |
| Bàn giao Luna | [Handoff tiếng Anh và mặc định triển khai](05-implementation/luna-handoff.md) | Same source |
| Bằng chứng | [Progress](05-implementation/progress.md) | [Experiment template](05-implementation/experiment-template.md) |
| Chạy local M0 | [Runbook](05-implementation/runbook.md) | [M0 experiment](05-implementation/experiments/m0-environment.md) |
| Database M1 | [M1 evidence](05-implementation/experiments/m1-database.md) | [OpenAPI draft](../apps/api/openapi.yaml) |

## Nguồn sự thật và cập nhật

- Yêu cầu đã thống nhất ở `01-context` quyết định phạm vi. Lựa chọn Node.js/TypeScript/Express của người dùng có ưu tiên cao hơn baseline cũ.
- `04-decisions/technical-decisions*` giữ lịch sử; ADR-013 thay baseline Python. Không đọc một ADR cũ rồi coi là lựa chọn hiện tại.
- `02-design` mô tả thiết kế dự kiến. Handoff ghi các mặc định triển khai tạm thời, phải cập nhật lại spec khi thực hiện để tránh mâu thuẫn.
- `05-implementation/progress.md` và báo cáo thực nghiệm ghi trạng thái/bằng chứng thực tế. Chỉ đánh dấu đạt nếu lệnh/test thực sự chạy được; phần bị chặn ghi rõ lý do.
- Thay đổi thiết kế cần cập nhật cặp EN/VI, diagram liên quan, ADR và test phù hợp trong cùng mốc. Không tạo thêm tài liệu trùng chỉ để kể lại hội thoại.
- Khi có code, duy trì `docs/05-implementation/runbook.md` với lệnh chạy và `docs/05-implementation/experiments/` với bằng chứng thực nghiệm. Ghi rõ lệnh chỉ được xác nhận cú pháp hay đã chạy thành công trên runtime thật.
