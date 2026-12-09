# API cấu hình tiến độ nuôi trồng

Tài liệu hướng dẫn xem và quản lý các cấu hình phần trăm tiến độ theo loại nấm và giai đoạn nuôi trồng.

## Thông tin chung

- Base URL mặc định khi chạy local: `http://localhost:3000/api`
- Tất cả endpoint bên dưới yêu cầu JWT của tài khoản **Admin** (`role_id = 1`).
- Gửi token trong header:

```http
Authorization: Bearer <accessToken>
Content-Type: application/json
```

- Có thể xem OpenAPI/Swagger UI tại `http://localhost:3000/api-docs`.
- Mỗi cặp `mushroomTypeId` và `stageCode` chỉ có một cấu hình.
- `progressPercent` là số nguyên từ `0` đến `100`.
- `stageCode` hợp lệ:

```text
PENDING
SPAWN_PENDING
SPAWN_RESTING
MYCELIAL_DEVELOPMENT
THERMAL_SHOCK
READY_FOR_CULTIVATION
CULTIVATING
FRUITING_INITIATION
PINNING
YOUNG_FRUITING
MATURATION
HARVEST_READY
HARVESTING
COMPLETED
```

Stage được chuẩn hóa thành chữ in hoa. Các trường trong JSON request chấp nhận cả camelCase và snake_case, ví dụ `mushroomTypeId` hoặc `mushroom_type_id`.

## 1. Xem danh sách cấu hình

```http
GET /api/cultivation-progress-configs
```

Có thể lọc theo loại nấm, stage hoặc trạng thái hoạt động:

```http
GET /api/cultivation-progress-configs?mushroomTypeId=1&stageCode=PINNING&isActive=true
```

| Query | Kiểu | Bắt buộc | Mô tả |
|---|---|---:|---|
| `mushroomTypeId` | integer | Không | ID loại nấm |
| `stageCode` | string | Không | Mã stage hợp lệ |
| `isActive` | boolean | Không | `true` hoặc `false` |

Ví dụ response:

```json
{
  "data": [
    {
      "id": "21",
      "mushroom_type_id": 1,
      "mushroom_name": "Oyster Mushroom",
      "stage_code": "PINNING",
      "progress_percent": 50,
      "is_active": true,
      "created_at": "2026-12-09T04:00:00.000Z",
      "updated_at": "2026-12-09T04:00:00.000Z"
    }
  ]
}
```

`id` có thể được database/driver trả về dưới dạng chuỗi vì cột có kiểu `BIGINT`.

## 2. Xem một cấu hình

```http
GET /api/cultivation-progress-configs/{id}
```

Ví dụ:

```http
GET /api/cultivation-progress-configs/21
```

Response có dạng `{ "data": { ... } }`. Trả về `404` nếu không tìm thấy cấu hình.

## 3. Tạo cấu hình

```http
POST /api/cultivation-progress-configs
```

Request body:

```json
{
  "mushroomTypeId": 1,
  "stageCode": "PINNING",
  "progressPercent": 55,
  "isActive": true
}
```

`mushroomTypeId` và `stageCode` là bắt buộc. Nếu bỏ `progressPercent`, giá trị mặc định là `0`; nếu bỏ `isActive`, mặc định là `true`.

Response thành công: `201 Created`.

```json
{
  "message": "Cultivation progress config created successfully",
  "data": {
    "id": "35",
    "mushroom_type_id": 1,
    "mushroom_name": "Oyster Mushroom",
    "stage_code": "PINNING",
    "progress_percent": 55,
    "is_active": true,
    "created_at": "2026-12-09T04:00:00.000Z",
    "updated_at": "2026-12-09T04:00:00.000Z"
  }
}
```

Không thể tạo cấu hình nếu loại nấm chưa tồn tại (`404`) hoặc cùng loại nấm đã có cấu hình cho stage đó (`409`).

## 4. Cập nhật cấu hình

```http
PUT /api/cultivation-progress-configs/{id}
```

Chỉ gửi các trường muốn thay đổi:

```json
{
  "progressPercent": 62,
  "isActive": true
}
```

Có thể cập nhật thêm `mushroomTypeId` hoặc `stageCode`. Hệ thống vẫn kiểm tra loại nấm tồn tại và không cho phép trùng cặp loại nấm/stage.

Response thành công: `200 OK`, với cấu hình mới trong trường `data`. Trả về `400` nếu body không có trường hợp lệ hoặc giá trị sai, `404` nếu không tìm thấy cấu hình/loại nấm, và `409` nếu cặp loại nấm/stage đã được sử dụng.

## 5. Xóa cấu hình

```http
DELETE /api/cultivation-progress-configs/{id}
```

Ví dụ:

```http
DELETE /api/cultivation-progress-configs/35
```

Response thành công: `200 OK`, gồm thông báo và cấu hình vừa xóa trong `data`. Trả về `404` nếu ID không tồn tại.

## Ví dụ gọi bằng cURL

Thay `BASE_URL` và `TOKEN` bằng địa chỉ backend và access token của Admin:

```bash
curl -X GET "$BASE_URL/api/cultivation-progress-configs?mushroomTypeId=1" \
  -H "Authorization: Bearer $TOKEN"
```

```bash
curl -X POST "$BASE_URL/api/cultivation-progress-configs" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"mushroomTypeId":1,"stageCode":"PINNING","progressPercent":55,"isActive":true}'
```

```bash
curl -X PUT "$BASE_URL/api/cultivation-progress-configs/35" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"progressPercent":62}'
```

```bash
curl -X DELETE "$BASE_URL/api/cultivation-progress-configs/35" \
  -H "Authorization: Bearer $TOKEN"
```

## Lưu ý về áp dụng cấu hình

- Cấu hình đang bật được dùng khi backend ghi **bản ghi tiến độ mới** cho stage tương ứng.
- Dữ liệu tiến độ đã ghi trước đó không được tính toán lại khi cấu hình thay đổi.
- Nếu cấu hình bị tắt hoặc không tồn tại, backend dùng phần trăm mặc định hiện có cho stage đó.
- `DELETE` chỉ xóa cấu hình; thao tác này không xóa lịch sử trong `cultivation_progress`.
- Lỗi quyền truy cập: `401` khi thiếu/sai token, `403` khi tài khoản không phải Admin.
