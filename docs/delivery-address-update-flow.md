# Luồng cập nhật địa chỉ giao hàng và API GHN

## API mới

### Kiểm tra/chuẩn hóa địa chỉ theo catalogue GHN

```http
POST /api/ghn/address/check
Authorization: Bearer <JWT>
Content-Type: application/json
```

Body:

```json
{
  "provinceId": 1000001,
  "wardId": 1003580,
  "addressLine": "01 Đ. Võ Văn Ngân"
}
```

Endpoint chỉ xác thực province/ward và canonical name từ catalogue GHN 2 cấp. `streetValidatedByGhn: false` vì nó không chứng minh street-level address thuộc ward trong GHN.

### Cập nhật địa chỉ của shipment

```http
PATCH /api/shipments/{shipmentId}/delivery-address
Authorization: Bearer <JWT_ADMIN_FARM_OPERATOR_OR_OWNER>
Content-Type: application/json
```

Body:

```json
{
  "provinceId": 1000001,
  "wardId": 1003580,
  "addressLine": "01 Đ. Võ Văn Ngân"
}
```

- Admin/Farm Operator có thể cập nhật shipment hợp lệ.
- Customer chỉ cập nhật shipment thuộc order của mình.
- Shipment phải `PENDING`, chưa xác nhận nhận hàng.
- Không có `ghn_order_code` và không có GHN state unresolved/open.
- Cập nhật đồng bộ harvest request và shipment snapshots.
- Quote/GHN create cũ bị clear và state quay về `NOT_CREATED`.

## Luồng được khuyến nghị

1. Lấy province mới:

   ```http
   GET /api/ghn/master-data/provinces
   Authorization: Bearer <JWT>
   ```

2. Chọn province rồi lấy ward:

   ```http
   GET /api/ghn/master-data/provinces/{provinceId}/wards
   Authorization: Bearer <JWT>
   ```

3. Gửi provinceId/wardId/addressLine tới `/api/ghn/address/check`.

4. Nếu response catalogue hợp lệ, gửi cùng province/ward/address-line tới `/api/shipments/{shipmentId}/delivery-address`.

5. Gọi quote mới:

   ```http
   POST /api/shipments/{shipmentId}/ghn/quote
   Authorization: Bearer <STAFF_JWT>
   Content-Type: application/json
   ```

   ```json
   {}
   ```

   Backend chạy Create preview trước Fee. Address bị GHN từ chối thì không lưu quote fee.

6. Dùng revision quote mới để approve:

   ```http
   POST /api/shipments/{shipmentId}/ghn/approve
   Authorization: Bearer <FARM_OPERATOR_JWT>
   Content-Type: application/json
   ```

   ```json
   {"revision": <revision>}
   ```

7. Tạo đơn:

   ```http
   POST /api/shipments/{shipmentId}/ghn/create
   Authorization: Bearer <STAFF_JWT>
   Content-Type: application/json
   ```

   ```json
   {}
   ```

## Các thay đổi/điều kiện

- Không đổi `to_address`/`from_address` sang `_v2` trong Create; `_v2` thuộc Fee payload.
- Create dùng `to_address`, `to_ward_name`, `to_province_name`.
- Fee dùng `to_address_v2`, `to_ward_id_v2`.
- Province/ward name canonical lấy từ GHN, không lấy name do customer nhập.
- Không update address bằng SQL từng bảng; endpoint cập nhật harvest/shipment snapshots cùng transaction.
- Nếu shipment đã linked GHN hoặc unresolved GHN state, reconcile/resolve trước. Không dùng endpoint address để né state.
- Nếu address được catalogue validate nhưng GHN preview/Create vẫn reject, address cần được GHN staging xác nhận hoặc đổi address canonical khác.
