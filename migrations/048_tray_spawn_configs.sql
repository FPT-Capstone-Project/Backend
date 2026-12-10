BEGIN;

CREATE TABLE IF NOT EXISTS public.tray_spawn_configs (
  config_id SMALLINT PRIMARY KEY DEFAULT 1,
  spawn_count_per_tray INTEGER NOT NULL DEFAULT 2,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_tray_spawn_config_singleton CHECK (config_id = 1),
  CONSTRAINT chk_tray_spawn_count CHECK (spawn_count_per_tray > 0)
);

INSERT INTO public.tray_spawn_configs (config_id, spawn_count_per_tray)
VALUES (1, 2)
ON CONFLICT (config_id) DO NOTHING;

ALTER TABLE public.tray_reservations
  ADD COLUMN IF NOT EXISTS spawn_count_per_tray INTEGER NOT NULL DEFAULT 2;

ALTER TABLE public.tray_reservations
  DROP CONSTRAINT IF EXISTS chk_tray_reservation_spawn_count;

ALTER TABLE public.tray_reservations
  ADD CONSTRAINT chk_tray_reservation_spawn_count
  CHECK (spawn_count_per_tray > 0);

ALTER TABLE public.tray_reservations
  DROP CONSTRAINT IF EXISTS tray_reservations_spawn_quantity_check;

ALTER TABLE public.tray_reservations
  ADD CONSTRAINT tray_reservations_spawn_quantity_check
  CHECK (
    spawn_quantity = quantity * spawn_count_per_tray
    OR (status = 'CONSUMED' AND spawn_quantity = quantity * 3)
  );

COMMIT;
