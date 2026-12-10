# Capstone Backend

Backend API được xây dựng bằng Node.js, Express và PostgreSQL. Project hiện có nền tảng xác thực người dùng bằng JWT, mã hóa password bằng bcrypt, Swagger UI và cấu trúc module để tiếp tục phát triển các API khác.

## Phiên nuôi trồng của khách hàng

`GET /api/customer/sessions?page=1&pageSize=20&status=ALL` yêu cầu JWT Customer và chỉ trả các phiên thuộc đơn hàng của tài khoản đó, cùng danh sách khay và thông tin phân trang. Bộ lọc `status` gồm `ALL` (mặc định, bao gồm phiên đã hủy), `GROWING` (chưa hoàn thành và chưa hủy), `COMPLETED` (hoàn thành); lọc được áp dụng trước phân trang. Khay đang gán có trạng thái, phòng, tầng và vị trí hàng/cột nếu đã được cấu hình. Khay đã trả vẫn xuất hiện nhưng không trả vị trí hay trạng thái hiện tại vì khay có thể đã được chuyển hoặc sử dụng lại; hệ thống không lưu vị trí lịch sử của lần gán.

## Thanh toán PayOS

Ứng dụng mobile tạo hoặc lấy lại payment link bằng `POST /api/payments/orders/{orderId}/payos`, sau đó mở `checkoutUrl` trong response để khách thanh toán. Sau khi mở trang thanh toán, ứng dụng poll `GET /api/payments/orders/{orderId}/status` cho đến khi `paymentStatus` là `PAID`. Không dùng redirect về `PAYOS_RETURN_URL` làm bằng chứng thanh toán thành công; trạng thái từ API mới là nguồn xác nhận.

PayOS gọi `POST /api/payments/payos/webhook` để cập nhật thanh toán. URL webhook phải là HTTPS public và cần được đăng ký bằng script `npm run payos:confirm-webhook`; app mobile không gọi endpoint webhook này trực tiếp.

## Cấu hình số phôi mỗi khay

Admin (role 1) có thể xem/cập nhật cấu hình áp dụng chung cho tất cả khay:

- `GET /api/tray-spawn-config` — xem `spawn_count_per_tray` hiện tại.
- `PUT /api/tray-spawn-config` — cập nhật với body `{"spawnCountPerTray": 3}`; giá trị phải là số nguyên dương.

Mặc định là 2 phôi/khay. Reservation lưu lại cấu hình tại thời điểm tạo, nên thay đổi mới chỉ áp dụng cho đơn tạo sau đó và không làm đổi số phôi của reservation/session hiện có. Trên database hiện có, chạy `migrations/048_tray_spawn_configs.sql` trước khi deploy code mới.

## Socket.IO

Backend dùng Socket.IO trên cùng HTTP server với REST API. Client gửi access token hiện tại trong handshake; server kiểm tra JWT và trạng thái tài khoản trong database, sau đó tự đưa client vào room riêng `user:{userId}`. Client không được tự chọn room.

```js
import { io } from 'socket.io-client';

const socket = io(API_URL, {
  auth: { token: accessToken },
});
```

Server có thể phát event riêng cho user bằng `emitToUser(userId, event, payload)` từ `src/socket`. REST vẫn là nguồn tải dữ liệu ban đầu và fallback khi socket mất kết nối.

Client yêu cầu tham gia resource room bằng `socket.emit('room:join', { type, id }, callback)` và rời bằng `room:leave`. Chỉ chấp nhận `room`, `session`, `issue` và `consultation`; backend tự tạo tên room, không nhận room name trực tiếp. Admin và Farm Operator được kiểm tra resource theo role hiện tại. Customer chỉ được vào session/issue/consultation thuộc đơn của mình và room vật lý khi đang có khay active trong đó. Expert chỉ được vào issue có consultation giao cho mình và consultation được giao trực tiếp. `user:{userId}`, `admin` và `expert` được gán tự động theo tài khoản; không thể tự join room role khác. Event gửi vào `consultation:{id}` chỉ dành cho participant được phép, không gửi nội dung tư vấn riêng vào room role `expert`.

Socket.IO tự reconnect ở client; sau mỗi lần `connect`, frontend phải yêu cầu join lại các resource room đang cần và đồng bộ state qua REST. Backend theo dõi số socket đang mở theo user; chỉ Admin nhận `user:presence.snapshot` và `user:presence.updated` (lần kết nối đầu/cuối của user). Presence và room adapter hiện chỉ dùng bộ nhớ của một backend process. Các business event được phát sau khi database write thành công; event là best-effort, không phải hàng đợi bền vững. Checklist event/room/lifecycle xem tại [socket event catalog](./docs/socket-event-catalog.md).

### Notification realtime

Notification được gửi qua API cập nhật phiên trồng sẽ phát `notification:new` vào room riêng `user:{userId}` của người nhận sau khi lưu thành công. Payload chỉ có `notification_id`, không phát tiêu đề hay nội dung. Client có thể nghe event để làm mới danh sách và unread count qua REST:

```js
socket.on('notification:new', () => {
  refreshNotifications();
});
```

Event là best-effort; REST vẫn là nguồn dữ liệu chính, bao gồm khi client kết nối lại.

### Payment realtime

Khi trạng thái đơn được cập nhật sau luồng PayOS, backend phát `payment:status.updated` vào room riêng của chủ đơn. Payload chỉ gồm `orderId`, `orderStatus` và `paymentStatus`; client nên tải lại trạng thái đơn qua REST thay vì coi socket là nguồn thanh toán chính. Webhook PayOS vẫn là nguồn xác nhận thanh toán.

```js
socket.on('payment:status.updated', ({ orderId }) => {
  refreshOrderPaymentStatus(orderId);
});
```

### Cultivation realtime

Sau khi thay đổi phiên trồng, thu hoạch hoặc inspection được lưu thành công, backend phát `cultivation:session.updated` vào `session:{sessionId}`. Sự kiện bao gồm daily tray inspection, ảnh inspection, inspection tự động từ camera và spawn inspection; payload chỉ chứa mã inspection, loại thay đổi và một số trường trạng thái được cho phép, không phát ghi chú/nội dung inspection hoặc URL ảnh. Client phải tham gia room qua `room:join` với `{ type: 'session', id: sessionId }`; quyền truy cập được xác thực ở backend như trên.

Payload chỉ chứa thông tin trạng thái để báo UI cần đồng bộ lại, không chứa ghi chú, nội dung kiểm tra hay thông tin khách hàng:

```json
{
  "sessionId": 12,
  "changeType": "GROWTH_UPDATED",
  "occurredAt": "2026-10-25T10:00:00.000Z",
  "status": "CULTIVATING",
  "harvestStatus": "NOT_READY",
  "growthStage": "PINNING",
  "progressPercent": 42,
  "harvestReady": false,
  "expectedHarvestDate": "2026-11-30"
}
```

Với inspection, `changeType` có thể là `TRAY_INSPECTION_RECORDED`, `TRAY_INSPECTION_UPDATED`, `TRAY_INSPECTION_IMAGE_ADDED`, `SPAWN_INSPECTION_RECORDED`, `SPAWN_INSPECTION_UPDATED`, `SPAWN_INSPECTION_IMAGE_ADDED` hoặc `SPAWN_REPLACEMENT_ISSUED`. Payload có thể bao gồm `inspectionId`; tray inspection còn có `inspectionSource: "MANUAL"` hoặc `"AUTO"`.

`status`, `harvestStatus`, `growthStage`, `progressPercent`, `harvestReady`, `growthSynchronized`, `inspectionId`, `inspectionSource`, `assignedTrayCount`, `matchingTrays` và `expectedHarvestDate` là các trường tùy chọn theo loại thay đổi. Hãy dùng REST API hiện có để tải nội dung inspection, ảnh và dữ liệu chi tiết hoặc làm mới giao diện sau khi nhận event; Socket.IO chỉ là thông báo realtime best-effort, không thay thế REST.

### IoT/MQTT realtime

Khi `MQTT_HOST` được cấu hình, bản tin sensor, trạng thái master và trạng thái SSR được lưu Database trước rồi mới phát vào `room:{roomId}` tương ứng với room đã gán cho master. Client phải join room qua `room:join`; backend giữ nguyên kiểm tra quyền hiện tại. Các event là `iot:sensor.updated`, `iot:master.status.updated` và `iot:ssr.state.updated`. Payload có `receivedAt` và `retained`; SSR state là trạng thái thiết bị báo về, không xác nhận thiết bị vật lý đã hoạt động. REST vẫn là nguồn dữ liệu chính. Cấu hình broker xem tại [socket environment guide](./docs/socket-environment.md), event/payload xem tại [event catalog](./docs/socket-event-catalog.md).

## 1. Công nghệ sử dụng

- Node.js
- Express 5
- Socket.IO
- PostgreSQL
- `pg` để kết nối PostgreSQL
- `bcryptjs` để hash và kiểm tra password
- `jsonwebtoken` để tạo và xác thực JWT
- `dotenv` để đọc biến môi trường
- `swagger-jsdoc` và `swagger-ui-express` để tạo Swagger UI
- `nodemon` cho môi trường development

## 2. Cấu trúc thư mục

```text
Backend/
├── src/
│   ├── config/
│   │   ├── db.js              # PostgreSQL connection pool
│   │   ├── env.js             # Đọc và kiểm tra biến môi trường
│   │   └── swagger.js         # OpenAPI metadata và schema dùng chung
│   ├── controllers/
│   │   └── auth.controller.js # Nhận request và trả response
│   ├── middlewares/
│   │   └── auth.middleware.js # Authentication và authorization
│   ├── models/
│   │   ├── user.model.js      # Query bảng users
│   │   └── refreshToken.model.js # Lưu, xoay vòng và thu hồi refresh token
│   ├── routes/
│   │   ├── auth.routes.js     # Register, login, current user
│   │   ├── root.routes.js     # Nơi đăng ký các module route
│   │   ├── swagger.routes.js  # Swagger UI và OpenAPI JSON
│   │   └── user.routes.js     # User routes
│   ├── services/
│   │   └── auth.service.js    # Nghiệp vụ auth, bcrypt và JWT
│   ├── utils/
│   │   └── app-error.js       # Custom operational error
│   ├── app.js                 # Khởi tạo Express app
│   └── server.js              # Load env và start HTTP server
├── .env.example
├── .gitignore
├── package.json
└── package-lock.json
```

## 3. Yêu cầu môi trường

Đảm bảo máy đã cài:

- Node.js 18 trở lên
- npm
- PostgreSQL local hoặc một PostgreSQL cloud như Supabase

Kiểm tra phiên bản:

```bash
node --version
npm --version
```

## 4. Cài đặt project

Mở terminal tại thư mục `Backend`:

```bash
npm install
```

Trên Windows, nếu PowerShell chặn lệnh `npm`, có thể dùng:

```powershell
npm.cmd install
```

## 5. Cấu hình file `.env`

Tạo file `.env` từ file mẫu:

PowerShell:

```powershell
Copy-Item .env.example .env
```

CMD:

```cmd
copy .env.example .env
```

Sau đó mở `.env` và cập nhật các giá trị:

```env
NODE_ENV=development
PORT=3000
SERVER_URL=http://localhost:3000
CORS_ORIGINS=*

# Dùng DATABASE_URL cho Supabase hoặc PostgreSQL cloud
DATABASE_URL=postgresql://postgres:your-password@your-host:5432/postgres

# Chỉ dùng các biến DB_* nếu không cấu hình DATABASE_URL
DB_HOST=localhost
DB_PORT=5432
DB_NAME=capstone
DB_USER=postgres
DB_PASSWORD=your-postgres-password

JWT_SECRET=replace-with-a-long-random-secret
ACCESS_TOKEN_EXPIRES_IN=15m
REFRESH_TOKEN_EXPIRES_DAYS=30

# PayOS
PAYOS_CLIENT_ID=your-payos-client-id
PAYOS_API_KEY=your-payos-api-key
PAYOS_CHECKSUM_KEY=your-payos-checksum-key
PAYOS_RETURN_URL=https://your-app.example/payment/return
PAYOS_CANCEL_URL=https://your-app.example/payment/cancel
PAYOS_PAYMENT_EXPIRE_MINUTES=15
PAYOS_WEBHOOK_URL=https://your-api.example/api/payments/payos/webhook
```

`CORS_ORIGINS=*` cho phép mọi origin trong development để thuận tiện khi FE chạy local trên bất kỳ cổng nào. Khi deploy production, hãy đặt `CORS_ORIGINS` thành danh sách domain FE cụ thể, phân tách bằng dấu phẩy, ví dụ `https://your-frontend.example.com`. Origin phải gồm scheme và port nếu có, không thêm path hoặc dấu `/` cuối. Production không cho phép origin nào nếu chưa cấu hình biến này.

### Kết nối Supabase

Có thể dùng connection string PostgreSQL do Supabase cung cấp:

```env
DATABASE_URL=postgresql://postgres:<password>@<host>:5432/postgres
```

Khi có `DATABASE_URL`, ứng dụng sẽ ưu tiên connection string này và bật SSL cho PostgreSQL pool. Không commit file `.env` lên Git. Chỉ commit `.env.example` không chứa password thật.

Nếu password database có ký tự đặc biệt như `@`, `:`, `/`, `#` hoặc khoảng trắng, cần URL-encode password trước khi đưa vào `DATABASE_URL`.

### Lấy link video live từ camera Imou

API `GET /api/cameras/{cameraId}/live-stream` gọi Imou Open Platform và trả về URL HLS tạm thời. Các API xem/bắt đầu luồng và lấy KitToken yêu cầu JWT hợp lệ nhưng cho phép mọi role đã đăng nhập. Trường `cameras.camera_code` phải chứa đúng device ID đã bind trong tài khoản Imou Open Platform.

API bind và trả về `streamId: 0` mặc định. Có thể chọn `streamId=1` trong query nếu cần; nếu Imou không cung cấp stream được yêu cầu, API trả lỗi thay vì tự chuyển sang stream ID khác. Response gồm `stream` (luồng đã chọn để tương thích) và `streams` (danh sách các luồng 0/1 mà Imou cung cấp).

Cấu hình `IMOU_APP_ID` và `IMOU_APP_SECRET` trong environment của Render (không gửi các giá trị này trong chat hoặc commit vào Git). Nếu ứng dụng Imou được cấp region riêng, đặt thêm `IMOU_REGION` theo mã region từ Imou; để trống nếu dùng endpoint mặc định. Sau đó deploy lại backend.

Ví dụ:

```http
GET /api/cameras/1/live-stream?channelId=0&streamId=0
Authorization: Bearer <JWT>
```

Response có dạng:

```json
{
  "data": {
    "cameraId": 1,
    "cameraName": "Camera 1",
    "channelId": "0",
    "stream": {
      "url": "https://...",
      "protocol": "hls",
      "streamId": 0
    },
    "streams": [
      { "url": "https://...", "protocol": "hls", "streamId": 0 },
      { "url": "https://...", "protocol": "hls", "streamId": 1 }
    ]
  }
}
```

URL do Imou cấp có thể hết hạn; frontend nên gọi API lại khi URL không còn xem được và không lưu link lâu dài.

#### Dùng ImouPlayer trên frontend

ImouPlayer cần `KitToken`, không dùng URL HLS hoặc Open Platform `accessToken` trực tiếp. Frontend gọi endpoint dưới đây để backend lấy KitToken giới hạn cho quyền xem live; `IMOU_APP_SECRET` và Open Platform access token không được gửi xuống trình duyệt:

```http
GET /api/cameras/1/imou-player-token?channelId=0&streamId=0
Authorization: Bearer <JWT>
```

Response:

```json
{
  "data": {
    "cameraId": 1,
    "cameraName": "Camera 1",
    "deviceId": "<Imou device ID>",
    "channelId": "0",
    "streamId": 0,
    "type": 1,
    "kitToken": "<temporary KitToken>"
  }
}
```

Khi khởi tạo ImouPlayer, frontend dùng `kitToken` làm giá trị của cấu hình player `token`, cùng `deviceId`, `channelId`, `type` và `streamId`. KitToken có thể hết hạn; frontend nên xin token mới khi ImouPlayer báo lỗi xác thực hoặc khi bắt đầu phiên xem mới.

Quản lý danh sách và dừng các phiên live đang tồn tại trên tài khoản Imou vẫn chỉ dành cho admin (JWT admin):

```http
GET /api/cameras/live-streams?start=1&limit=20
```

API dùng Imou `liveList`; mỗi mục trả `liveToken`, `deviceId`, `channelId`, trạng thái và URL stream. Endpoint chỉ cho admin truy cập vì `liveToken` được dùng để dừng phiên:

```http
POST /api/cameras/live-streams/stop
Content-Type: application/json

{
  "liveToken": "<liveToken from list>"
}
```

Để bắt đầu/lấy luồng từ camera đã đăng ký, dùng `POST /api/cameras/{cameraId}/live-stream?channelId=0`. `GET` cũ vẫn được giữ tương thích. Có thể dừng phiên của camera đã đăng ký bằng `POST /api/cameras/{cameraId}/live-stream/stop?channelId=0`.

### Chụp ảnh camera và lưu lên Cloudinary

`POST /api/cameras/{cameraId}/snapshot?channelId=0` yêu cầu JWT hợp lệ. Backend yêu cầu Imou chụp ảnh từ camera đang ACTIVE, tải ảnh (tối đa 10 MB) về backend rồi upload lên Cloudinary và trả `snapshotUrl`. Cần cấu hình `IMOU_APP_ID`, `IMOU_APP_SECRET` và `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. Ảnh nằm trong Cloudinary Media Library, thư mục `camera-snapshots`; endpoint hiện không lưu bản ghi lịch sử vào database.

```powershell
curl.exe -X POST "http://localhost:3000/api/cameras/1/snapshot?channelId=0" `
  -H "Authorization: Bearer <JWT>"
```

Mở `snapshotUrl` trong response bằng trình duyệt để xem ảnh hoặc tải ảnh về máy. Nếu Cloudinary upload thất bại, response trả lỗi `502`; chi tiết lỗi an toàn cũng xuất hiện trong log backend.

### Quản lý camera

Các API CRUD camera yêu cầu JWT của admin (role 1):

| Method | Endpoint | Chức năng |
|---|---|---|
| `GET` | `/api/cameras?roomId=1&status=ACTIVE` | Danh sách camera, có thể lọc theo phòng/trạng thái |
| `GET` | `/api/cameras/{cameraId}` | Chi tiết camera |
| `POST` | `/api/cameras` | Tạo camera |
| `PUT` | `/api/cameras/{cameraId}` | Cập nhật một phần thông tin |
| `DELETE` | `/api/cameras/{cameraId}` | Xóa camera |

Ví dụ tạo camera; `cameraCode` là device ID Imou, không phải mã tự đặt:

```json
{
  "roomId": 1,
  "cameraCode": "DEVICE_ID_FROM_IMOU",
  "cameraName": "Camera phòng trồng",
  "status": "ACTIVE"
}
```

`status` nhận `ACTIVE`, `INACTIVE` hoặc `OFFLINE`. `streamUrl` là trường tùy chọn tương thích với schema camera hiện tại; API lấy live Imou dùng `cameraCode` và Imou Cloud.

### Gửi OTP bằng SMTP

Các API OTP gửi email qua SMTP. Cấu hình các biến sau trong `.env` local và Environment của dịch vụ deploy:

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=sender@gmail.com
SMTP_PASSWORD=your-smtp-app-password
SMTP_FROM=sender@gmail.com
```

Port `587` dùng STARTTLS; port `465` dùng TLS trực tiếp. Với Gmail, bật xác minh 2 bước và dùng App Password làm `SMTP_PASSWORD` (không dùng mật khẩu đăng nhập thông thường). `SMTP_FROM` nên là địa chỉ được phép gửi bởi tài khoản SMTP. Giữ thông tin SMTP trong `.env`/secret environment, không commit hoặc chia sẻ công khai.

Email OTP dùng giao diện HTML tương thích với email client, nhận diện SmartMush bằng tông xanh lá. Tiêu đề và nội dung được điều chỉnh riêng cho xác thực đăng ký, đặt lại mật khẩu và xác nhận đổi mật khẩu.

## 6. Chuẩn bị database

Ứng dụng không chạy migration tự động khi khởi động. Với database hiện có, không chạy lại `database.sql`. Các API WF-06 được điều chỉnh để dùng các bảng, cột và trạng thái trong database đã cung cấp; không cần migration 016 cho các API này. Migration 016 dành cho schema WF-06 mới hơn và thay đổi constraint trạng thái issue, vì vậy không áp dụng migration đó lên database đang dùng schema cũ này.

Migration `044_remove_cultivation_protocols.sql` gỡ hai bảng giao thức canh tác và khóa ngoại cùng cột liên kết trong phiên trồng trên database hiện có. Schema trong `database.sql` đã bao gồm thay đổi này.

### WF-06 — Mushroom disease diagnosis and treatment

Các endpoint WF-06 tương thích với schema hiện có: issue dùng các trạng thái `OPEN`, `WAITING_EXPERT`, `IN_PROGRESS`, `MONITORING`, `RESOLVED`; consultation dùng `PENDING`, `IN_PROGRESS`, `ANSWERED`, `CLOSED`. Sau khi chuyên gia yêu cầu bổ sung, consultation trở về `PENDING`, FO bổ sung thông tin rồi consultation trở lại `IN_PROGRESS`. `MONITORING` là trạng thái FO đã ghi kết quả xử lý và chờ chuyên gia; expert được phân công có thể chuyển issue sang `RESOLVED`.

Farm Operator tạo issue qua `POST /api/issues` với đúng một nguồn: `sessionTrayId` (kèm `inspectionId` tùy chọn) hoặc `spawnInspectionId`. Backend kiểm tra session đã thanh toán và nguồn inspection hợp lệ. Giai đoạn cùng snapshot sensor được trả trong phản hồi tạo issue, không lưu vào các cột mới. Ảnh issue dùng chung bảng ảnh inspection hiện có: `POST /api/issues/:issueId/media` chỉ nhận ảnh và issue phải liên kết với inspection.

Consultation dùng `POST /api/issues/:issueId/consultations`; chuyên gia xem `GET /api/consultations`, nhận/phân công bằng `PATCH /api/consultations/:consultationId/assign`, phản hồi bằng `PATCH /api/consultations/:consultationId/respond`, rồi đóng bằng `PATCH /api/consultations/:consultationId/close`. Do schema hiện tại chưa có bảng message riêng, nội dung FO bổ sung qua `POST /api/consultations/:consultationId/messages` được nối vào `expert_consultations.question` và hiển thị trong lịch sử timeline. Admin có thể chỉ định chuyên gia qua `expertId`; expert tự nhận yêu cầu. Role expert được nhận diện theo tên role có chứa `expert`.

Farm Operator ghi lần xử lý ở `POST /api/consultations/:consultationId/treatments`, xem lịch sử qua GET cùng endpoint và upload ảnh/video ở `POST /api/treatments/:treatmentLogId/media` (`mediaStage`: `BEFORE`, `DURING`, `AFTER`). Database chỉ lưu URL media; khi xóa, backend lấy public ID từ URL Cloudinary. Chỉ người tạo treatment hoặc admin được xóa media trước khi issue chuyển sang `MONITORING` hoặc `RESOLVED`. Sau khi ghi kết quả, chuyển issue sang `MONITORING` bằng `PATCH /api/issues/:issueId/status`; chuyên gia được phân công xem xét và giải quyết qua `PATCH /api/issues/:issueId/resolve`.

Customer xem issue theo session ở `GET /api/customer/sessions/:sessionId/issues`, chi tiết ở `GET /api/customer/issues/:issueId` và timeline ở `GET /api/customer/issues/:issueId/timeline`. Backend xác thực quyền sở hữu session qua order trước khi trả dữ liệu. File media tối đa 25 MB và được lưu trên Cloudinary.

Bảng `users` cần tồn tại trước khi gọi API đăng ký. Bảng `users` có foreign key tới bảng `roles`, vì vậy bảng `roles` và role tương ứng cũng phải tồn tại trước.

Ví dụ cấu trúc bảng `users`:

```sql
CREATE TABLE users (
    user_id SERIAL PRIMARY KEY,
    role_id INT NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name VARCHAR(150) NOT NULL,
    phone VARCHAR(20),
    address TEXT,
    status VARCHAR(30) NOT NULL DEFAULT 'ACTIVE',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_users_role
        FOREIGN KEY (role_id)
        REFERENCES roles(role_id)
        ON DELETE RESTRICT
);
```

Kiểm tra database connection bằng query:

```bash
node -e "const pool=require('./src/config/db'); pool.query('SELECT current_database(), current_user').then(result=>{console.log(result.rows); return pool.end();}).catch(error=>{console.error(error.message); pool.end(()=>process.exit(1));});"
```

## 7. Chạy project

Job nền `jobs/environmentHistory.job.js` chạy ngay khi server khởi động để backfill, sau đó canh mốc 10 phút bằng timer tích hợp của Node.js (project không có `node-cron`). Job dùng advisory lock của PostgreSQL để chỉ một instance xử lý tại một thời điểm, backfill các bucket đã kết thúc nhưng chưa có trong bảng, và chờ thêm 10 phút trước khi chốt bucket để giảm nguy cơ bỏ sót reading đến sát ranh giới. Job chạy `INSERT ... SELECT` trực tiếp trong PostgreSQL, không phụ thuộc việc cài Function riêng trên Supabase. Chỉ tổng hợp session `CULTIVATING`, assignment `ACTIVE`, khay `OCCUPIED` và floor `ACTIVE`. AVG được tính trong PostgreSQL: trước tiên trung bình từng sensor, sau đó trung bình sensor với trọng số bằng nhau; nhiệt độ/độ ẩm xử lý độc lập khi một giá trị bị NULL. Reading phải `is_valid`, không `retained`, và được lọc theo `received_at`. Bucket không có sensor hợp lệ vẫn được ghi với giá trị trung bình `NULL` để ghi nhận đã xử lý và tránh backfill lặp vô hạn. Bảng `cultivation_environment_history` phải tồn tại trước khi bật server. Function tùy chọn `save_cultivation_environment_history` trong `database.sql`/migration 021 có thể dùng để chạy tổng hợp thủ công; job nền không gọi Function đó.

Lịch sử đọc từ `cultivation_environment_history` qua `GET /api/environment-history/sessions/:sessionId`, `/sessions/:sessionId/latest` và `/floors/:floorId`; session và floor history hỗ trợ `from`, `to`, `page`, `pageSize`. Customer chỉ xem session của mình và floor history thuộc session của mình. Dashboard environment history cũng truy vấn bảng tổng hợp, không đọc `iot_sensor_readings`.

Có thể kiểm tra Function thủ công trong Supabase SQL Editor (thời gian UTC, bucket 10 phút đã kết thúc):

```sql
WITH period AS (
  SELECT date_bin(
    INTERVAL '10 minutes',
    now() - INTERVAL '10 minutes',
    TIMESTAMPTZ '2000-01-01 00:00:00+00'
  ) AS period_start
)
SELECT public.save_cultivation_environment_history(
  period_start,
  period_start + INTERVAL '10 minutes'
)
FROM period;
```

### Development

Chạy với `nodemon`, server tự restart khi source thay đổi:

```bash
npm run dev
```

Alias tương đương:

```bash
npm run rundev
```

### Normal/production-style start

```bash
npm start
```

Khi server chạy thành công, terminal sẽ in các URL tương tự:

```text
=================================
Server running on port 3000
Base URL: http://localhost:3000
Swagger: http://localhost:3000/api-docs
Health: http://localhost:3000/health
=================================
```

## 8. Swagger UI

Mở giao diện Swagger tại:

```text
http://localhost:3000/api-docs
```

OpenAPI JSON:

```text
http://localhost:3000/api-docs.json
```

Các route có tài liệu OpenAPI được viết trực tiếp bằng comment `@openapi` trong thư mục `src/routes`.

Trong Swagger UI, với API cần đăng nhập:

1. Gọi API login.
2. Copy giá trị `token` trong response.
3. Bấm **Authorize**.
4. Nhập token theo dạng:

```text
Bearer <jwt-token>
```

5. Bấm **Authorize** rồi gọi `/api/auth/me` hoặc `/api/users/me`.

## 9. API hiện có

### Health check

```http
GET /health
```

Response:

```json
{
  "status": "ok"
}
```

### Đăng ký

```http
POST /api/auth/register
Content-Type: application/json
```

Request body:

```json
{
  "name": "Nguyen Van A",
  "email": "user@example.com",
  "password": "password123",
  "phone": "0900000000",
  "address": "Ho Chi Minh City"
}
```

API tạo tài khoản chưa xác minh và gửi OTP tới email qua SMTP. Sau đó xác minh mã bằng:

```http
POST /api/auth/verify-registration-otp
Content-Type: application/json
```

```json
{
  "email": "user@example.com",
  "otp": "123456"
}
```

`/api/auth/register-otp` vẫn được hỗ trợ như alias. Trường `fullName` cũ cũng được chấp nhận thay cho `name`.

### Đăng nhập

```http
POST /api/auth/login
Content-Type: application/json
```

Request body:

```json
{
  "email": "user@example.com",
  "password": "password123"
}
```

Response trả về `accessToken`, `refreshToken` và user. Gửi access token trong header
`Authorization: Bearer <accessToken>` khi gọi API được bảo vệ. Trường `token` vẫn
được trả về như alias của `accessToken` để tương thích client cũ. Password và refresh
token dạng hash không được trả về response.

### Làm mới token và đăng xuất

Khi access token hết hạn, gửi refresh token hiện tại:

```http
POST /api/auth/refresh
Content-Type: application/json
```

```json
{
  "refreshToken": "<refreshToken>"
}
```

Mỗi lần refresh, token cũ bị thu hồi và response chứa cặp token mới. Chỉ lưu refresh
token mới sau khi nhận response thành công; dùng lại token cũ sẽ thu hồi phiên đó.
Đăng xuất bằng `POST /api/auth/logout` với cùng JSON body để thu hồi phiên.

### Lấy user hiện tại

```http
GET /api/auth/me
Authorization: Bearer <jwt-token>
```

Hoặc:

```http
GET /api/users/me
Authorization: Bearer <jwt-token>
```

## 10. JWT Authentication và Authorization

Access JWT được tạo sau khi đăng ký hoặc đăng nhập thành công. Payload hiện có:

```json
{
  "sub": "1",
  "roleId": 2
}
```

Middleware `authenticate` thực hiện:

1. Đọc header `Authorization`.
2. Kiểm tra format `Bearer <token>`.
3. Verify chữ ký JWT và thời hạn access token.
4. Tìm user tương ứng trong database.
5. Từ chối user không tồn tại hoặc không có trạng thái `ACTIVE`.
6. Gắn user vào `req.user` để controller sử dụng.

Middleware `authorizeRoles` là khung phân quyền theo `role_id`:

```js
const { authenticate, authorizeRoles } = require('../middlewares/auth.middleware');

router.get(
  '/admin-only',
  authenticate,
  authorizeRoles(1),
  controller.adminOnly,
);
```

Trong ví dụ trên, chỉ user có `role_id = 1` mới được truy cập route.

## 11. Error handling

Các lỗi nghiệp vụ sử dụng `AppError` và được xử lý bởi error handler cuối cùng trong `src/app.js`.

Một số mã lỗi hiện có:

| HTTP status | Ý nghĩa |
|---|---|
| `400` | Thiếu dữ liệu, password không hợp lệ hoặc role không tồn tại |
| `401` | Token thiếu, token sai/hết hạn hoặc email/password sai |
| `403` | User không ACTIVE hoặc không đủ quyền |
| `404` | Không tìm thấy route |
| `409` | Email đã được đăng ký |
| `500` | Lỗi server hoặc database không dự kiến |

Response lỗi hiện tại có dạng:

```json
{
  "message": "Invalid email or password"
}
```

## 12. Thêm route mới

Tạo controller trong `src/controllers`, service nếu có nghiệp vụ, model nếu có query database, sau đó đăng ký route qua `src/routes/root.routes.js`:

```js
const exampleRoutes = require('./example.routes');

rootRouter.use('/examples', exampleRoutes);
```

Route mới nên được bảo vệ bằng middleware nếu cần đăng nhập:

```js
router.get('/private', authenticate, controller.privateAction);
```

Nếu cần phân quyền:

```js
router.get('/admin', authenticate, authorizeRoles(1), controller.adminAction);
```

## 13. Kiểm tra nhanh sau khi cài đặt

1. Chạy `npm install`.
2. Tạo và cấu hình `.env`.
3. Đảm bảo bảng `roles` và `users` đã tồn tại.
4. Chạy `npm run dev`.
5. Mở `http://localhost:3000/health`.
6. Mở `http://localhost:3000/api-docs`.
7. Đăng ký hoặc đăng nhập để lấy JWT.
8. Dùng JWT gọi `/api/auth/me`.

## 14. Lưu ý bảo mật

- Không commit `.env` hoặc password database lên Git.
- Dùng `JWT_SECRET` đủ dài và ngẫu nhiên.
- Access token mặc định có thời hạn 15 phút; refresh token mặc định có thời hạn 30 ngày.
- Chỉ lưu refresh token ở phía client; database chỉ lưu SHA-256 hash của token.
- Không dùng secret mặc định khi deploy production.
- Không log password hoặc JWT token trong server log.
- Nếu connection string đã bị chia sẻ, nên đổi password database trên Supabase.
- Chỉ trả về các trường public của user; không trả về `password_hash`.

## 15. Phạm vi hiện tại

Project hiện mới tập trung vào base backend và authentication:

- Express app và server startup.
- PostgreSQL connection pool.
- JWT authentication.
- Bcrypt password hashing.
- Authorization middleware dạng khung.
- Swagger UI/OpenAPI.
- Route health check, auth và current user.

Các module CRUD như orders, products, maintenance hoặc dashboard chưa được triển khai trong backend hiện tại.
