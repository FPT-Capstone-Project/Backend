# Tư vấn chuyên gia tự động dùng Knowledge Base

Tài liệu này mô tả luồng mới cho phép hệ thống tự động lấy giải pháp từ bảng
`cultivation_knowledge_base` khi chuyên gia trả lời một tư vấn.

## 1. Luồng hoạt động

### Khi chuyên gia trả lời tư vấn

API:

```http
PATCH /api/consultations/:consultationId/respond
```

Payload:

```json
{
  "diagnosis": "Có dấu hiệu nhiễm bề mặt.",
  "solution": "Cách xử lý thủ công nếu không tìm thấy kiến thức phù hợp."
}
```

Quy tắc xử lý:

1. Chuyên gia phải cung cấp `diagnosis`.
2. Hệ thống tìm các bản ghi knowledge base có:
   - `approval_status = 'APPROVED'`
   - `is_active = TRUE`
3. Hệ thống so khớp issue hiện tại với:
   - `issue_type`
   - `title`
   - `description`
   - nội dung câu hỏi tư vấn
4. Nếu có bản ghi đạt điểm tương đồng tối thiểu `0.45`, hệ thống:
   - dùng `solution` của knowledge base
   - lưu `knowledge_id` vào `expert_consultations`
   - trả lời consultation với trạng thái `ANSWERED`
5. Nếu không có bản ghi phù hợp:
   - chuyên gia phải gửi `solution` thủ công
   - nếu không có `solution`, API trả lỗi `400`
   - `knowledge_id` không được lưu
6. Nếu `needsMoreInfo = true`, hệ thống không tìm knowledge base và không yêu cầu `solution`.

Ví dụ không cần nhập solution khi có kiến thức phù hợp:

```json
{
  "diagnosis": "Có dấu hiệu nhiễm bề mặt.",
  "needsMoreInfo": false
}
```

Ví dụ yêu cầu thêm thông tin:

```json
{
  "diagnosis": "Cần ảnh chụp gần và dữ liệu môi trường.",
  "needsMoreInfo": true
}
```

Trong trường hợp `needsMoreInfo = true`, consultation vẫn ở `IN_PROGRESS` và issue vẫn ở `WAITING_EXPERT`.

### Ưu tiên giữa knowledge base và solution thủ công

Nếu chuyên gia gửi `solution` thủ công nhưng hệ thống vẫn tìm thấy kiến thức phù hợp,
`solution` từ knowledge base sẽ được ưu tiên và ghi đè solution thủ công.

`diagnosis` luôn lấy từ payload của chuyên gia. Hệ thống không tự động lấy
`diagnosis` trong knowledge base để ghi vào consultation.

## 2. Thuật toán so khớp

Hệ thống chuẩn hóa text bằng cách:

- chuyển chữ thường
- bỏ dấu tiếng Việt
- thay ký tự không phải chữ/số bằng khoảng trắng
- tách thành token

Điểm tương đồng được tính từ:

| Thành phần | Trọng số |
|---|---:|
| `issue_type` với `knowledge.issue_type` | 25% |
| `issue.title` với `problem_title` | 35% |
| `issue.description` với `problem_description` | 20% |
| Toàn bộ text issue với toàn bộ text knowledge | 10% |
| Keywords với text issue | 10% |

Ngưỡng tự động sử dụng là `0.45`.

API `POST /api/issues/:id/match-knowledge` trả về tối đa 10 kết quả,
sắp xếp theo `match_score` giảm dần và chỉ trả các bản ghi đạt tối thiểu `0.45`.

## 3. Bảng dữ liệu mới

Migration:

```text
migrations/049_cultivation_knowledge_base.sql
```

Database fresh được cập nhật trong:

```text
database.sql
```

### `cultivation_knowledge_base`

| Cột | Kiểu | Ý nghĩa |
|---|---|---|
| `knowledge_id` | BIGINT IDENTITY | Khóa chính |
| `issue_type` | VARCHAR(100) | Loại vấn đề |
| `problem_title` | VARCHAR(255) | Tiêu đề vấn đề |
| `problem_description` | TEXT | Mô tả chi tiết |
| `keywords` | TEXT[] | Từ khóa dùng để matching |
| `diagnosis` | TEXT | Chẩn đoán tham khảo |
| `solution` | TEXT | Giải pháp dùng cho tư vấn |
| `severity` | VARCHAR(20) | `LOW`, `MEDIUM`, `HIGH` hoặc NULL |
| `approval_status` | VARCHAR(30) | `PENDING_REVIEW`, `APPROVED`, `REJECTED` |
| `is_active` | BOOLEAN | Có đang được dùng hay không |
| `created_by` | INTEGER | Người tạo |
| `approved_by` | INTEGER | Admin duyệt |
| `approved_at` | TIMESTAMPTZ | Thời điểm duyệt |
| `created_at` | TIMESTAMPTZ | Thời điểm tạo |
| `updated_at` | TIMESTAMPTZ | Thời điểm cập nhật |

Constraint quan trọng:

- `severity` chỉ nhận `LOW`, `MEDIUM`, `HIGH` hoặc NULL.
- `approval_status` chỉ nhận `PENDING_REVIEW`, `APPROVED`, `REJECTED`.
- Khi `approval_status = 'APPROVED'`, `approved_by` và `approved_at` phải có giá trị.

### Cột mới trong `expert_consultations`

```text
knowledge_id BIGINT
```

Cột này tham chiếu đến `cultivation_knowledge_base.knowledge_id`.

- `ON DELETE SET NULL`: nếu knowledge base bị xóa, consultation vẫn tồn tại và `knowledge_id` thành NULL.
- Consultation chỉ lưu `knowledge_id` khi solution được lấy từ knowledge base.

## 4. Các API quản lý Knowledge Base

Tất cả API đều yêu cầu Bearer JWT.

### 4.1. Tạo kiến thức

```http
POST /api/knowledge-base
```

Quyền:

- Mushroom Expert
- Admin

Payload:

```json
{
  "issueType": "CONTAMINATION",
  "problemTitle": "Nhiễm bề mặt trên khay",
  "problemDescription": "Xuất hiện vùng nhiễm có thể nhìn thấy trên bề mặt phát triển.",
  "keywords": ["nhiễm", "khay", "bề mặt"],
  "diagnosis": "Có khả năng nhiễm bề mặt.",
  "solution": "Cô lập khay và cải thiện thông gió.",
  "severity": "HIGH"
}
```

Các trường bắt buộc:

- `issueType`
- `problemTitle`
- `solution`

Các trường tùy chọn:

- `problemDescription`
- `keywords`
- `diagnosis`
- `severity`

Trạng thái tạo mới luôn là:

```text
PENDING_REVIEW
```

Response:

```json
{
  "message": "Knowledge created successfully",
  "data": {
    "knowledge_id": 12,
    "issue_type": "CONTAMINATION",
    "problem_title": "Nhiễm bề mặt trên khay",
    "solution": "Cô lập khay và cải thiện thông gió.",
    "approval_status": "PENDING_REVIEW",
    "is_active": true
  }
}
```

### 4.2. Lấy danh sách kiến thức

```http
GET /api/knowledge-base
```

Nếu `data` trả về `[]`, API đang xác nhận không có knowledge nào khớp
filter hiện tại. Hãy thử gọi không kèm query trước:

```http
GET /api/knowledge-base?page=1&pageSize=20
```

Nếu vẫn rỗng, nghĩa là database chưa có knowledge hoặc knowledge được tạo
trong database khác/environment khác. `GET` không tự tạo dữ liệu.

Quyền:

- Mushroom Expert
- Admin

Query params:

| Param | Kiểu | Ý nghĩa |
|---|---|---|
| `issueType` | string | Lọc đúng issue type |
| `approvalStatus` | enum | `PENDING_REVIEW`, `APPROVED`, `REJECTED` |
| `isActive` | boolean | Lọc trạng thái hoạt động |
| `query` hoặc `search` | string | Tìm text |
| `page` | integer | Trang, mặc định 1 |
| `pageSize` | integer | 1-100, mặc định 20 |

Ví dụ:

```http
GET /api/knowledge-base?approvalStatus=APPROVED&isActive=true&page=1&pageSize=20
```

Response:

```json
{
  "data": [],
  "pagination": {
    "page": 1,
    "pageSize": 20,
    "total": 0,
    "totalPages": 0
  }
}
```

### 4.3. Lấy chi tiết kiến thức

```http
GET /api/knowledge-base/:id
```

Quyền:

- Mushroom Expert
- Admin

Response:

```json
{
  "data": {
    "knowledge_id": 12,
    "issue_type": "CONTAMINATION",
    "problem_title": "Nhiễm bề mặt trên khay",
    "solution": "Cô lập khay và cải thiện thông gió.",
    "approval_status": "APPROVED",
    "is_active": true
  }
}
```

### 4.4. Cập nhật kiến thức

```http
PUT /api/knowledge-base/:id
```

Quyền:

- Mushroom Expert
- Admin

Payload có thể chứa một hoặc nhiều trường:

```json
{
  "problemDescription": "Mô tả mới.",
  "keywords": ["nhiễm", "khay"],
  "solution": "Cô lập khay, giảm độ ẩm và cải thiện thông gió."
}
```

Các trường được hỗ trợ:

- `issueType` hoặc `issue_type`
- `problemTitle` hoặc `problem_title`
- `problemDescription` hoặc `problem_description`
- `keywords`
- `diagnosis`
- `solution`
- `severity`

Hành vi quan trọng:

- Nếu bản ghi đang `APPROVED`, cập nhật sẽ tự động chuyển về `PENDING_REVIEW`.
- `approved_by` và `approved_at` bị xóa.
- API không cho phép cập nhật trực tiếp `approval_status` hoặc `is_active`.

### 4.5. Duyệt kiến thức

```http
PATCH /api/knowledge-base/:id/approve
```

Quyền:

- Admin

Không cần body.

Hành vi:

- `approval_status` chuyển thành `APPROVED`
- `approved_by` là user_id của Admin
- `approved_at` được gán thời điểm hiện tại

### 4.6. Ngừng sử dụng kiến thức

```http
PATCH /api/knowledge-base/:id/deactivate
```

Alias theo tên trạng thái:

```http
PATCH /api/knowledge-base/:id/inactive
```

Hai endpoint này cùng thực hiện một hành vi: đặt `is_active = FALSE`.

Quyền:

- Admin

Không cần body.

Hành vi:

- `is_active` chuyển thành `FALSE`
- `approval_status` không thay đổi
- Knowledge bị vô hiệu hóa không được dùng trong tư vấn tự động

### 4.7. Tìm kiếm text knowledge base

```http
POST /api/knowledge-base/search
```

Quyền:

- Mushroom Expert
- Admin

Payload:

```json
{
  "query": "nhiễm",
  "issueType": "CONTAMINATION",
  "approvalStatus": "APPROVED",
  "isActive": true,
  "limit": 20
}
```

Các trường:

| Trường | Ý nghĩa |
|---|---|
| `query` hoặc `search` | Tìm text theo ILIKE |
| `issueType` hoặc `issue_type` | Lọc issue type |
| `approvalStatus` hoặc `approval_status` | Lọc approval status |
| `isActive` hoặc `is_active` | Lọc active/inactive |
| `limit` | 1-100, mặc định 20 |

API này là tìm kiếm text, không phải thuật toán fuzzy matching.

Response:

```json
{
  "data": []
}
```

### 4.7.1. Tìm solution trực tiếp từ câu mô tả vấn đề

```http
POST /api/knowledge-base/match
```

API này không yêu cầu Issue đã tồn tại. Client có thể gửi trực tiếp câu mô tả
vấn đề để hệ thống tìm knowledge phù hợp.

Nếu câu tìm kiếm chứa một keyword của knowledge, API coi đó là match và trả
knowledge với `match_score` tối thiểu `0.45`. Ví dụ:

```json
{
  "problemText": "Phôi bị mốc xanh"
}
```

Câu trên match với knowledge có keyword `"mốc xanh"` dù không trùng hoàn toàn
`problem_title`.

Quyền:

- Mushroom Expert
- Admin

Payload:

```json
{
  "problemText": "Có vùng nhiễm trên bề mặt khay.",
  "issueType": "CONTAMINATION",
  "limit": 10
}
```

Chỉ cần nhập một dòng mô tả vấn đề:

```json
{
  "problemText": "Phôi nấm bị nhiễm mốc xanh"
}
```

Không bắt buộc `issueType` khi câu mô tả đã đủ rõ. Nếu không tìm thấy
knowledge đạt `match_score >= 0.45`, API trả:

```json
{
  "data": []
}
```

Các trường:

| Trường | Bắt buộc | Ý nghĩa |
|---|---|---|
| `problemText` | Có hoặc dùng trường text khác | Câu mô tả vấn đề |
| `issueType` | Không | Loại vấn đề để tăng độ chính xác |
| `problemTitle` | Không | Tiêu đề vấn đề |
| `problemDescription` | Không | Mô tả chi tiết |
| `limit` | Không | 1-10, mặc định 10 |

Các alias được hỗ trợ:

- `query`, `search`, `question` → `problemText`
- `issue_type` → `issueType`
- `problem_title`, `title` → `problemTitle`
- `problem_description`, `description` → `problemDescription`

Response:

```json
{
  "data": [
    {
      "knowledge_id": 12,
      "issue_type": "CONTAMINATION",
      "problem_title": "Nhiễm bề mặt trên khay",
      "solution": "Cô lập khay và cải thiện thông gió.",
      "match_score": 0.8125
    }
  ]
}
```

Chỉ trả knowledge `APPROVED`, `is_active = TRUE`, đạt `match_score >= 0.45`.
API không tạo Issue và không lưu `knowledge_id` vào bất kỳ consultation nào.

### 4.8. Tìm kiến thức phù hợp cho Issue

```http
POST /api/issues/:id/match-knowledge
```

Quyền:

- Mushroom Expert
- Admin

Không cần body.

API lấy issue theo `issueId`, sau đó chạy thuật toán fuzzy matching.

Response:

```json
{
  "data": [
    {
      "knowledge_id": 12,
      "issue_type": "CONTAMINATION",
      "problem_title": "Nhiễm bề mặt trên khay",
      "solution": "Cô lập khay và cải thiện thông gió.",
      "match_score": 0.8125
    }
  ]
}
```

Các kết quả:

- chỉ là bản ghi `APPROVED` và `is_active = TRUE`
- đạt `match_score >= 0.45`
- được sắp xếp giảm dần theo `match_score`
- tối đa 10 bản ghi

## 5. API tư vấn liên quan

### Tạo tư vấn

```http
POST /api/issues/:issueId/consultations
```

Tạo consultation mới cho issue.

### Chuyên gia trả lời

```http
PATCH /api/consultations/:consultationId/respond
```

Đây là API kích hoạt tự động lấy solution từ knowledge base.

Payload:

```json
{
  "diagnosis": "Chẩn đoán của chuyên gia.",
  "solution": "Giải pháp thủ công; có thể bỏ qua nếu knowledge base có match.",
  "needsMoreInfo": false
}
```

Response trả về consultation, trong đó:

- `solution` là solution được lưu
- `knowledge_id` được gán nếu solution lấy từ knowledge base
- `status = ANSWERED` nếu không yêu cầu thêm thông tin

### Xem chi tiết tư vấn

```http
GET /api/consultations/:consultationId
```

Chi tiết consultation chứa `knowledge_id` để biết solution có đến từ knowledge base hay không.

## 6. Error phổ biến

| HTTP | Khi nào |
|---|---|
| `400` | Thiếu field bắt buộc, sai enum, sai kiểu dữ liệu |
| `403` | Sai role hoặc không được phép duyệt/deactivate |
| `404` | Không tìm thấy knowledge hoặc issue |
| `409` | Consultation không ở trạng thái có thể trả lời |

Khi không có knowledge phù hợp và không có solution thủ công:

```text
solution is required when no approved knowledge-base solution matches
```

HTTP status:

```text
400
```

## 7. Các file code liên quan

- `migrations/049_cultivation_knowledge_base.sql`
- `database.sql`
- `src/models/knowledgeBase.model.js`
- `src/services/knowledgeBase.service.js`
- `src/controllers/knowledgeBase.controller.js`
- `src/routes/knowledgeBase.routes.js`
- `src/models/diseaseManagement.model.js`
- `src/services/diseaseManagement.service.js`
- `src/routes/diseaseManagement.routes.js`

## 8. Cách triển khai

1. Chạy migration `049_cultivation_knowledge_base.sql` trên database hiện có.
2. Tạo knowledge base bằng `POST /api/knowledge-base`.
3. Admin duyệt bằng `PATCH /api/knowledge-base/:id/approve`.
4. Kiểm tra match trực tiếp bằng `POST /api/knowledge-base/match`.
   Có thể kiểm tra theo Issue đã tồn tại bằng `POST /api/issues/:id/match-knowledge`.
5. Chuyên gia trả lời tư vấn bằng `PATCH /api/consultations/:consultationId/respond`.
6. Nếu không có match, chuyên gia vẫn phải nhập `solution` thủ công.

Lưu ý:

- Knowledge mới tạo chưa thể được dùng tự động cho đến khi Admin duyệt.
- Knowledge bị deactivate không được dùng tự động.
- Cập nhật knowledge đã duyệt sẽ đưa knowledge về trạng thái chờ duyệt lại.

## 9. Hướng dẫn chạy luồng tư vấn chuyên gia mới

### 9.1. Chuẩn bị

1. Cài dependency:

```powershell
npm install
```

2. Cấu hình database và JWT trong `.env`.
3. Chạy migration:

```powershell
# Chạy migration 049 trong database đang dùng
psql -d <DATABASE_NAME> -f migrations/049_cultivation_knowledge_base.sql
```

4. Khởi động backend:

```powershell
npm run dev
```

5. Mở Swagger:

```text
http://localhost:3000/api-docs
```

6. Click **Authorize** và nhập JWT token.

Lưu ý:

- Không nhập chữ `Bearer` trong ô Swagger Authorize.
- API tạo knowledge và trả lời tư vấn cần tài khoản Expert hoặc Admin.
- API duyệt và inactive knowledge chỉ cho Admin.
- API tạo Issue và tạo consultation cần Farm Operator hoặc Admin.

### 9.2. Chạy bằng Swagger

#### Bước 1: Tạo knowledge

Gọi:

```http
POST /api/knowledge-base
```

Body:

```json
{
  "issueType": "CONTAMINATION",
  "problemTitle": "Phôi nấm bị nhiễm mốc xanh",
  "problemDescription": "Quan sát thấy các vùng màu xanh xuất hiện trên bề mặt phôi.",
  "keywords": [
    "mốc xanh",
    "nhiễm mốc",
    "phôi xanh",
    "contamination",
    "green mold"
  ],
  "diagnosis": "Có khả năng phôi bị nhiễm nấm mốc cạnh tranh.",
  "solution": "Cô lập phôi nghi nhiễm, chụp ảnh hiện trạng và báo chuyên gia.",
  "severity": "HIGH"
}
```

Ghi lại `knowledge_id` trả về.

Knowledge mới tạo có:

```text
approval_status = PENDING_REVIEW
is_active = TRUE
```

#### Bước 2: Admin duyệt knowledge

Gọi bằng tài khoản Admin:

```http
PATCH /api/knowledge-base/{knowledgeId}/approve
```

Không cần body.

Sau bước này:

```text
approval_status = APPROVED
approved_by = user_id của Admin
approved_at = thời điểm duyệt
```

#### Bước 3: Kiểm tra match trực tiếp

Gọi:

```http
POST /api/knowledge-base/match
```

Body tối giản:

```json
{
  "problemText": "Phôi bị mốc xanh"
}
```

Kết quả mong đợi:

```json
{
  "data": [
    {
      "knowledge_id": 1,
      "issue_type": "CONTAMINATION",
      "problem_title": "Phôi nấm bị nhiễm mốc xanh",
      "solution": "Cô lập phôi nghi nhiễm, chụp ảnh hiện trạng và báo chuyên gia.",
      "match_score": 0.45
    }
  ]
}
```

`match_score` có thể khác tùy nội dung knowledge, nhưng phải lớn hơn hoặc bằng `0.45`.

#### Bước 4: Tạo Issue

Gọi bằng tài khoản Farm Operator:

```http
POST /api/issues
```

Body mẫu:

```json
{
  "sessionTrayId": 1,
  "inspectionId": 1,
  "issueType": "CONTAMINATION",
  "title": "Vùng nhiễm trên phôi",
  "description": "Phôi bị mốc xanh.",
  "severity": "HIGH"
}
```

Ghi lại `issue_id`.

#### Bước 5: Tạo tư vấn

Gọi:

```http
POST /api/issues/{issueId}/consultations
```

Body:

```json
{
  "question": "Phôi bị mốc xanh, cần xử lý thế nào?"
}
```

Ghi lại `consultation_id`.

#### Bước 6: Chuyên gia trả lời

Gọi bằng tài khoản Expert:

```http
PATCH /api/consultations/{consultationId}/respond
```

Body không cần nhập `solution` nếu knowledge match:

```json
{
  "diagnosis": "Có dấu hiệu phôi bị nhiễm mốc xanh.",
  "needsMoreInfo": false
}
```

Kết quả mong đợi:

- `status = ANSWERED`
- `solution` được lấy từ knowledge base
- `knowledge_id` có giá trị

#### Bước 7: Kiểm tra consultation

Gọi:

```http
GET /api/consultations/{consultationId}
```

Kiểm tra:

```json
{
  "knowledge_id": 1,
  "solution": "Cô lập phôi nghi nhiễm, chụp ảnh hiện trạng và báo chuyên gia."
}
```

### 9.3. Test fallback nhập solution thủ công

Tạo một Issue có vấn đề không match, ví dụ:

```json
{
  "issueType": "TEMPERATURE",
  "title": "Nhiệt độ phòng tăng bất thường",
  "description": "Môi trường trồng đang quá nóng."
}
```

Sau đó gọi respond chỉ với diagnosis:

```json
{
  "diagnosis": "Nhiệt độ đang vượt mức cho phép."
}
```

API trả HTTP `400`:

```text
solution is required when no approved knowledge-base solution matches
```

Gọi lại với solution thủ công:

```json
{
  "diagnosis": "Nhiệt độ đang vượt mức cho phép.",
  "solution": "Giảm nhiệt độ phòng và kiểm tra hệ thống thông gió."
}
```

Kết quả:

- `status = ANSWERED`
- `knowledge_id = null`
- `solution` là nội dung chuyên gia nhập

### 9.4. Test inactive knowledge

Để kiểm tra knowledge không còn được dùng:

```http
PATCH /api/knowledge-base/{knowledgeId}/inactive
```

Sau đó gọi lại:

```http
POST /api/knowledge-base/match
```

Với cùng `problemText`, kết quả sẽ không còn knowledge đó.

API cũ tương đương:

```http
PATCH /api/knowledge-base/{knowledgeId}/deactivate
```

### 9.5. Chạy test tự động

Chạy test workflow:

```powershell
node --test --test-name-pattern "approved knowledge-base solution|Knowledge-base management" tests/diseaseManagement.workflow.test.js
```

Chạy test migration:

```powershell
node --test tests/knowledgeBase.migration.test.js
```

Các test xác minh:

- Exact title match.
- Keyword-only match.
- Knowledge approved mới được dùng tự động.
- Solution thủ công được dùng khi không có match.
- `knowledge_id` được lưu vào consultation.
- Create/update/approve/search/deactivate hoạt động.
