# Camera health, gán tầng và reset khay tầng

Tài liệu này mô tả các API mới được bổ sung để:

- Kiểm tra camera có hoạt động thực tế hay không.
- Gán hoặc gỡ camera khỏi một tầng.
- Xóa toàn bộ khay và vị trí khay của một tầng để tạo lại lưới mới.

Tất cả URL bên dưới dùng tiền tố `/api`.

## 1. Kiểm tra camera thực tế

### API

```http
GET /api/cameras/{cameraId}/health?channelId=0
```

API yêu cầu JWT. `channelId` là channel Imou, mặc định là `0`.

### Cách hoạt động

Backend gọi Imou để lấy snapshot thực tế của camera:

- Nếu camera phản hồi thành công:
  - `online` là `true`.
  - Trạng thái database được cập nhật thành `ACTIVE`.
- Nếu Imou trả lỗi `502`:
  - `online` là `false`.
  - Trạng thái database được cập nhật thành `OFFLINE`.
- Nếu camera đang `INACTIVE`:
  - Không gọi Imou.
  - Trả `online: false` và giữ trạng thái `INACTIVE`.
- Nếu chưa cấu hình Imou:
  - Trả lỗi `503`.
  - Không đổi trạng thái camera.

### Response mẫu

```json
{
  "data": {
    "cameraId": 1,
    "cameraName": "Camera tầng 1",
    "channelId": "0",
    "online": false,
    "status": "OFFLINE",
    "checkedAt": "2026-12-13T13:19:07.783Z",
    "reason": "Imou cloud rejected the request"
  }
}
```

`ACTIVE` trong database chỉ là trạng thái cấu hình. API health dùng phản hồi
snapshot thật từ Imou để xác định camera đang hoạt động hay không.

## 2. Gán camera vào tầng

### API

```http
PUT /api/cameras/{cameraId}
```

API chỉ dành cho Admin.

Gán camera vào tầng:

```json
{
  "floorId": 4
}
```

Gỡ camera khỏi tầng:

```json
{
  "floorId": null
}
```

Có thể gửi cùng `roomId` nếu muốn đổi phòng:

```json
{
  "roomId": 2,
  "floorId": 4
}
```

### Quy tắc

- `floorId` phải là số nguyên dương hoặc `null`.
- Tầng phải tồn tại.
- Tầng phải thuộc cùng phòng với camera.
- Nếu chỉ gửi `floorId`, backend lấy phòng hiện tại của camera để kiểm tra.
- Nếu gửi cả `roomId` và `floorId`, backend kiểm tra tầng thuộc `roomId` đó.
- `floorId: null` gỡ camera khỏi tầng.
- Camera trả về thêm trường `floor_id`.

Các lỗi thường gặp:

- `404`: không tìm thấy camera, phòng hoặc tầng.
- `400`: tầng không thuộc phòng của camera.
- `409`: `cameraCode` bị trùng.

## 3. Reset khay và vị trí của một tầng

### API

```http
DELETE /api/iot/floors/{floorId}/trays/reset
```

API yêu cầu JWT và quyền `iot.automation.manage`.

### Cách hoạt động

API reset:

- Xóa tất cả khay thuộc tầng.
- Xóa tất cả vị trí khay thuộc tầng.
- Giữ nguyên tầng.
- Giữ nguyên phòng.
- Giữ nguyên cấu hình tầng, master và node.

Response mẫu:

```json
{
  "data": {
    "floor_id": 1,
    "deleted_tray_count": 6,
    "deleted_position_count": 6
  }
}
```

### Điều kiện

- Tầng phải tồn tại.
- Tầng phải dừng AUTO và hoàn tất xác nhận `OFF`.
- Không được reset nếu có khay đang `OCCUPIED`.
- Không được reset nếu khay đang được dữ liệu trồng hoặc dữ liệu khác tham chiếu.
- Các thao tác xóa khay và vị trí nằm trong cùng transaction.
- Nếu có lỗi, toàn bộ reset sẽ rollback.

### Luồng tạo lại lưới

Sau khi reset:

1. Cập nhật kích thước tầng:

```http
PUT /api/iot/floors/{floorId}
```

```json
{
  "room_id": 1,
  "floor_number": 1,
  "floor_name": "Tầng 1",
  "master_id": 1,
  "node_address": 1,
  "misting_ssr_channel": 1,
  "status": "ACTIVE",
  "total_rows": 2,
  "total_columns": 3
}
```

2. Tạo lại vị trí và khay:

```http
POST /api/iot/floors/{floorId}/trays/generate
```

Với `2 hàng × 3 cột`, API này tạo 6 vị trí và 6 khay.

## 4. Khác biệt với API xóa khay cũ

API:

```http
DELETE /api/iot/floors/{floorId}/trays
```

chỉ xóa khay và giữ lại vị trí. API này phù hợp khi muốn tạo lại khay thiếu
cho cùng một lưới.

API mới:

```http
DELETE /api/iot/floors/{floorId}/trays/reset
```

xóa cả khay và vị trí. Dùng API này khi cần đổi kích thước hoặc tạo lại toàn
bộ lưới khay của tầng.
