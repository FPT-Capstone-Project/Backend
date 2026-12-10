# API cấu hình số phôi trên mỗi khay

Tài liệu dành cho Admin và frontend tích hợp chức năng xem/cập nhật số phôi dùng chung cho tất cả khay.

## Điều kiện trước khi dùng

Database phải được cập nhật bằng migration `048_tray_spawn_configs.sql`. Nếu chưa chạy migration, API hoặc luồng đặt hàng có thể báo lỗi do thiếu bảng/cột hoặc constraint cũ vẫn giới hạn số phôi ở mức 2.

API hiện có ở backend; giao diện cấu hình cần được frontend triển khai.

## Quyền truy cập

- Cả hai endpoint đều yêu cầu JWT hợp lệ.
- Chỉ tài khoản Admin (`role_id = 1`) được xem và cập nhật cấu hình.
- Gửi token trong header:

```http
Authorization: Bearer <accessToken>
```

`accessToken` là token nhận được từ API đăng nhập của ứng dụng.

## Endpoint

| Method | URL | Mục đích |
|---|---|---|
| `GET` | `/api/tray-spawn-config` | Lấy số phôi/khay hiện tại |
| `PUT` | `/api/tray-spawn-config` | Cập nhật số phôi/khay dùng chung |

### Lấy cấu hình hiện tại

```http
GET /api/tray-spawn-config
Authorization: Bearer <accessToken>
```

Response `200`:

```json
{
  "data": {
    "config_id": 1,
    "spawn_count_per_tray": 2,
    "updated_at": "2026-12-10T12:00:00.000Z"
  }
}
```

### Cập nhật cấu hình

Gửi số nguyên dương trong `spawnCountPerTray`. Backend cũng chấp nhận tên trường `spawn_count_per_tray`, nhưng frontend nên dùng camelCase.

```http
PUT /api/tray-spawn-config
Authorization: Bearer <accessToken>
Content-Type: application/json
```

```json
{
  "spawnCountPerTray": 4
}
```

Response `200`:

```json
{
  "message": "Tray spawn config updated successfully",
  "data": {
    "config_id": 1,
    "spawn_count_per_tray": 4,
    "updated_at": "2026-12-10T12:30:00.000Z"
  }
}
```

Backend từ chối giá trị không phải số nguyên dương hoặc lớn hơn giới hạn kiểu `INTEGER` của PostgreSQL.

### Lỗi có thể gặp

| HTTP | Ý nghĩa |
|---|---|
| `400` | Body không hợp lệ, thiếu trường hoặc số phôi không phải số nguyên dương |
| `401` | Thiếu/sai JWT |
| `403` | Tài khoản không phải Admin |
| `500` | Database chưa có cấu hình hoặc gặp lỗi máy chủ |

Lỗi thông thường có dạng:

```json
{
  "message": "spawnCountPerTray must be a positive integer"
}
```

## Tích hợp vào frontend

### 1. Thêm mục cấu hình cho Admin

Đặt một trường số trong trang cài đặt/quản trị, ví dụ:

```jsx
<label htmlFor="spawnCountPerTray">Số phôi trên mỗi khay</label>
<input
  id="spawnCountPerTray"
  type="number"
  min="1"
  step="1"
  value={spawnCountPerTray}
  onChange={(event) => setSpawnCountPerTray(event.target.value)}
/>
<button type="button" onClick={saveConfig} disabled={loading || saving}>
  Lưu cấu hình
</button>
```

Chỉ render mục này cho Admin. Backend vẫn kiểm tra quyền, vì kiểm tra role ở frontend không thay thế xác thực phía server.

### 2. Tải cấu hình khi mở trang

```js
async function loadTraySpawnConfig(accessToken) {
  const response = await fetch(`${API_BASE_URL}/api/tray-spawn-config`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.message || 'Không thể tải cấu hình số phôi/khay');
  }

  return body.data;
}
```

Dùng `data.spawn_count_per_tray` làm giá trị ban đầu của input. Giá trị này là nguồn dữ liệu chính; không hard-code `2` ở frontend.

### 3. Lưu thay đổi

```js
async function updateTraySpawnConfig(accessToken, spawnCountPerTray) {
  const value = Number(spawnCountPerTray);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error('Số phôi trên mỗi khay phải là số nguyên dương');
  }

  const response = await fetch(`${API_BASE_URL}/api/tray-spawn-config`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ spawnCountPerTray: value }),
  });

  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.message || 'Không thể cập nhật cấu hình số phôi/khay');
  }

  return body.data;
}
```

Sau khi lưu thành công, cập nhật UI bằng `body.data.spawn_count_per_tray` (hoặc tải lại bằng GET), rồi hiển thị thông báo thành công. Nếu response không thành công, hiển thị `message` để Admin biết nguyên nhân; không cập nhật UI như thể lưu thành công.

### 4. Ví dụ React tối giản

Ví dụ giả định ứng dụng đã có `API_BASE_URL` và `accessToken` từ luồng đăng nhập:

```jsx
import { useEffect, useState } from 'react';

export function TraySpawnConfigForm({ API_BASE_URL, accessToken }) {
  const [spawnCountPerTray, setSpawnCountPerTray] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    let active = true;

    async function load() {
      setLoading(true);
      setError('');
      try {
        const response = await fetch(`${API_BASE_URL}/api/tray-spawn-config`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.message || 'Không thể tải cấu hình');
        if (active) setSpawnCountPerTray(String(body.data.spawn_count_per_tray));
      } catch (requestError) {
        if (active) setError(requestError.message);
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [API_BASE_URL, accessToken]);

  async function saveConfig(event) {
    event.preventDefault();
    setError('');
    setSuccess('');

    const value = Number(spawnCountPerTray);
    if (!Number.isSafeInteger(value) || value <= 0) {
      setError('Số phôi trên mỗi khay phải là số nguyên dương');
      return;
    }

    setSaving(true);
    try {
      const response = await fetch(`${API_BASE_URL}/api/tray-spawn-config`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ spawnCountPerTray: value }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || 'Không thể cập nhật cấu hình');

      setSpawnCountPerTray(String(body.data.spawn_count_per_tray));
      setSuccess('Đã cập nhật cấu hình số phôi trên mỗi khay');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={saveConfig}>
      <label htmlFor="spawnCountPerTray">Số phôi trên mỗi khay</label>
      <input
        id="spawnCountPerTray"
        type="number"
        min="1"
        step="1"
        value={spawnCountPerTray}
        onChange={(event) => setSpawnCountPerTray(event.target.value)}
        disabled={loading || saving}
        required
      />
      <button type="submit" disabled={loading || saving}>
        {saving ? 'Đang lưu...' : 'Lưu cấu hình'}
      </button>
      {loading && <p>Đang tải cấu hình...</p>}
      {error && <p role="alert">{error}</p>}
      {success && <p role="status">{success}</p>}
    </form>
  );
}
```

## Ảnh hưởng đến đơn hàng

- Cấu hình áp dụng chung cho tất cả khay và chỉ ảnh hưởng đến reservation/đơn mới.
- Backend lưu `spawn_count_per_tray` vào từng reservation. Thanh toán và các bước sau dùng giá trị đã lưu ở reservation đó.
- Đơn/reservation đang có vẫn giữ số phôi được chụp lại lúc tạo; đổi cấu hình không tự cập nhật đơn cũ.
- Frontend không cần tự tính số phôi để gửi khi tạo đơn. Backend tự lấy cấu hình hiện tại để kiểm tra tồn kho và giữ phôi.
