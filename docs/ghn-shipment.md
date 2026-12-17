# GHN cho Shipment

## API

Flutter dùng JWT để đọc `GET /api/ghn/master-data/provinces` và `GET /api/ghn/master-data/provinces/:provinceId/wards`. Mỗi phản hồi trả `data` chứa `_id` và `name` của địa giới đang hoạt động. Backend dùng danh mục GHN v3 và cache một giờ. [Get Province (New)](https://developer.ghn.vn/vi/docs/master-data/get-province-new) · [Get Ward (New)](https://developer.ghn.vn/vi/docs/master-data/get-ward-new)

Customer lưu mặc định qua `PATCH /api/users/me` với `deliveryAddressDetails: { provinceId, wardId, addressLine }`. `GET /api/users/me` trả `delivery_address_details` gồm mã, tên chuẩn và địa chỉ đầy đủ. Khi chọn DELIVERY, `POST /api/harvest-requests` và `PATCH /api/harvest-requests/:id` nhận `alternateDeliveryAddress` tùy chọn cùng cấu trúc và có thể thêm `recipientPhone`. Backend lấy tên từ Profile, dùng số điện thoại Profile nếu khách không gửi số khác, và lưu snapshot riêng cho yêu cầu. Lỗi `DELIVERY_PROFILE_ADDRESS_REQUIRED` yêu cầu khách chuẩn hóa địa chỉ mặc định.

Khi Farm ghi nhận sản lượng, Shipment PENDING sao chép snapshot địa chỉ khách và lưu địa chỉ lấy hàng từ `GHN_FROM_*`. Cần chuẩn hóa yêu cầu cũ chỉ có địa chỉ text trước khi ghi nhận sản lượng để có snapshot GHN. Các shipment cũ đã ghi nhận sản lượng và thiếu snapshot trả `GHN_ADDRESS_SNAPSHOT_REQUIRED` khi báo giá.

| Endpoint | Quyền | Body |
| --- | --- | --- |
| `PATCH /api/shipments/:id/details` | Farm Operator, Admin | `{"weight":10000,"length":40,"width":30,"height":25}` |
| `PATCH /api/shipments/:id/delivery-address` | Farm Operator, Admin, Customer (self shipment) | `{"provinceId":1000001,"wardId":1003580,"addressLine":"01 Đ. Võ Văn Ngân"}` |
| `POST /api/shipments/:id/ghn/quote` | Farm Operator, Admin | `{}` hoặc `{"requiredNote":"CHOXEMHANGKHONGTHU"}` |
| `POST /api/shipments/:id/ghn/approve` | Farm Operator | `{"revision":2}` |
| `POST /api/shipments/:id/ghn/create` | Farm Operator, Admin | `{}` hoặc body rỗng |

Trước Calculate Fee, Backend chạy Create preview bằng cùng payload Create Order (không tạo đơn). Nếu preview từ chối địa chỉ hoặc dữ liệu Create, Backend không gọi Calculate Fee và không lưu quote phí. Payload Calculate Fee gửi GHN dùng địa chỉ lấy hàng, địa chỉ nhận và kiện đã lưu. Ví dụ:

```json
{
  "is_new_from_address": true,
  "from_ward_id_v2": 1003575,
  "from_address_v2": "Cầu Vồng, Phường Long Bình, Hồ Chí Minh",
  "is_new_to_address": true,
  "to_ward_id_v2": 1003646,
  "to_address_v2": "15 Thùy Vân, Phường Vũng Tàu, Hồ Chí Minh",
  "service_type_id": 2,
  "weight": 10000,
  "length": 40,
  "width": 30,
  "height": 25,
  "insurance_value": 0,
  "cod_value": 0
}
```

Khối lượng dùng gram, kích thước dùng centimet. Backend chọn dịch vụ 2 cho kiện dưới 20 kg và 5 từ 20 kg trở lên. Với dịch vụ 5, `items` chứa tên loại nấm của phiên trồng, số kiện là 1 và toàn bộ số đo của kiện đó. GHN xác nhận dịch vụ theo tuyến khi tính phí. `requiredNote` mặc định là `KHONGCHOXEMHANG` và có thể chọn `CHOXEMHANGKHONGTHU` hoặc `CHOTHUHANG`. [Calculate Fee](https://developer.ghn.vn/vi/docs/order/calculate-fee)

Báo giá trả HTTP 200 với `data.shipmentId`, `revision`, `estimatedShippingFee` tính bằng VND, `expiresAt` và `approvalStatus`. Báo giá có hiệu lực 24 giờ. Thay đổi địa chỉ hoặc kiện yêu cầu báo giá và phê duyệt lại. API phê duyệt trả các trường tương tự với `approvalStatus: "APPROVED"`.

Payload Create Order lấy các giá trị từ báo giá đã duyệt, bao gồm:

```json
{
  "is_new_from_address": true,
  "from_name": "SmartMush Farm",
  "from_phone": "0379896749",
  "from_address": "Cầu Vồng, Phường Long Bình, Hồ Chí Minh",
  "from_ward_name": "Phường Long Bình",
  "from_province_name": "Hồ Chí Minh",
  "is_new_to_address": true,
  "to_name": "Nguyen Van A",
  "to_phone": "0901234567",
  "to_address": "15 Thùy Vân, Phường Vũng Tàu, Hồ Chí Minh",
  "to_ward_name": "Phường Vũng Tàu",
  "to_province_name": "Hồ Chí Minh",
  "weight": 10000,
  "length": 40,
  "width": 30,
  "height": 25,
  "service_type_id": 2,
  "items": [{ "name": "Nấm bào ngư", "quantity": 1 }],
  "required_note": "KHONGCHOXEMHANG",
  "insurance_value": 0,
  "client_order_code": "sm-<uuid>",
  "payment_type_id": 2,
  "cod_amount": 0
}
```

[Create Order](https://developer.ghn.vn/vi/docs/order/create)

Create Order trả HTTP 200 khi có liên kết xác thực.

```json
{
  "data": {
    "shipmentId": 42,
    "state": "CREATED",
    "ghnOrderCode": "LADFYR",
    "ghnStatus": "ready_to_pick"
  }
}
```

`ghnStatus` có thể là `null` cho đến khi Order Info hoặc callback cung cấp trạng thái. HTTP 202 cho biết lần tạo đang được xử lý hoặc chờ đối soát. `data.retryReason` có thể là `GHN_UNAVAILABLE` hoặc `GHN_RATE_LIMITED`. Gọi lại cùng endpoint cho cùng Shipment để đối soát. Backend kiểm tra Order Info bằng `client_order_code` trước khi gửi lại và giữ nguyên tham chiếu. HTTP 400 báo body không hợp lệ, 403 báo thiếu quyền, 409 báo Shipment hoặc báo giá chưa đủ điều kiện, 422 báo dữ liệu giao hàng hoặc tuyến GHN bị từ chối, và 503 báo thiếu cấu hình hoặc GHN từ chối quyền truy cập. [Order Info by Client Order Code](https://developer.ghn.vn/en/docs/order/info-by-client-code)

## Trạng thái giao hàng

Webhook `POST /api/webhooks/ghn` tiếp tục xử lý `create`, `switch_status`, `update_fee`, `update_payment_type` và `update_weight`. Khi callback đến trước phản hồi Create Order, Backend đối chiếu mã đơn, Shop và tham chiếu với Order Info trước khi liên kết. Hủy đơn GHN trước khi lấy hàng qua quy trình GHN hiện có và chờ xác minh trạng thái hủy trước khi đặt lại. [Webhook GHN](https://developer.ghn.dev/en/docs/webhook/callback-order-status), [Cancel Order](https://developer.ghn.vn/en/docs/order/cancel)

Farm Operator và Customer đọc cùng `shipments.status`; chỉ khác nhãn hiển thị:

| `shipments.status` | Farm Operator | Customer · mục Vận đơn |
| --- | --- | --- |
| `PENDING` | Chờ giao hàng | Chờ giao hàng |
| `SHIPPED` | Đã bàn giao vận chuyển | Đã bàn giao cho đơn vị vận chuyển |
| `IN_TRANSIT` | Đã bàn giao vận chuyển | Đang giao hàng |
| `DELIVERED` | Đã hoàn tất giao hàng | Đã giao hàng thành công |

Tạo hoặc duyệt báo giá GHN không đổi `PENDING`. GHN `picked` chuyển Shipment sang `SHIPPED`; `transporting` hoặc `delivering` chuyển sang `IN_TRANSIT`. Manual `PICKED_UP` và `DELIVERING` cũng cập nhật `shipments.status` tương ứng, kể cả khi đã có mã GHN. Event vẫn giữ `event_type = MANUAL_STATUS_UPDATE` để phân biệt nguồn, nhưng lưu `ghn_order_code`, `ghn_create_reference`, raw status theo format GHN (`picked`, `delivering`, `delivered`) và các mốc `occurred_at`/`processed_at`. `shipments.ghn_raw_status` và `ghn_status_at` được đồng bộ với event; manual `DELIVERED` đặt `ghn_delivery_reported_at` bằng đúng `occurred_at` của event. Backend dùng event manual đã áp dụng này như bằng chứng giao để bật xác nhận cho khách. `shipments.status` chỉ chuyển sang `DELIVERED` sau khi `PATCH /api/shipments/:id/confirm-received` thành công. Vì vậy có thể hiển thị trạng thái nội bộ theo `shipments.status` đồng thời hiển thị riêng mốc giao hàng.

FE chỉ hiện nút “Xác nhận đã nhận nấm” khi `adminConfirmation.eligible` là `true`. Backend tính cờ này từ shipment chưa xác nhận và còn mở, GHN order ở `CREATED`, harvest request còn hiệu lực với harvest DELIVERY đã COMPLETED, và có bằng chứng giao cho đúng shipment/order. Bằng chứng có thể là event GHN `delivered` đã xử lý hoặc event manual `MANUAL_STATUS_UPDATE` với raw status chuẩn hóa `delivered` trên cùng revision; manual delivery cũng ghi `ghn_delivery_reported_at`. Vì vậy Farm Operator/Admin có thể ghi nhận giao thủ công để nút xác nhận hiện cho Customer. Raw status `picked`, `transporting` hoặc `delivering` chưa đủ điều kiện. Khi Customer xác nhận thành công, `shipments.status` thành `DELIVERED`, `confirmed_at` được ghi và `eligible` trở thành `false`. Customer chỉ xác nhận Shipment của mình. Farm Operator gửi `{"deliveryVerified":true}` sau khi xác minh. Admin có thể xác nhận ngay sau khi có bằng chứng giao hợp lệ, kèm `verificationNote`. GHN thu phí theo cơ chế người nhận trả cho shipper và trạng thái thanh toán vẫn chờ bằng chứng thu phí.

## Azure Staging

1. Xác nhận Web App hoặc slot Staging độc lập và `DATABASE_URL` trỏ tới PostgreSQL Staging. Schema đã có các đối tượng GHN của 046 cần áp dụng forward migration `050_add_delivery_address_snapshots.sql` để thêm hai cột JSONB và đồng bộ ràng buộc audit với quyền xác nhận của Admin.
2. Đặt `GHN_BASE_URL=https://dev-online-gateway.ghn.vn`, `GHN_TOKEN`, `GHN_SHOP_ID` và `GHN_WEBHOOK_SECRET` của Staging cùng các biến `GHN_FROM_*` trong `.env.example`. App dùng `npm start`. Workflow `main_mcms.yml` hiện trỏ đến slot Production của MCMS.
3. Trong GHN Staging Developer Portal, cấu hình URL HTTPS của Web App hoặc slot Staging với đường dẫn `/api/webhooks/ghn`, header `X-Webhook-Secret` và năm sự kiện ở trên.
4. Tạo một Shipment DELIVERY thử nghiệm, báo giá, phê duyệt và tạo đơn. Gọi lại API Create Order để kiểm chứng cùng mã đơn. Kiểm tra callback, `shipment_events`, bước xác nhận nhận hàng và trạng thái thanh toán phí. [Cấu hình webhook Staging](https://developer.ghn.dev/en/docs/webhook/callback-order-status)

## Kiểm thử cục bộ

Chạy `node --test tests/ghnWebhook.test.js` để kiểm thử webhook với GHN giả lập. Bộ `tests/ghnShipment.postgres.test.js` dùng PostgreSQL native cục bộ, GHN giả lập và một schema test riêng. Đặt `GHN_TEST_POSTGRES_PORT` tới cổng của cụm PostgreSQL test tại loopback, với database và user test `postgres`. Đặt `GHN_TEST_SCHEMA_FILE` tới snapshot JSON catalog chỉ chứa định nghĩa cột, constraint và index của hai bảng. Mặc định là `tmp/ghn-webhook-schema.json` từ đợt audit.
