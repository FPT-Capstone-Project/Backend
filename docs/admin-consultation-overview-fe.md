# Hướng dẫn FE: màn hình Tổng quan tư vấn cho Admin

Tài liệu này dành cho FE khi xây dựng màn hình **Tổng quan tư vấn** cho Admin.

Màn hình chỉ cần hiển thị:

- Báo cáo vấn đề ban đầu.
- Kết quả tư vấn cuối cùng.
- Thông tin case và nguồn giải pháp.

Màn hình này **không cần** hiển thị lịch sử chat giữa Farm Operator, Chatbox và Expert.

## 1. Quyết định thiết kế

Màn hình nên có một trang duy nhất, không cần tab chat.

Bố cục khuyến nghị:

```text
┌─────────────────────────────────────────────────────────┐
│ Header: tiêu đề issue, loại vấn đề, severity, trạng thái │
├──────────────────────────────┬──────────────────────────┤
│ Vấn đề ban đầu               │ Kết quả tư vấn           │
│ - Tiêu đề                    │ - Chẩn đoán              │
│ - Mô tả                      │ - Giải pháp              │
│ - Câu hỏi                    │ - Nguồn giải pháp        │
│ - Hình ảnh                   │ - Knowledge ID           │
│ - Thông tin môi trường       │ - Chuyên gia trả lời     │
│ - Farm/session/tray          │ - Thời gian trả lời      │
└──────────────────────────────┴──────────────────────────┘
```

Không render `data.messages` của Consultation trên màn hình này. Field đó chỉ dành cho các màn hình chat hoặc audit riêng.

## 2. Authentication

Các API dưới đây đều yêu cầu JWT:

```http
Authorization: Bearer <access_token>
```

Admin được phép gọi:

- `GET /api/issues/:issueId`
- `GET /api/consultations/:consultationId`
- `GET /api/issues`
- `GET /api/consultations`

## 3. Luồng gọi API

### 3.1. Từ trang danh sách Issue

1. Gọi `GET /api/issues`.
2. Mỗi item có thể có `latest_consultation_id`.
3. Khi Admin bấm vào một issue:
   - Gọi `GET /api/issues/:issueId`.
   - Nếu `latest_consultation_id` có giá trị, gọi `GET /api/consultations/:consultationId`.

### 3.2. Từ trang danh sách Consultation

1. Gọi `GET /api/consultations`.
2. Mỗi item có `consultation_id` và `issue_id`.
3. Khi Admin bấm vào một consultation:
   - Gọi `GET /api/consultations/:consultationId`.
   - Gọi `GET /api/issues/:issueId` để lấy báo cáo vấn đề ban đầu.

### 3.3. Thứ tự render

Khuyến nghị render theo hai giai đoạn:

1. Gọi Issue detail trước để hiển thị phần báo cáo ban đầu.
2. Gọi Consultation detail sau để hiển thị phần kết quả cuối.
3. Nếu Issue không có `latest_consultation_id`, chỉ hiển thị phần vấn đề và trạng thái **Chưa có tư vấn**.

## 4. API lấy chi tiết Issue

```http
GET /api/issues/:issueId
```

Response:

```json
{
  "data": {
    "issue_id": 42,
    "issue_type": "CONTAMINATION",
    "title": "Vùng nhiễm trên phôi",
    "description": "Phôi bị mốc xanh.",
    "severity": "HIGH",
    "status": "RESOLVED",
    "reported_at": "2026-12-13T10:00:00.000Z",
    "reported_by": 8,
    "reported_by_name": "Farm Operator",
    "latest_consultation_id": 15,
    "session_id": 3,
    "session_tray_id": 9,
    "tray_id": 2,
    "tray_code": "TRAY-02",
    "floor_id": 1,
    "order_id": 11,
    "mushroom_name": "Nấm bào ngư",
    "environment_snapshot": {},
    "media": [],
    "reviews": []
  }
}
```

Các field cần dùng cho Tổng quan:

| Field | Cách hiển thị |
|---|---|
| `issue_id` | Mã vấn đề |
| `issue_type` | Loại vấn đề |
| `title` | Tiêu đề vấn đề |
| `description` | Mô tả ban đầu |
| `severity` | Mức độ nghiêm trọng |
| `status` | Trạng thái issue |
| `reported_at` | Thời gian báo cáo |
| `reported_by_name` | Người báo cáo |
| `latest_consultation_id` | ID để gọi API consultation |
| `session_id` | Phiên trồng |
| `session_tray_id` | Khay phiên |
| `tray_code` | Mã khay |
| `floor_id` | Tầng |
| `mushroom_name` | Loại nấm |
| `environment_snapshot` | Dữ liệu môi trường |
| `media` | Danh sách ảnh/video bằng chứng |

`media` có cấu trúc:

```json
{
  "media_id": 10,
  "media_url": "https://...",
  "media_type": "IMAGE",
  "caption": "Ảnh hiện trạng",
  "uploaded_at": "2026-12-13T10:05:00.000Z"
}
```

FE chỉ cần render `media_url`, `media_type` và `caption`.

## 5. API lấy chi tiết Consultation

```http
GET /api/consultations/:consultationId
```

Response:

```json
{
  "data": {
    "consultation_id": 15,
    "issue_id": 42,
    "expert_id": 7,
    "expert_name": "Chuyên gia",
    "question": "Phôi bị mốc xanh, cần xử lý thế nào?",
    "diagnosis": "Có dấu hiệu phôi bị nhiễm mốc xanh.",
    "solution": "Cô lập phôi nghi nhiễm và kiểm tra môi trường.",
    "knowledge_id": 12,
    "status": "CLOSED",
    "created_at": "2026-12-13T10:10:00.000Z",
    "responded_at": "2026-12-13T10:30:00.000Z",
    "closed_at": "2026-12-13T10:30:00.000Z",
    "issue_title": "Vùng nhiễm trên phôi",
    "issue_status": "RESOLVED",
    "severity": "HIGH",
    "session_id": 3,
    "order_id": 11,
    "reported_by_name": "Farm Operator",
    "messages": [],
    "treatments": []
  }
}
```

Các field cần dùng cho Tổng quan:

| Field | Cách hiển thị |
|---|---|
| `consultation_id` | Mã tư vấn |
| `issue_id` | Mã issue liên quan |
| `question` | Câu hỏi ban đầu gửi cho chuyên gia |
| `diagnosis` | Chẩn đoán cuối |
| `solution` | Giải pháp cuối |
| `knowledge_id` | Nguồn Knowledge Base |
| `status` | Trạng thái tư vấn |
| `expert_name` | Chuyên gia trả lời |
| `created_at` | Thời gian tạo tư vấn |
| `responded_at` | Thời gian chuyên gia trả lời |
| `closed_at` | Thời gian hoàn tất |
| `issue_status` | Trạng thái issue sau tư vấn |

Không render `messages` và `treatments` trên màn hình Tổng quan.

## 6. Cách xác định nguồn giải pháp

FE không nên đoán nguồn bằng nội dung của `solution`.

Dùng `knowledge_id`:

```text
knowledge_id != null
  → Giải pháp từ Knowledge Base

knowledge_id == null && solution != null
  → Chuyên gia nhập thủ công

solution == null
  → Chưa có giải pháp cuối
```

Badge khuyến nghị:

```text
knowledge_id != null: "Knowledge Base"
knowledge_id == null: "Chuyên gia nhập thủ công"
```

API Consultation hiện không trả `match_score`, nên FE không nên hiển thị điểm match.

## 7. Cách xác định trạng thái màn hình

### 7.1. Có kết quả cuối

Hiển thị phần kết quả cuối khi:

```text
diagnosis != null
AND solution != null
```

Trạng thái ưu tiên:

```text
status = CLOSED hoặc status = ANSWERED
  → Đã trả lời
```

Backend hiện tại dùng `CLOSED` khi chuyên gia trả lời hoàn tất.

Một số deployment hoặc tài liệu cũ có thể dùng `ANSWERED`. FE nên hỗ trợ cả hai để tránh lỗi tương thích.

### 7.2. Chuyên gia yêu cầu thêm thông tin

Khi chuyên gia yêu cầu thêm thông tin:

```text
status = IN_PROGRESS
solution = null
diagnosis != null
```

UI nên hiển thị:

```text
Đang chờ thêm thông tin
```

Không hiển thị phần **Giải pháp** như một kết quả cuối.

### 7.3. Chưa có phản hồi

Khi:

```text
status = PENDING hoặc status = IN_PROGRESS
diagnosis = null
solution = null
```

UI nên hiển thị:

```text
Chưa có phản hồi từ chuyên gia
```

### 7.4. Mapping trạng thái khuyến nghị

| Backend | UI |
|---|---|
| `PENDING` | Chờ chuyên gia tiếp nhận |
| `IN_PROGRESS` | Đang tư vấn |
| `NEED_MORE_INFO` | Cần thêm thông tin |
| `ANSWERED` | Đã trả lời |
| `CLOSED` | Đã hoàn tất |

Đối với Issue:

| Backend | UI |
|---|---|
| `OPEN` | Mới báo cáo |
| `WAITING_EXPERT` | Chờ chuyên gia |
| `IN_PROGRESS` | Đang xử lý |
| `MONITORING` | Đang theo dõi |
| `WAITING_REVIEW` | Chờ đánh giá |
| `RESOLVED` | Đã giải quyết |

## 8. API danh sách tùy chọn

### 8.1. Danh sách Issue

```http
GET /api/issues?page=1&pageSize=20
```

Query phổ biến:

```text
status
severity
sessionId
page
pageSize
```

Response:

```json
{
  "data": [
    {
      "issue_id": 42,
      "issue_type": "CONTAMINATION",
      "title": "Vùng nhiễm trên phôi",
      "severity": "HIGH",
      "status": "RESOLVED",
      "latest_consultation_id": 15
    }
  ],
  "pagination": {
    "page": 1,
    "pageSize": 20,
    "total": 1,
    "totalPages": 1
  }
}
```

### 8.2. Danh sách Consultation

```http
GET /api/consultations?page=1&pageSize=20
```

Query:

```text
status
page
pageSize
```

Response:

```json
{
  "data": [
    {
      "consultation_id": 15,
      "issue_id": 42,
      "issue_title": "Vùng nhiễm trên phôi",
      "issue_type": "CONTAMINATION",
      "severity": "HIGH",
      "status": "CLOSED",
      "expert_name": "Chuyên gia"
    }
  ],
  "pagination": {
    "page": 1,
    "pageSize": 20,
    "total": 1,
    "totalPages": 1
  }
}
```

Danh sách Consultation chỉ là điểm vào trang chi tiết. Không dùng nó để thay thế Issue detail vì nó không chứa đầy đủ mô tả vấn đề, hình ảnh và environment snapshot.

## 9. Error handling

| HTTP | Ý nghĩa | FE nên làm |
|---|---|---|
| `401` | JWT thiếu hoặc hết hạn | Chuyển về login hoặc refresh token |
| `403` | Tài khoản không có quyền Admin | Hiển thị không có quyền truy cập |
| `404` | Không tìm thấy Issue/Consultation | Hiển thị không tồn tại hoặc đã bị xóa |
| `500` | Lỗi backend | Hiển thị lỗi tải dữ liệu và nút thử lại |

Nếu `latest_consultation_id` là `null`, không gọi Consultation API.

Nếu Issue detail thành công nhưng Consultation detail trả `404`, UI vẫn nên hiển thị báo cáo vấn đề ban đầu và thông báo:

```text
Không tìm thấy tư vấn liên quan.
```

## 10. Skeleton state

Trong lúc tải:

- Header issue: skeleton.
- Khối báo cáo ban đầu: skeleton.
- Khối kết quả tư vấn: skeleton.

Nếu Issue chưa có consultation:

```text
Vấn đề này chưa có tư vấn chuyên gia.
```

## 11. Không cần làm trong giai đoạn này

Không cần:

- Tab “Diễn biến hội thoại”.
- Render `data.messages`.
- Gửi message.
- Gọi `POST /api/consultations/:consultationId/messages`.
- Gọi API Knowledge Base.
- Hiển thị match score.
- Gọi API tạo hoặc trả lời consultation.

Các API tạo, trả lời và chat thuộc luồng của Farm Operator/Expert, không thuộc màn hình Tổng quan của Admin.

## 12. Checklist FE

- [ ] Gọi `GET /api/issues/:issueId`.
- [ ] Dùng `latest_consultation_id` để quyết định có gọi Consultation API hay không.
- [ ] Gọi `GET /api/consultations/:consultationId`.
- [ ] Hiển thị `title`, `description`, `severity`, `issue_type`.
- [ ] Hiển thị `media` và `environment_snapshot`.
- [ ] Hiển thị `question`, `diagnosis`, `solution`.
- [ ] Dùng `knowledge_id` để phân biệt Knowledge Base/manual.
- [ ] Hỗ trợ status `CLOSED` và `ANSWERED`.
- [ ] Khi `IN_PROGRESS` nhưng `solution` null, hiển thị **Đang chờ thêm thông tin**.
- [ ] Không render `messages` hoặc `treatments`.
- [ ] Xử lý `401`, `403`, `404` và lỗi tải.
