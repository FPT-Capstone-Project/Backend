# API tự động chụp ảnh và cấu hình thời gian chụp

Tài liệu mô tả các API dùng để cấu hình lịch tự động chụp camera, kiểm tra khay được gắn với camera, chụp thử và xem lịch sử. Tất cả URL bên dưới dùng tiền tố `/api`.

## Tổng quan API

| Method | Endpoint | Dùng để làm gì |
|---|---|---|
| `GET` | `/api/automatic-captures/configs` | Lấy danh sách camera và cấu hình lịch hiện tại |
| `GET` | `/api/automatic-captures/cameras/{cameraId}/config` | Xem cấu hình lịch của một camera |
| `PUT` | `/api/automatic-captures/cameras/{cameraId}/config` | Tạo hoặc cập nhật giờ chụp, bật/tắt lịch |
| `GET` | `/api/automatic-captures/cameras/{cameraId}/trays` | Xem các khay/session hiện được gán trên tầng của camera |
| `POST` | `/api/automatic-captures/test` | Chụp ngay để kiểm tra camera và quy trình tạo inspection |
| `GET` | `/api/automatic-captures/logs` | Tìm lịch sử chụp, có lọc và phân trang |
| `GET` | `/api/automatic-captures/logs/{logId}` | Xem chi tiết một lần chụp |
| `POST` | `/api/cameras/{cameraId}/snapshot` | Chụp và lưu ảnh để xem; không tạo inspection |

### Cách lịch tự động hoạt động

Sau khi lưu lịch với `isEnabled: true`, worker của backend tự kiểm tra lịch mỗi phút. Khi đến một giờ đã cấu hình, backend lấy frame JPEG từ Imou HLS stream chính (`streamId: 0`) bằng FFmpeg, tải ảnh lên Cloudinary và tạo inspection nguồn `AUTO` cho các khay đủ điều kiện ở tầng camera. Frontend không cần tự chạy timer hay gọi API vào từng giờ chụp. Chụp thử qua `/automatic-captures/test` dùng cùng luồng này. Máy chủ cần cài được dependency `ffmpeg-static`.

Giờ trong `captureTimes` dùng timezone của cấu hình; mặc định là `Asia/Ho_Chi_Minh`. API cấu hình hiện không nhận trường timezone. Camera phải ở trạng thái `ACTIVE` để cấu hình hoặc chụp.

## 1. Xác thực và quyền

Gửi access token trong mọi request:

```http
Authorization: Bearer <accessToken>
```

Các API `/api/automatic-captures/*` yêu cầu role Admin (`role_id = 1`) hoặc Farm Operator (`role_id = 2`). API liệt kê camera tại `/api/cameras` chỉ dành cho Admin; thường Webadmin có thể dùng `/api/automatic-captures/configs` để lấy danh sách camera kèm cấu hình lịch.

## 2. API cấu hình lịch

### Lấy cấu hình của tất cả camera

```http
GET /api/automatic-captures/configs
```

Response có dạng `{ data: [...] }`. Danh sách bao gồm camera chưa cấu hình lịch. Ví dụ:

```json
{
  "data": [
    {
      "camera_id": 3,
      "camera_code": "CAM-FLOOR-3",
      "camera_name": "Camera tầng 3",
      "status": "ACTIVE",
      "room_id": 1,
      "room_name": "Phòng trồng A",
      "floor_id": 3,
      "floor_number": 3,
      "config_id": 8,
      "capture_times": ["08:00:00", "14:30:00"],
      "timezone": "Asia/Ho_Chi_Minh",
      "is_enabled": true,
      "last_capture_at": null,
      "next_capture_at": null
    }
  ]
}
```

Nếu camera chưa có lịch, `config_id`, `capture_times`, `timezone`, `is_enabled` và các timestamp cấu hình có thể là `null`. Dùng `config_id == null` để hiện trạng thái “Chưa cấu hình”.

### Lấy cấu hình một camera

```http
GET /api/automatic-captures/cameras/{cameraId}/config
```

Response là `{ data: <camera config> }`. Trả `409` nếu camera không ACTIVE.

### Tạo/cập nhật lịch

```http
PUT /api/automatic-captures/cameras/{cameraId}/config
Content-Type: application/json
```

Body:

```json
{
  "captureTimes": ["08:00", "14:30"],
  "isEnabled": true
}
```

- `captureTimes`: danh sách giờ dạng `HH:mm`, không rỗng, không được trùng.
- `isEnabled`: bật/tắt lịch. Khi tắt, vẫn gửi `captureTimes` hợp lệ.
- Backend lưu giờ theo timezone của cấu hình; mặc định là `Asia/Ho_Chi_Minh`. Request này không cho thay đổi timezone.
- Response `200`: `{ message, data }`.
- Chỉ cấu hình được camera đang ACTIVE; camera không ACTIVE trả `409`.
- Không có API xóa cấu hình; dùng `isEnabled: false` để tạm ngừng.

Ví dụ với Axios nếu `baseURL` đã kết thúc bằng `/api`:

```js
await api.put(`/automatic-captures/cameras/${cameraId}/config`, {
  captureTimes: ["08:00", "14:30"],
  isEnabled: true,
});
```

Ví dụ dùng `curl`:

```bash
curl -X PUT "http://localhost:3000/api/automatic-captures/cameras/3/config" \
  -H "Authorization: Bearer <accessToken>" \
  -H "Content-Type: application/json" \
  -d "{\"captureTimes\":[\"08:00\",\"14:30\"],\"isEnabled\":true}"
```

Worker backend kiểm tra lịch mỗi phút. FE chỉ cần lưu cấu hình; không cần tự chạy timer hay gọi API tại mỗi giờ chụp.

## 3. Xem khay gắn với camera

```http
GET /api/automatic-captures/cameras/{cameraId}/trays
```

Response:

```json
{
  "data": {
    "cameraId": 3,
    "floorId": 3,
    "trays": [
      {
        "tray_id": 21,
        "tray_code": "F3-TRAY-01",
        "tray_status": "OCCUPIED",
        "session_tray_id": 41,
        "session_id": 12,
        "session_status": "CULTIVATING",
        "harvest_status": "NOT_READY"
      }
    ]
  }
}
```

`trays` có thể rỗng nếu camera chưa gắn tầng hoặc tầng chưa có khay đang được gán vào session.

## 4. Chụp thử ngay

Nút “Chụp thử” gọi API này:

```http
POST /api/automatic-captures/test
Content-Type: application/json
```

```json
{
  "cameraId": 3
}
```

API chụp một ảnh, upload lên Cloudinary, tạo capture log và tạo inspection `AUTO` cho các khay đủ điều kiện trên tầng camera. Ảnh đó được gắn vào inspection của từng khay.

Response `200`:

```json
{
  "success": true,
  "message": "Test camera capture successfully",
  "data": {
    "logId": 52,
    "cameraId": 3,
    "floorId": 3,
    "imageUrl": "https://res.cloudinary.com/example/image/upload/camera-snapshots/capture.jpg",
    "capturedAt": "2026-11-30T08:00:00.000Z",
    "totalTrays": 2,
    "successTrays": 2,
    "failedTrays": 0,
    "status": "SUCCESS",
    "trays": [
      {
        "trayId": 21,
        "sessionTrayId": 41,
        "inspectionId": 91,
        "status": "SUCCESS"
      }
    ]
  }
}
```

`status` có thể là `SUCCESS`, `PARTIAL_SUCCESS` hoặc `FAILED`. Nếu một số inspection không tạo được, request vẫn có thể trả `200` nhưng `success` là `false`; FE cần kiểm tra `data.status`, `successTrays`, `failedTrays` và `trays`, không chỉ dựa vào HTTP status.

Nếu chụp/upload ảnh thất bại, API trả lỗi HTTP (thường `502`) nhưng backend vẫn ghi capture log thất bại. Nên refresh lịch sử sau khi thao tác.

### Snapshot chỉ để xem ảnh (tùy chọn)

Nếu UI cần nút xem/chụp ảnh mà **không tạo inspection**, dùng:

```http
POST /api/cameras/{cameraId}/snapshot
```

API này trả `201` với `{ data: { cameraId, cameraName, channelId, snapshotUrl, capturedAt } }`. Nó vẫn dùng API snapshot riêng của Imou, không tạo automatic capture log hay inspection. Muốn xem/chụp theo cùng luồng HD stream của lịch tự động, dùng `/api/automatic-captures/test`.

## 5. Lịch sử chụp

### Danh sách log

```http
GET /api/automatic-captures/logs?page=1&pageSize=20
GET /api/automatic-captures/logs?cameraId=3&status=FAILED&page=1&pageSize=20
```

Filter hỗ trợ:

- `cameraId`
- `status`: `PROCESSING`, `SUCCESS`, `PARTIAL_SUCCESS`, `FAILED`
- `page` (mặc định `1`)
- `pageSize` (mặc định `20`, tối đa `100`)

Response:

```json
{
  "data": [
    {
      "log_id": 52,
      "camera_id": 3,
      "camera_name": "Camera tầng 3",
      "scheduled_at": "2026-11-30T08:00:00.000Z",
      "captured_at": "2026-11-30T08:00:02.000Z",
      "status": "PARTIAL_SUCCESS",
      "image_url": "https://res.cloudinary.com/example/image/upload/camera-snapshots/capture.jpg",
      "total_trays": 2,
      "success_trays": 1,
      "failed_trays": 1,
      "error_message": "Failed to create inspection for session tray 42"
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

### Chi tiết một log

```http
GET /api/automatic-captures/logs/{logId}
```

Response là `{ data: <capture log> }`. Có thể dùng `image_url` để mở ảnh Cloudinary và hiển thị `error_message` khi trạng thái là `FAILED` hoặc `PARTIAL_SUCCESS`.

`last_capture_at` và `next_capture_at` có thể là `null`; dùng danh sách capture logs làm nguồn chính để hiển thị kết quả chạy lịch.

## 6. Gợi ý bố cục Webadmin

1. **Danh sách camera:** gọi `GET /automatic-captures/configs`; hiện tên, phòng/tầng, trạng thái camera, giờ chụp và bật/tắt lịch.
2. **Cấu hình lịch:** modal/form chỉnh `captureTimes` và `isEnabled`; validate giờ `HH:mm`, loại bỏ giờ trùng, gọi `PUT`.
3. **Chụp thử:** gọi `POST /automatic-captures/test`; disable nút trong lúc chờ, sau đó thông báo kết quả theo `data.status` và tải lại lịch sử.
4. **Lịch sử:** gọi `GET /automatic-captures/logs`, hỗ trợ lọc camera/trạng thái và phân trang; trang chi tiết gọi `GET /logs/{logId}`.
5. **Ảnh:** hiển thị link/preview từ `image_url`; nếu URL rỗng thì hiện trạng thái lỗi thay vì ảnh trống.

## 7. Xử lý lỗi

Lỗi API thường có body `{ "message": "..." }`. FE nên xử lý:

- `400`: payload, giờ hoặc query không hợp lệ.
- `401`: access token thiếu/hết hạn; chuyển luồng đăng nhập phù hợp.
- `403`: user không có role được phép.
- `404`: không tìm thấy camera/log.
- `409`: camera không ACTIVE hoặc xung đột trạng thái.
- `502` / `503`: lỗi kết nối camera Imou, tải snapshot, Cloudinary hoặc cấu hình tích hợp phía backend.

Backend phải được cấu hình `AUTO_CAPTURE_INSPECTED_BY_USER_ID` bằng một `user_id` hợp lệ để các inspection tự động thỏa mãn cột `inspected_by`; đây là cấu hình server, FE không gửi trường này.
