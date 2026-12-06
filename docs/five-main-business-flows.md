# 5 luồng nghiệp vụ chính của hệ thống SmartMush Farm

Tài liệu này mô tả 5 luồng vận hành chính dựa trên API, service và model hiện tại của backend.

## Quy ước chung

- Vai trò: `1` = Admin, `2` = Farm Operator, `3` = Customer, còn các vai trò chuyên gia được nhận diện theo tên role có chứa `Expert`.
- Các request đều cần JWT ở phần `Authorization: Bearer <access_token>`, trừ webhook PayOS.
- Trạng thái phiên nuôi trồng chính:
  - `PENDING`
  - `SPAWN_RESTING`
  - `MYCELIAL_DEVELOPMENT`
  - `THERMAL_SHOCK`
  - `READY_FOR_CULTIVATION`
  - `CULTIVATING`
  - `HARVEST_READY`
  - `HARVESTING`
  - `COMPLETED`
  - `CANCELLED`
- Client realtime chỉ nhận sự kiện thông báo; REST API vẫn là nguồn dữ liệu chính.
- Các thay đổi quan trọng đều được ghi trong một transaction PostgreSQL. Lỗi phát sinh transaction sẽ rollback.

---

## Luồng 1: Khách hàng đặt loại nấm đến thanh toán thành công

### Mục tiêu

Khách hàng chọn loại nấm và số lượng khay, hệ thống giữ khay và phôi trong thời gian thanh toán, tạo payment link PayOS và kích hoạt phiên nuôi trồng sau khi thanh toán được xác nhận.

### Các bước chi tiết

1. Khách hàng đăng nhập bằng tài khoản có role `Customer`.
2. Gọi `GET` danh mục loại nấm để xem loại nấm đang `ACTIVE`, giá và số ngày trồng.
3. Chọn một loại nấm và nhập số lượng khay (`quantity`).
4. Gọi `POST /api/orders` hoặc endpoint tạo đơn tương ứng để tạo đơn nuôi trồng.
5. Backend kiểm tra:
   - `mushroomTypeId` và `quantity` là số nguyên dương.
   - Loại nấm tồn tại và đang `ACTIVE`.
   - `growing_days` nằm trong khoảng 7–15 ngày.
   - Có gói thuê active tương ứng: 15 ngày nếu `growing_days <= 9`, ngược lại 20 ngày.
   - Đủ khay trống và tồn kho phôi.
6. Hệ thống tính số phôi cần cấp: mỗi khay tương ứng 2 đơn vị phôi.
7. Backend tạo:
   - Một đơn hàng ở trạng thái `PENDING`.
   - Một `order_item` liên kết loại nấm, gói nuôi và số lượng khay.
   - Giữ khay/phôi bằng `tray_reservations` trong thời gian thanh toán.
8. Khách hàng gọi `POST /api/payments/orders/{orderId}/payos`.
9. Backend kiểm tra cấu hình PayOS, quyền sở hữu đơn hàng và trạng thái giữ tài nguyên.
10. Backend tạo hoặc lấy lại payment PayOS. Payment link, mã QR, số tiền và thời gian hết hạn được lưu lại.
11. Khách hàng mở `checkoutUrl` và thanh toán trên PayOS.
12. PayOS gửi webhook tới `POST /api/payments/payos/webhook`.
13. Backend xác thực chữ ký webhook bằng `PAYOS_CHECKSUM_KEY`.
14. Khi callback hợp lệ và dữ liệu xác nhận `PAID`, backend cập nhật:
    - `payment.status = PAID`
    - `order.payment_status = PAID`
    - `order.status = CONFIRMED`
15. Backend tạo phiên nuôi trồng trong trạng thái `PENDING`, lưu `start_at`, thời lượng và ngày thu hoạch dự kiến.
16. Hệ thống trừ tồn kho phôi bằng transaction `OUT`, ghi `inventory_transactions` kèm số lượng trước/sau.
17. Trạng thái giữ khay chuyển từ `HELD` sang `CONSUMED`.
18. Hệ thống ghi tiến trình `SPAWN_PENDING`, 0%.
19. Backend phát `payment:status.updated` realtime cho khách hàng; payload này chỉ là tín hiệu làm mới, không thay thế REST.
20. Khách hàng có thể gọi `GET /api/payments/orders/{orderId}/status` hoặc `POST /api/payments/orders/{orderId}/payos/sync` để đồng bộ/truy vấn trạng thái.

### Ngoại lệ và xử lý

| Ngoại lệ | Cách phát hiện | Cách xử lý |
|---|---|---|
| Loại nấm không tồn tại hoặc không active | Kiểm tra `mushroom_types` | Trả `404` hoặc `400`, không tạo đơn |
| Không tìm được gói nuôi 15/20 ngày | Kiểm tra gói active theo `duration_days` | Trả `400`, yêu cầu Admin cấu hình gói |
| Hết khay hoặc phôi | Kiểm tra capacity trong transaction | Trả `409`, không giữ tài nguyên hoặc tạo phiên |
| Giữ tài nguyên hết hạn | Kiểm tra thời gian reservation | Hủy giữ tài nguyên, cho khách tạo lại đơn/link thanh toán |
| Dữ liệu thanh toán không hợp lệ | Thiếu PayOS config hoặc sai ID/số tiền | Trả `503`/`502`/`409`; đánh dấu payment `FAILED` khi có thể |
| Chữ ký webhook sai | Xác thực webhook | Trả HTTP `200` an toàn nhưng không cập nhật database |
| Khách thanh toán quá hạn | PayOS hoặc expiry | Không cấp tiếp link còn hiệu lực; hướng dẫn tạo lại |
| Trùng webhook/callback | Payment đã `PAID` | Không xử lý trùng; giữ trạng thái PAID |
| Số tiền PayOS không khớp đơn | So sánh `amount` và `amountPaid` | Không xác nhận thanh toán; trả `502`/`409` |
| Khách hủy đơn | Đơn `PENDING` và chưa thanh toán | Hủy payment `PENDING`, giải phóng reservation và đặt đơn `CANCELLED` |
| Khách cố hủy đơn đã thanh toán hoặc đã xử lý | Kiểm tra trạng thái đơn/payment | Trả `409`; không hoàn tiền hoặc khôi phục tài nguyên tự động |

---

## Luồng 2: Lấy phôi nấm khỏi kho và ủ phôi

### Mục tiêu

Sau khi thanh toán thành công, Farm Operator lấy phôi ra kho và đưa phiên vào chuỗi ủ phôi/số c nhiệt trước khi chuẩn bị đưa lên khay.

### Các bước chi tiết

1. Sau thanh toán, phiên ở `PENDING` và phôi đã được trừ khỏi kho trong Luồng 1.
2. Farm Operator mở danh sách phiên thanh toán hợp lệ bằng API quản lý Farm.
3. Backend chỉ hiển thị phiên có `order.payment_status = PAID` và phiên chưa hoàn thành/hủy.
4. Xác nhận số phôi của phiên bằng số lượng trong `inventory_transactions`.
5. Operator chuyển phiên sang `SPAWN_RESTING` hoặc `MYCELIAL_DEVELOPMENT` để bắt đầu ủ.
6. Backend kiểm tra:
   - Phiên tồn tại và đơn đã thanh toán.
   - Phiên đang ở `PENDING`.
   - Đã có transaction phôi `OUT` cho phiên.
   - Chuyển trạng thái nằm trong transition hợp lệ.
7. Backend ghi progression tương ứng: `SPAWN_RESTING` hoặc `MYCELIAL_DEVELOPMENT`, 10%.
8. Operator thực hiện kiểm tra phôi thường xuyên.
9. Mỗi lần kiểm tra, ghi tổng số được kiểm, số `NORMAL`, `WARNING`, `ABNORMAL`, tình trạng tổng thể và ghi chú.
10. Hệ thống kiểm tra tổng số kiểm bằng:
    - `normalQuantity + warningQuantity + abnormalQuantity = totalChecked`
11. Tổng số kiểm không được vượt số phôi đã cấp cho phiên.
12. Với phôi bất thường, Operator có thể yêu cầu thay thế; số thay thế không được vượt số `ABNORMAL`.
13. Nếu thay thế hợp lệ, backend trừ phôi thay thế khỏi kho và ghi transaction `OUT`.
14. Nếu sửa inspection giảm số thay thế, backend hoàn lại tồn kho bằng transaction `IN`.
15. Operator tải ảnh vào inspection nếu cần bằng Cloudinary.
16. Trước khi chuyển sang sốc nhiệt `THERMAL_SHOCK`, hệ thống yêu cầu:
    - Có lần kiểm tra gần nhất.
    - Tình trạng gần nhất là `NORMAL`.
    - Đã kiểm đủ tổng số phôi.
    - Stage kiểm tra thuộc `RESTING` hoặc `MYCELIAL_DEVELOPMENT`.
17. Sau khi sốc nhiệt thành công, chuyển sang `THERMAL_SHOCK`.
18. Tiếp tục kiểm tra và khi phôi đạt điều kiện, chuyển sang `READY_FOR_CULTIVATION`.
19. Backend ghi notification cho khách hàng sau mỗi trạng thái quan trọng.

### Ngoại lệ và xử lý

| Ngoại lệ | Cách phát hiện | Cách xử lý |
|---|---|---|
| Phiên chưa thanh toán | Kiểm tra `payment_status` | Không cho xem hoặc thay đổi, trả `409` |
| Phiên đã hoàn thành/hủy | Kiểm tra trạng thái | Inspection và đổi stage bị khóa |
| Chưa có phôi xuất kho | Không tìm thấy transaction `OUT` | Trả `409`, yêu cầu kiểm tra Luồng 1/fulfillment |
| Insufficient spawn khi thay thế | Tồn kho ít hơn replacement quantity | Trả `INSUFFICIENT_SPAWN`, không trừ kho |
| Kiểm tra trùng trong ngày | Đã có spawn inspection trong ngày Việt Nam | Trả `DUPLICATE_DAILY_INSPECTION` |
| Tổng số kiểm không khớp | Tổng normal/warning/abnormal khác totalChecked | Trả `400`, yêu cầu nhập lại |
| Số thay thế quá số bất thường | replacementQuantity > abnormalQuantity | Trả `400` |
| Kiểm tra không normal trước sốc nhiệt | Latest inspection không `NORMAL` | Giữ trạng thái cũ, không cho chuyển stage |
| Chưa kiểm đủ phôi | totalChecked khác spawn quantity | Từ chối chuyển sang sốc nhiệt |
| Sai stage transition | Ví dụ chuyển từ `READY_FOR_CULTIVATION` quay lại ủ | Trả `409` |
| Upload Cloudinary lỗi | Upload hoặc lưu DB thất bại | Không tạo record mồ côi; service cleanup ảnh đã upload |
| Tồn kho thay đổi đồng thời | Update stock có điều kiện `quantity >= $2` thất bại | Rollback và trả conflict |

---

## Luồng 3: Lấy phôi sẵn sàng, đưa lên khay và nuôi đến thu hoạch

### Mục tiêu

Sau `READY_FOR_CULTIVATION`, Operator chọn khay/tầng phù hợp, gắn phiên với các khay, theo dõi phát triển hàng ngày và đánh dấu sẵn sàng thu hoạch.

### Các bước chi tiết

1. Phiên phải ở `READY_FOR_CULTIVATION`.
2. Gọi API lấy danh sách khay khả dụng, có thể lọc theo tầng.
3. Backend chỉ trả khay thỏa:
   - Trạng thái `AVAILABLE`.
   - Tầng `ACTIVE`.
   - Vị trí active.
   - Chưa được gán active cho một phiên khác.
4. Operator chọn đúng số khay bằng `requiredTrayQuantity = quantity` trong đơn hàng.
5. Gọi API gán khay kèm `floorId` và danh sách `trayIds`.
6. Backend kiểm tra lần lượt:
   - Số lượng khay đúng tuyệt đối.
   - Phiên chưa gán khay active.
   - Tầng tồn tại và `ACTIVE`.
   - Mỗi khay tồn tại, thuộc tầng đã chọn, `AVAILABLE`, đúng room.
   - Vị trí khay active và nằm trong đúng floor/room.
   - Không trùng khay đang active với phiên khác.
7. Backend tạo bản ghi `cultivation_session_trays`, cập nhật khay thành trạng thái đang sử dụng và chuyển phiên sang `CULTIVATING`.
8. Bắt đầu ghi tiến trình phát triển từng khay:
   - `FRUITING_INITIATION`
   - `PINNING`
   - `YOUNG_FRUITING`
   - `MATURATION`
9. Mỗi ngày/đợt kiểm tra ghi:
   - Giai đoạn phát triển.
   - Tình trạng khay.
   - Tình trạng nấm.
   - Ghi chú và ảnh nếu có.
10. Backend đồng bộ trạng thái giai đoạn và phần trăm tiến độ của phiên:
    - `FRUITING_INITIATION`: 55%
    - `PINNING`: 65%
    - `YOUNG_FRUITING`: 75%
    - `MATURATION`: 90%
11. Có thể quét QR khay để ghi inspection hoặc báo lỗi. QR phải trỏ đến khay đang active trong phiên đã thanh toán.
12. Khi nấm đủ điều kiện thu hoạch, Operator gọi API cập nhật harvest readiness.
13. Backend lưu `HARVEST_READY`, 95%, cập nhật `harvest_ready_at`, người xác nhận và ngày thu hoạch dự kiến.
14. Khách hàng nhận thông báo realtime/rest để chọn phương thức nhận nấm.

### Ngoại lệ và xử lý

| Ngoại lệ | Cách phát hiện | Cách xử lý |
|---|---|---|
| Phiên chưa `READY_FOR_CULTIVATION` | Kiểm tra session status | Trả `409`, không cho gán khay |
| Sai số lượng khay | Số trayIds khác quantity | Trả `INVALID_TRAY_QUANTITY`, rollback |
| Tầng không active | Kiểm tra floor status | Trả `FLOOR_NOT_ACTIVE` |
| Khay thuộc tầng khác hoặc không active | So sánh floor/room/status | Trả conflict cụ thể |
| Khay đã thuộc phiên khác | Khay có session tray active | Trả `TRAY_UNAVAILABLE` |
| Gán khay trùng/không tồn tại | Duplicate hoặc không tìm thấy | Trả `400`/`404`; không gán một phần |
| QR không hợp lệ | Không tìm thấy qr_token | Trả `INVALID_QR_TOKEN` |
| QR trỏ đến khay không đang nuôi | Không có active assignment | Trả `SESSION_TRAY_NOT_ACTIVE` |
| Giai đoạn phát triển không thuộc danh sách | Validate enum growth stage | Trả `400` |
| Inspection/sensor không đồng bộ | Giai đoạn khay lệch hoặc thiếu dữ liệu | Ghi kết quả synchronization để Operator kiểm tra lại |
| Ảnh upload thất bại | Cloudinary error | Không ghi inspection image; inspection gốc có thể tạo theo transaction logic tương ứng |
| Ghi readiness sai trạng thái | Phiên chưa CULTIVATING hoặc dữ liệu bool sai | Trả `400`/`409` |
| Phiên đã hủy/hoàn thành | Session status không cho phép | Chặn thay đổi và inspection |

---

## Luồng 4: Sẵn sàng thu hoạch, khách chọn nhận nấm, thu hoạch và giao hàng

### Mục tiêu

Khách nhận thông báo harvest-ready, chọn `PICKUP` hoặc `DELIVERY`, Farm thu hoạch và ghi sản lượng, sau đó giao hàng hoặc xác nhận khách đến nhận.

### Các bước chi tiết

1. Khi phiên ở `HARVEST_READY`, backend gửi thông báo cho khách.
2. Khách gọi API lấy trạng thái phiên/đơn.
3. Khách tạo harvest request bằng `POST /api/harvest-requests`.
4. Hệ thống bắt buộc phiên thuộc khách hàng, đơn chưa hủy và đang hợp lệ:
   - `status` là `CULTIVATING` hoặc `HARVEST_READY`.
   - `harvest_status = HARVEST_READY`.
5. Chọn `PICKUP`:
   - Bắt buộc `scheduledAt`.
   - Thời gian chỉ từ ngày harvest-ready đến 3 ngày sau.
   - Giờ phải trong 09:00–17:00 giờ Việt Nam.
   - Không được đặt thời gian trong quá khứ.
6. Chọn `DELIVERY`:
   - Bắt buộc địa chỉ.
   - Nếu không truyền địa chỉ, backend lấy địa chỉ trong profile.
   - Bắt buộc profile customer có số điện thoại hợp lệ.
7. Backend tạo harvest request, trạng thái `SCHEDULED` cho pickup hoặc `PENDING` cho delivery.
8. Khách có thể cập nhật phương thức trong ngày harvest-ready và ngày hôm sau. Sau harvest hoặc khi đã bàn giao không được đổi.
9. Trước khi submit yield, Operator kiểm tra không còn issue `DISEASE`, `CONTAMINATION`, `QUALITY_FAILURE`, `DAMAGE` hoặc issue có severity `HIGH` chưa resolve.
10. Operator gọi API tạo harvest và gửi số cân nặng:
    - `totalWeightKg`
    - `usableWeightKg`
    - `rejectedWeightKg`
    - `notes`
11. Backend kiểm tra:
    - Phiên đang harvest-ready hoặc đang harvest in-progress.
    - Chưa có harvest completed.
    - Đã có receiving request.
    - Pickup đã có lịch.
    - `usableWeightKg + rejectedWeightKg = totalWeightKg`.
12. Nếu hợp lệ, tạo/cập nhật harvest ở trạng thái `COMPLETED`, phiên chuyển `COMPLETED`, progress 100%.
13. Nếu phương thức là `DELIVERY`, backend tự tạo shipment `PENDING` và liên kết harvest request.
14. Nếu là `PICKUP`, khách hoặc Operator xác nhận đã nhận nấm bằng API pickup confirmation.

### Tiếp tục giao hàng DELIVERY

15. Operator/Admin lấy danh sách shipment.
16. Điền carrier và shipping fee, đồng thời tracking code nếu có.
17. Backend chuyển cultivation shipment sang `SHIPPED` và ghi thời điểm bàn giao.
18. Shipment có thể chuyển `IN_TRANSIT`, `CANCELLED` hoặc `RETURNED` theo quy trình staff.
19. Khách xác nhận đã nhận hàng bằng `confirm-received`; customer chỉ xác nhận shipment của chính mình.
20. Với Operator, xác nhận giao hàng cần `deliveryVerified = true`.
21. Backend chuyển shipment sang `DELIVERED`, ghi người xác nhận, role và thời điểm; đây là lúc giao hàng thành công.

### Ngoại lệ và xử lý

| Ngoại lệ | Cách phát hiện | Cách xử lý |
|---|---|---|
| Phiên chưa harvest-ready | Kiểm tra status/harvest_status | Trả `409`, không tạo receiving request |
| Pickup không có lịch | Thiếu scheduledAt | Trả `400` |
| Pickup ngoài khung 3 ngày/09:00–17:00 | Compare Vietnam time | Trả `400` |
| Không có địa chỉ/số điện thoại delivery | Profile hoặc payload thiếu dữ liệu | Trả `400` |
| Đã có receiving request | Unique/session constraint | Trả `409` |
| Quá hạn cập nhật receiving method | Ngoài ngày ready và ngày hôm sau | Trả `409` |
| Đã bàn giao | confirmed_at/confirmed_by đã có | Không đổi phương thức |
| Vấn đề chất lượng hoặc severe issue chưa resolve | Query cultivation_issues | Chặn harvest |
| Sản lượng không cân bằng | `usable + rejected != total` | Trả `400`, không ghi harvest |
| Harvest đã completed | Unique session hoặc status | Trả `409` |
| Shipment trùng/đã giao | Shipment active hoặc status DELIVERED | Trả `409`; yêu cầu reconciliation thủ công |
| Staff cập nhật DELIVERED trực tiếp | API status không cho phép | Trả `403`, bắt buộc confirm receipt |
| Customer xác nhận shipment người khác | Kiểm tra ownership | Trả `404` |
| Pickup xác nhận sai thời điểm | Harvest chưa completed hoặc không phải PICKUP | Trả `409` |

---

## Luồng 5: Quy trình tư vấn chuyên gia

### Mục tiêu

Khi phôi nấm hoặc nấm phát triển bất thường, Farm Operator báo cáo issue, đính kèm bằng chứng, tạo consultation và phối hợp với chuyên gia để chẩn đoán, xử lý, theo dõi và đóng case.

### 5A. Phát hiện bất thường và tạo issue

1. Bất thường có thể được phát hiện trong:
   - Spawn inspection ở giai đoạn `SPAWN_RESTING` hoặc `MYCELIAL_DEVELOPMENT`.
   - Tray inspection ở giai đoạn `CULTIVATING`, `HARVEST_READY` hoặc `HARVESTING`.
   - Kết quả IoT, camera hoặc kiểm tra thủ công.
2. Operator xác định nguồn issue:
   - `spawnInspectionId` cho phôi.
   - `sessionTrayId + inspectionId` cho khay.
3. Gọi `POST /api/issues` hoặc `POST /api/issues/qr` khi quét QR khay.
4. Issue bắt buộc có `issueType`, `title`, `description`; có thể có `severity = LOW/MEDIUM/HIGH`.
5. Đối với báo cáo QR:
   - Backend tìm khay theo `qr_token`.
   - Kiểm tra khay có phiên nuôi active và đã thanh toán.
   - Tự tạo inspection liên kết cho báo cáo.
   - Tối đa 10 ảnh, chỉ nhận file image.
6. Backend tạo cultivation issue ở trạng thái `OPEN` và đính kèm bối cảnh phiên, loại nấm và stage/sensor snapshot khi có.
7. Operator có thể upload thêm ảnh vào issue trong lúc issue chưa ở `MONITORING`/`RESOLVED`.

### 5B. Tạo và phân công consultation

8. Operator gọi `POST /api/issues/{issueId}/consultations` kèm câu hỏi.
9. Backend chuyển issue sang `WAITING_EXPERT`.
10. Consultation được tạo với trạng thái `PENDING`.
11. Chuyên gia lấy danh sách consultation chưa xử lý.
12. Chuyên gia gọi API assign để nhận case.
13. Backend chuyển consultation sang `IN_PROGRESS` và issue sang `IN_PROGRESS`.

### 5C. Trao đổi, chẩn đoán và đưa giải pháp

14. Operator và chuyên gia trao đổi bằng message hoặc ảnh trong consultation.
15. Chuyên gia có thể yêu cầu thêm thông tin bằng `needsMoreInfo = true`; consultation giữ `IN_PROGRESS` để Operator bổ sung bằng chứng.
16. Chuyên gia kiểm tra dữ liệu thực tế, ảnh, stage và IoT/sensor context.
17. Chuyên gia gửi `diagnosis` và `solution`.
18. Consultation chuyển `ANSWERED`; issue chuyển `IN_PROGRESS` nếu đã có giải pháp.
19. Nếu case không cần treatment hoặc monitoring, chuyên gia có thể dùng API close trực tiếp:
    - Bắt buộc `diagnosis`.
    - Consultation đóng.
    - Issue chuyển `RESOLVED`.

### 5D. Thực hiện treatment và đánh giá

20. Nếu có biện pháp xử lý, Operator tạo treatment log với `actionDescription` và `resultDescription` tùy chọn.
21. Operator upload ảnh trước/trong/sau bằng media stage `BEFORE/DURING/AFTER`.
22. Sau khi thực hiện, issue chuyển `WAITING_REVIEW`.
23. Chuyên gia xem treatment log và bằng chứng.
24. Chuyên gia chọn:
    - `APPROVED`: issue chuyển `MONITORING`.
    - `NEEDS_MORE_ACTION`: issue quay lại `IN_PROGRESS`, yêu cầu Operator thực hiện tiếp.
25. Trong thời gian monitoring, Operator có thể cập nhật bằng chứng; issue không cho phép upload mới khi đã chuyển `MONITORING`/`RESOLVED`.
26. Khi kết quả ổn định, chuyên gia xác nhận issue đã resolve.
27. Issue chuyển `RESOLVED`, ghi người xử lý và thời điểm resolve; consultation đóng.

### Bảng trạng thái tư vấn

| Tiến trình | Consultation | Cultivation issue |
|---|---|---|
| Tạo issue | Chưa có | `OPEN` |
| Gửi chuyên gia | `PENDING` | `WAITING_EXPERT` |
| Chuyên gia nhận case | `IN_PROGRESS` | `IN_PROGRESS` |
| Chuyên gia trả lời | `ANSWERED` | `IN_PROGRESS` |
| Cần thêm thông tin | `IN_PROGRESS` | `IN_PROGRESS` |
| Operator thực hiện treatment | `IN_PROGRESS/ANSWERED` | `WAITING_REVIEW` |
| Treatment được duyệt | Vẫn consultation | `MONITORING` |
| Treatment cần làm lại | Vẫn consultation | `IN_PROGRESS` |
| Đóng trực tiếp/resolve | `CLOSED` | `RESOLVED` |

### Ngoại lệ và xử lý

| Ngoại lệ | Cách phát hiện | Cách xử lý |
|---|---|---|
| Báo issue sai giai đoạn | Spawn ngoài resting/incubation hoặc tray ngoài cultivation stages | Trả `409` |
| Inspection không thuộc tray đã chọn | Kiểm tra inspection/session_tray_id | Trả `400` |
| QR không hợp lệ hoặc khay không active | Không tìm context active | Trả `404`/`409` |
| Upload vượt 10 ảnh | Kiểm tra số file | Trả `400` |
| File không phải ảnh | Kiểm tra mimetype | Trả `400` |
| Issue đã có active consultation | Kiểm tra consultation của issue | Trả `409`, không tạo duplicate |
| Người không có quyền tạo issue | Role không phải Admin/Farm Operator | Trả `403` |
| Người không phải chuyên gia nhận case | Role/expert identity không hợp lệ | Trả `403` |
| Consultation đã closed hoặc issue resolved | Kiểm tra status | Không cho tiếp tục message/treatment |
| Chuyên gia khác cố reply case đã assign | Expert ID khác expert_id | Trả `403` |
| Chuyên gia trả lời khi chưa assign | Consultation chưa IN_PROGRESS/đã assigned người khác | Trả `409`/`403` |
| Treatment author thay đổi media người khác | Ownership của treatment media | Trả `403` |
| Upload treatment không đúng lúc | Issue không `WAITING_REVIEW` | Trả `409` |
| Cloudinary upload/save DB thất bại | Lỗi upload hoặc DB | Cleanup orphan media; không để file không liên kết |
| Resolve issue không ở MONITORING | Issue status hoặc consultation status không đủ | Trả `409` |
| Close consultation khi issue waiting review | Close rule không cho close trạng thái đang treatment | Trả `409` |
| Thiếu diagnosis/solution bắt buộc | Validate payload | Trả `400` |

---

## Trạng thái và mốc tiến độ

| Trạng thái | Phần trăm |
|---|---:|
| `PENDING` / `SPAWN_PENDING` | 0% |
| `SPAWN_RESTING` / `MYCELIAL_DEVELOPMENT` | 10% |
| `THERMAL_SHOCK` | 20% |
| `READY_FOR_CULTIVATION` | 45% |
| `CULTIVATING` / `FRUITING_INITIATION` | 55% |
| `PINNING` | 65% |
| `YOUNG_FRUITING` | 75% |
| `MATURATION` | 90% |
| `HARVEST_READY` | 95% |
| `HARVESTING` | 98% |
| `COMPLETED` | 100% |

## Quy tắc vận hành chéo luồng

1. Không được bỏ qua thanh toán để kích hoạt/farm xử lý phiên nuôi.
2. Không được gán khay trừ khi phôi đã qua giai đoạn và trạng thái `READY_FOR_CULTIVATION`.
3. Không được thu hoạch nếu còn issue chất lượng hoặc severity `HIGH` chưa resolve.
4. Không được thay đổi phương thức nhận sau khi harvest hoặc shipment đã được bàn giao.
5. Không được tuyên bố thanh toán thành công chỉ từ redirect; PayOS webhook hoặc payment sync là nguồn xác nhận.
6. Socket.IO chỉ là tín hiệu làm mới UI. REST và database là nguồn dữ liệu cuối.
7. Mọi thay đổi tồn kho, reservation, session, payment, shipment và consultation cần được xem qua REST sau khi transaction commit.
