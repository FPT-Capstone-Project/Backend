UPDATE public.cultivation_progress
SET description = 'Đã tự động xác nhận sẵn sàng thu hoạch'
WHERE description = 'Harvest readiness confirmed automatically';

UPDATE public.cultivation_progress
SET description = 'Giai đoạn phôi đã chuyển sang sẵn sàng trồng'
WHERE description = 'Spawn stage changed to READY_FOR_CULTIVATION';

UPDATE public.cultivation_progress
SET description = 'Giai đoạn phôi đã chuyển sang sốc nhiệt'
WHERE description = 'Spawn stage changed to THERMAL_SHOCK';

UPDATE public.cultivation_progress
SET description = 'Giai đoạn phôi đã chuyển sang ủ/nghỉ'
WHERE description = 'Spawn stage changed to SPAWN_RESTING';

UPDATE public.cultivation_progress
SET description = 'Giai đoạn phôi đã chuyển sang phát triển sợi nấm'
WHERE description = 'Spawn stage changed to MYCELIAL_DEVELOPMENT';

UPDATE public.cultivation_progress
SET description = 'Giai đoạn phôi đã chuyển sang chờ xử lý'
WHERE description = 'Spawn stage changed to PENDING';

UPDATE public.cultivation_progress
SET description = 'Đã phân bổ spawn sau thanh toán; đang chờ trang trại xác nhận'
WHERE description = 'Spawn allocated after payment; awaiting farm acceptance';

UPDATE public.cultivation_session_trays
SET notes = 'Đang chờ vệ sinh sau khi bàn giao thu hoạch'
WHERE notes IN (
  'Awaiting sanitation after harvest',
  'Awaiting sanitation after harvest handover'
);
