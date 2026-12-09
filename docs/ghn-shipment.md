# GHN cho Shipment

## API

Ba endpoint dùng JWT hiện có. Toàn bộ quy trình bắt đầu từ Shipment của một Harvest DELIVERY đã ghi nhận sản lượng sử dụng. Hệ thống lấy tên, số điện thoại và địa chỉ đầy đủ từ Shipment. Shop GHN cung cấp địa chỉ lấy hàng mặc định, nên địa chỉ đăng ký của Shop phải là địa chỉ Farm thực tế.

| Endpoint | Quyền | Body |
| --- | --- | --- |
| `POST /api/shipments/:id/ghn/quote` | Farm Operator, Admin | Địa chỉ theo danh mục GHN, kiện hàng và hướng dẫn giao |
| `POST /api/shipments/:id/ghn/approve` | Farm Operator | `{"revision":2}` |
| `POST /api/shipments/:id/ghn/create` | Farm Operator, Admin | `{}` hoặc body rỗng |

Ví dụ body báo giá với địa chỉ ba cấp.

```json
{
  "destination": { "provinceId": 202, "districtId": 1444, "wardCode": "20308" },
  "weight": 800,
  "length": 20,
  "width": 15,
  "height": 10,
  "serviceTypeId": 2,
  "requiredNote": "CHOXEMHANGKHONGTHU",
  "items": [{ "name": "Nấm tươi", "quantity": 1 }]
}
```

Địa chỉ hai cấp dùng `destination: { "provinceId": 1000001, "wardId": 1003646 }` với ID do GHN cấp. Backend lấy tên chuẩn từ danh mục để gửi Create Order và dùng ID tương ứng để tính phí. Khối lượng dùng gram, kích thước dùng centimet. Service type 2 áp dụng cho kiện dưới 20 kg. Service type 5 yêu cầu kích thước và khối lượng trên từng item, với tổng khối lượng item bằng khối lượng kiện. `requiredNote` nhận `KHONGCHOXEMHANG`, `CHOXEMHANGKHONGTHU` hoặc `CHOTHUHANG`. [Create Order](https://developer.ghn.vn/en/docs/order/create), [Calculate Fee](https://developer.ghn.vn/en/docs/order/calculate-fee), [Get Ward (New)](https://developer.ghn.vn/en/docs/master-data/get-ward-new)

Báo giá trả HTTP 200 với `data.shipmentId`, `revision`, `estimatedShippingFee` tính bằng VND, `expiresAt` và `approvalStatus`. Mỗi báo giá mới tăng revision và đặt lại phê duyệt. Báo giá có hiệu lực 24 giờ. API phê duyệt trả các trường tương tự với `approvalStatus: "APPROVED"`.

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

Với Shipment GHN, `PATCH /api/shipments/:id/confirm-received` yêu cầu GHN đang báo `delivered` và có bằng chứng cho mã GHN hiện tại. Customer chỉ xác nhận Shipment của mình. Farm Operator gửi `{"deliveryVerified":true}` sau khi xác minh. GHN thu phí vận chuyển theo cơ chế người nhận trả cho shipper, với `payment_type_id = 2` và `cod_amount = 0`. Trạng thái thanh toán phí vận chuyển vẫn chờ bằng chứng thu phí.

## Azure Staging

1. Xác nhận Web App hoặc slot Staging độc lập và `DATABASE_URL` trỏ tới PostgreSQL Staging. Schema phải có các cột GHN và bảng `shipment_events` của Migration 046.
2. Đặt `GHN_BASE_URL=https://dev-online-gateway.ghn.vn`, `GHN_TOKEN`, `GHN_SHOP_ID` và `GHN_WEBHOOK_SECRET` của Staging trong cấu hình ứng dụng. App dùng `npm start`. Workflow `main_mcms.yml` hiện trỏ đến slot Production của MCMS.
3. Trong GHN Staging Developer Portal, cấu hình URL HTTPS của Web App hoặc slot Staging với đường dẫn `/api/webhooks/ghn`, header `X-Webhook-Secret` và năm sự kiện ở trên.
4. Tạo một Shipment DELIVERY thử nghiệm, báo giá, phê duyệt và tạo đơn. Gọi lại API Create Order để kiểm chứng cùng mã đơn. Kiểm tra callback, `shipment_events`, bước xác nhận nhận hàng và trạng thái thanh toán phí. [Cấu hình webhook Staging](https://developer.ghn.dev/en/docs/webhook/callback-order-status)

## Kiểm thử cục bộ

Chạy `node --test tests/ghnWebhook.test.js` để kiểm thử webhook với GHN giả lập. Bộ `tests/ghnShipment.postgres.test.js` dùng PostgreSQL native cục bộ, GHN giả lập và một schema test riêng. Đặt `GHN_TEST_POSTGRES_PORT` tới cổng của cụm PostgreSQL test tại loopback, với database và user test `postgres`. Đặt `GHN_TEST_SCHEMA_FILE` tới snapshot JSON catalog chỉ chứa định nghĩa cột, constraint và index của hai bảng. Mặc định là `tmp/ghn-webhook-schema.json` từ đợt audit.
