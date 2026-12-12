-- =====================================================
-- PostgreSQL schema: Mushroom cultivation & IoT control
-- Thứ tự tạo bảng đã được sắp xếp theo phụ thuộc FK
-- =====================================================

BEGIN;

-- ---------- RBAC ----------
CREATE TABLE public.roles (
  role_id     SERIAL PRIMARY KEY,
  role_name   VARCHAR NOT NULL UNIQUE,
  description TEXT
);

CREATE TABLE public.permissions (
  permission_id   SERIAL PRIMARY KEY,
  permission_name VARCHAR NOT NULL UNIQUE,
  description     TEXT
);

CREATE TABLE public.role_permissions (
  role_id       INTEGER NOT NULL,
  permission_id INTEGER NOT NULL,
  CONSTRAINT role_permissions_pkey PRIMARY KEY (role_id, permission_id),
  CONSTRAINT fk_role_permissions_role
    FOREIGN KEY (role_id) REFERENCES public.roles(role_id),
  CONSTRAINT fk_role_permissions_permission
    FOREIGN KEY (permission_id) REFERENCES public.permissions(permission_id)
);

-- ---------- USERS ----------
CREATE TABLE public.users (
  user_id           SERIAL PRIMARY KEY,
  role_id           INTEGER NOT NULL,
  email             VARCHAR NOT NULL UNIQUE,
  password_hash     TEXT NOT NULL,
  full_name         VARCHAR NOT NULL,
  phone             VARCHAR,
  address           TEXT,
  delivery_address_details JSONB,
  status            VARCHAR NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE', 'BLOCKED')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  is_email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  otp_code          VARCHAR,
  otp_type          VARCHAR
    CHECK (otp_type IS NULL OR otp_type IN ('REGISTRATION', 'FORGOT_PASSWORD', 'CHANGE_PASSWORD')),
  otp_expires_at    TIMESTAMPTZ,
  otp_attempts      INTEGER NOT NULL DEFAULT 0 CHECK (otp_attempts >= 0),
  otp_last_sent_at  TIMESTAMPTZ,
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES public.roles(role_id)
);

CREATE TABLE public.refresh_tokens (
   refresh_token_id BIGSERIAL PRIMARY KEY,

   user_id INTEGER NOT NULL,

   token_hash TEXT NOT NULL UNIQUE,

   token_family UUID NOT NULL,

   device_name VARCHAR(255),

   user_agent TEXT,

   ip_address INET,

   expires_at TIMESTAMPTZ NOT NULL,

   revoked_at TIMESTAMPTZ DEFAULT NULL,

   replaced_by_token_id BIGINT DEFAULT NULL,

   created_at TIMESTAMPTZ
       NOT NULL DEFAULT CURRENT_TIMESTAMP,

   last_used_at TIMESTAMPTZ DEFAULT NULL,

   CONSTRAINT fk_refresh_tokens_user
       FOREIGN KEY (user_id)
       REFERENCES public.users(user_id)
       ON DELETE CASCADE,

   CONSTRAINT fk_refresh_tokens_replaced
       FOREIGN KEY (replaced_by_token_id)
       REFERENCES public.refresh_tokens(refresh_token_id)
       ON DELETE SET NULL
);

-- Index tìm kiếm theo user
CREATE INDEX idx_refresh_tokens_user_id
ON public.refresh_tokens(user_id);

-- Index quản lý các token cùng phiên
CREATE INDEX idx_refresh_tokens_family
ON public.refresh_tokens(token_family);

-- Index tìm token còn hiệu lực
CREATE INDEX idx_refresh_tokens_active
ON public.refresh_tokens(user_id, expires_at)
WHERE revoked_at IS NULL;

-- ---------- MUSHROOM ----------
CREATE TABLE public.mushroom_types (
  mushroom_type_id SERIAL PRIMARY KEY,
  name             VARCHAR NOT NULL UNIQUE,
  description      TEXT,
  growing_days     INTEGER NOT NULL CHECK (growing_days > 0),
  price            NUMERIC NOT NULL DEFAULT 0 CHECK (price >= 0),
  image_url        TEXT,
  status           VARCHAR NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.mushroom_conditions (
  condition_id     SERIAL PRIMARY KEY,
  mushroom_type_id INTEGER NOT NULL,
  temperature_min  NUMERIC,
  temperature_max  NUMERIC,
  humidity_min     NUMERIC,
  humidity_max     NUMERIC,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_mushroom_conditions_type
    FOREIGN KEY (mushroom_type_id) REFERENCES public.mushroom_types(mushroom_type_id)
);

CREATE TABLE public.rental_packages (
  package_id    SERIAL PRIMARY KEY,
  package_name  VARCHAR NOT NULL,
  description   TEXT,
  duration_days INTEGER NOT NULL CHECK (duration_days > 0),
  price         NUMERIC NOT NULL CHECK (price >= 0),
  status        VARCHAR NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE'))
);

-- ---------- ROOMS ----------
CREATE TABLE public.cultivation_rooms (
  room_id     SERIAL PRIMARY KEY,
  room_code   VARCHAR NOT NULL UNIQUE,
  room_name   VARCHAR NOT NULL,
  description TEXT,
  capacity    INTEGER NOT NULL DEFAULT 0 CHECK (capacity >= 0),
  status      VARCHAR NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE', 'MAINTENANCE')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------- IOT MASTERS (cần trước cultivation_floors) ----------
CREATE TABLE public.iot_masters (
  id                  SERIAL PRIMARY KEY,
  master_identifier   VARCHAR NOT NULL UNIQUE
    CHECK (master_identifier ~ '^[A-Za-z0-9_-]{1,64}$'),
  cultivation_room_id INTEGER,
  reported_status     VARCHAR CHECK (reported_status IN ('online', 'offline')),
  status_received_at  TIMESTAMPTZ,
  status_retained     BOOLEAN,
  last_seen_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  light_ssr_channel   INTEGER CHECK (light_ssr_channel BETWEEN 1 AND 8),
  CONSTRAINT iot_masters_cultivation_room_id_fkey
    FOREIGN KEY (cultivation_room_id) REFERENCES public.cultivation_rooms(room_id)
);

CREATE TABLE public.cultivation_floors (
  floor_id            SERIAL PRIMARY KEY,
  room_id             INTEGER NOT NULL,
  floor_number        INTEGER NOT NULL CHECK (floor_number > 0),
  floor_name          TEXT NOT NULL,
  master_id           INTEGER NOT NULL,
  node_address        INTEGER NOT NULL CHECK (node_address BETWEEN 1 AND 247),
  misting_ssr_channel INTEGER NOT NULL CHECK (misting_ssr_channel BETWEEN 1 AND 8),
  status              TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  total_rows          SMALLINT,
  total_columns       SMALLINT,
  CONSTRAINT cultivation_floors_room_id_fkey
    FOREIGN KEY (room_id) REFERENCES public.cultivation_rooms(room_id),
  CONSTRAINT cultivation_floors_master_id_fkey
    FOREIGN KEY (master_id) REFERENCES public.iot_masters(id),
  -- Allows tray positions and trays to verify that a floor belongs to its room.
  CONSTRAINT cultivation_floors_floor_room_uk UNIQUE (floor_id, room_id)
);

CREATE TABLE public.tray_positions (
  position_id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  floor_id      INTEGER NOT NULL,
  room_id       INTEGER NOT NULL,
  row_number    INTEGER NOT NULL CHECK (row_number > 0),
  column_number INTEGER NOT NULL CHECK (column_number > 0),
  status        VARCHAR NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'MAINTENANCE', 'INACTIVE')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT tray_positions_floor_room_fk
    FOREIGN KEY (floor_id, room_id)
    REFERENCES public.cultivation_floors (floor_id, room_id),
  CONSTRAINT tray_positions_position_floor_room_uk
    UNIQUE (position_id, floor_id, room_id)
);

CREATE TABLE public.cultivation_trays (
  tray_id     SERIAL PRIMARY KEY,
  room_id     INTEGER NOT NULL,
  tray_code   VARCHAR NOT NULL UNIQUE,
  tray_name   VARCHAR,
  qr_token    TEXT,
  status      VARCHAR NOT NULL DEFAULT 'AVAILABLE'
    CHECK (status IN ('AVAILABLE', 'OCCUPIED', 'MAINTENANCE', 'INACTIVE')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  floor_id    INTEGER,
  position_id INTEGER UNIQUE,
  CONSTRAINT fk_trays_room
    FOREIGN KEY (room_id) REFERENCES public.cultivation_rooms(room_id),
  CONSTRAINT trays_floor_room_fk
    FOREIGN KEY (floor_id, room_id)
    REFERENCES public.cultivation_floors (floor_id, room_id),
  CONSTRAINT trays_position_floor_room_fk
    FOREIGN KEY (position_id, floor_id, room_id)
    REFERENCES public.tray_positions (position_id, floor_id, room_id),
  CONSTRAINT trays_position_requires_floor_check
    CHECK (position_id IS NULL OR floor_id IS NOT NULL)
);

-- ---------- ORDERS ----------
CREATE TABLE public.orders (
  order_id       SERIAL PRIMARY KEY,
  user_id        INTEGER NOT NULL,
  subtotal       NUMERIC NOT NULL DEFAULT 0,
  discount       NUMERIC NOT NULL DEFAULT 0,
  shipping_fee   NUMERIC NOT NULL DEFAULT 0,
  total_amount   NUMERIC NOT NULL DEFAULT 0,
  status         VARCHAR NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'CONFIRMED', 'PROCESSING', 'COMPLETED', 'CANCELLED')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  payment_status VARCHAR NOT NULL DEFAULT 'UNPAID'
    CHECK (payment_status IN ('UNPAID', 'PENDING', 'PAID', 'FAILED', 'REFUND_PENDING', 'REFUNDED')),
  CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES public.users(user_id)
);

CREATE TABLE public.order_items (
  order_item_id     SERIAL PRIMARY KEY,
  order_id          INTEGER NOT NULL,
  rental_package_id INTEGER,
  mushroom_type_id  INTEGER,
  quantity          INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price        NUMERIC NOT NULL,
  total_price       NUMERIC NOT NULL,
  CONSTRAINT fk_order_items_order
    FOREIGN KEY (order_id) REFERENCES public.orders(order_id),
  CONSTRAINT fk_order_items_package
    FOREIGN KEY (rental_package_id) REFERENCES public.rental_packages(package_id),
  CONSTRAINT fk_order_items_mushroom
    FOREIGN KEY (mushroom_type_id) REFERENCES public.mushroom_types(mushroom_type_id)
);

CREATE TABLE public.payments (
  payment_id          SERIAL PRIMARY KEY,
  order_id            INTEGER NOT NULL,
  amount              NUMERIC NOT NULL CHECK (amount >= 0),
  payment_method      VARCHAR NOT NULL,
  transaction_code    VARCHAR,
  status              VARCHAR NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'PAID', 'FAILED', 'REFUNDED', 'CANCELLED')),
  paid_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  payos_payment_link_id TEXT,
  payos_checkout_url  TEXT,
  payos_qr_code       TEXT,
  expires_at          TIMESTAMPTZ,
  CONSTRAINT fk_payments_order FOREIGN KEY (order_id) REFERENCES public.orders(order_id)
);

CREATE TABLE public.shipments (
  shipment_id     SERIAL PRIMARY KEY,
  order_id        INTEGER NOT NULL,
  address         TEXT NOT NULL,
  recipient_name  VARCHAR(150) NOT NULL,
  recipient_phone VARCHAR(30) NOT NULL,
  shipping_fee    NUMERIC(12, 2) NOT NULL DEFAULT 0,
  carrier         VARCHAR(100),
  tracking_code   VARCHAR(150),
  status          VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  shipped_at      TIMESTAMPTZ,
  delivered_at    TIMESTAMPTZ,
  CONSTRAINT fk_shipments_order FOREIGN KEY (order_id) REFERENCES public.orders(order_id),
  CONSTRAINT chk_shipment_dates CHECK (
    delivered_at IS NULL OR shipped_at IS NULL OR delivered_at >= shipped_at
  ),
  CONSTRAINT chk_shipping_fee CHECK (shipping_fee >= 0),
  CONSTRAINT shipments_status_check
    CHECK (status IN ('PENDING', 'SHIPPED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED', 'RETURNED'))
);

-- ---------- CULTIVATION ----------
CREATE TABLE public.spawn_inventory (
  inventory_id     SERIAL PRIMARY KEY,
  mushroom_type_id INTEGER NOT NULL UNIQUE
    REFERENCES public.mushroom_types(mushroom_type_id),
  quantity         NUMERIC NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.cultivation_sessions (
  session_id       SERIAL PRIMARY KEY,
  mushroom_type_id INTEGER NOT NULL,
  start_at         TIMESTAMPTZ NOT NULL,
  end_at           TIMESTAMPTZ,
  duration_days    INTEGER CHECK (duration_days IS NULL OR duration_days > 0),
  status           VARCHAR NOT NULL DEFAULT 'PENDING',
  harvest_status   VARCHAR NOT NULL DEFAULT 'NOT_READY',
  harvest_date     DATE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  order_item_id    INTEGER NOT NULL REFERENCES public.order_items(order_item_id),
  CONSTRAINT chk_cultivation_session_harvest_status
    CHECK (harvest_status IN ('NOT_READY', 'HARVEST_READY')),
  CONSTRAINT fk_sessions_mushroom
    FOREIGN KEY (mushroom_type_id) REFERENCES public.mushroom_types(mushroom_type_id)
);

-- ---------- CULTIVATION ENVIRONMENT HISTORY ----------
CREATE TABLE IF NOT EXISTS public.cultivation_environment_history (
  history_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id INTEGER NOT NULL,
  floor_id INTEGER NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  growth_stage VARCHAR(100) NOT NULL DEFAULT 'UNKNOWN',
  temperature_avg DOUBLE PRECISION,
  humidity_avg DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_env_session
    FOREIGN KEY (session_id) REFERENCES public.cultivation_sessions(session_id),
  CONSTRAINT fk_env_floor
    FOREIGN KEY (floor_id) REFERENCES public.cultivation_floors(floor_id),
  CONSTRAINT uq_env_session_floor_period
    UNIQUE (session_id, floor_id, period_start),
  CONSTRAINT chk_env_period
    CHECK (period_end > period_start)
);

CREATE INDEX IF NOT EXISTS idx_env_session_period
  ON public.cultivation_environment_history (session_id, period_start DESC);

CREATE INDEX IF NOT EXISTS idx_env_floor_period
  ON public.cultivation_environment_history (floor_id, period_start DESC);

ALTER TABLE public.cultivation_sessions
  ADD CONSTRAINT chk_session_status CHECK (status IN (
    'PENDING',
    'SPAWN_RESTING',
    'MYCELIAL_DEVELOPMENT',
    'THERMAL_SHOCK',
    'READY_FOR_CULTIVATION',
    'CULTIVATING',
    'HARVEST_READY',
    'HARVESTING',
    'COMPLETED',
    'CANCELLED'
  )) NOT VALID;

CREATE TABLE public.spawn_inspections (
  inspection_id        BIGSERIAL PRIMARY KEY,
  session_id           BIGINT NOT NULL REFERENCES public.cultivation_sessions(session_id),
  inspected_by         BIGINT NOT NULL REFERENCES public.users(user_id),
  stage                VARCHAR(50) NOT NULL,
  total_checked        INTEGER NOT NULL,
  normal_quantity      INTEGER NOT NULL DEFAULT 0,
  warning_quantity     INTEGER NOT NULL DEFAULT 0,
  abnormal_quantity    INTEGER NOT NULL DEFAULT 0,
  condition            VARCHAR(30) NOT NULL,
  notes                TEXT,
  replacement_quantity INTEGER NOT NULL DEFAULT 0,
  next_check_at        TIMESTAMPTZ,
  inspected_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_si_stage CHECK (stage IN ('RESTING', 'MYCELIAL_DEVELOPMENT', 'THERMAL_SHOCK')),
  CONSTRAINT chk_si_condition CHECK (condition IN ('NORMAL', 'WARNING', 'ABNORMAL')),
  CONSTRAINT chk_si_total CHECK (total_checked > 0),
  CONSTRAINT chk_si_nonneg CHECK (
    normal_quantity >= 0 AND warning_quantity >= 0
    AND abnormal_quantity >= 0 AND replacement_quantity >= 0
  ),
  CONSTRAINT chk_si_sum CHECK (normal_quantity + warning_quantity + abnormal_quantity = total_checked),
  CONSTRAINT chk_si_replace CHECK (replacement_quantity <= abnormal_quantity),
  CONSTRAINT chk_si_next CHECK (next_check_at IS NULL OR next_check_at >= inspected_at)
);

CREATE INDEX idx_si_session_inspected ON public.spawn_inspections (session_id, inspected_at DESC);
CREATE INDEX idx_si_abnormal ON public.spawn_inspections (inspected_at DESC) WHERE abnormal_quantity > 0;

CREATE TABLE public.spawn_inspection_images (
  image_id      BIGSERIAL PRIMARY KEY,
  inspection_id BIGINT NOT NULL REFERENCES public.spawn_inspections(inspection_id) ON DELETE CASCADE,
  image_url     TEXT NOT NULL,
  caption       TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sii_inspection ON public.spawn_inspection_images (inspection_id);

CREATE TABLE public.inventory_transactions (
  transaction_id   SERIAL PRIMARY KEY,
  inventory_id     INTEGER NOT NULL REFERENCES public.spawn_inventory(inventory_id),
  session_id       INTEGER REFERENCES public.cultivation_sessions(session_id),
  transaction_type VARCHAR NOT NULL
    CHECK (transaction_type IN ('IN', 'OUT', 'ADJUST')),
  quantity         NUMERIC NOT NULL,
  quantity_before  NUMERIC NOT NULL,
  quantity_after   NUMERIC NOT NULL,
  notes            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.cultivation_progress (
  progress_id           SERIAL PRIMARY KEY,
  session_id            INTEGER NOT NULL,
  current_stage         VARCHAR NOT NULL,
  condition             VARCHAR(500),
  progress_percent      NUMERIC NOT NULL DEFAULT 0
    CHECK (progress_percent >= 0 AND progress_percent <= 100),
  start_date            DATE,
  expected_harvest_date DATE,
  description           TEXT,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_progress_session
    FOREIGN KEY (session_id) REFERENCES public.cultivation_sessions(session_id)
);

CREATE TABLE public.cultivation_progress_configs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  mushroom_type_id INTEGER NOT NULL,
  stage_code VARCHAR(50) NOT NULL,
  progress_percent SMALLINT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_progress_configs_mushroom
    FOREIGN KEY (mushroom_type_id)
    REFERENCES public.mushroom_types(mushroom_type_id)
    ON UPDATE CASCADE
    ON DELETE CASCADE,
  CONSTRAINT uq_progress_config_mushroom_stage
    UNIQUE (mushroom_type_id, stage_code),
  CONSTRAINT chk_progress_config_percent
    CHECK (progress_percent BETWEEN 0 AND 100),
  CONSTRAINT chk_progress_config_stage
    CHECK (stage_code IN (
      'PENDING', 'SPAWN_PENDING', 'SPAWN_RESTING', 'MYCELIAL_DEVELOPMENT',
      'THERMAL_SHOCK', 'READY_FOR_CULTIVATION', 'CULTIVATING',
      'FRUITING_INITIATION', 'PINNING', 'YOUNG_FRUITING', 'MATURATION',
      'HARVEST_READY', 'HARVESTING', 'COMPLETED'
    ))
);
CREATE INDEX idx_progress_configs_mushroom_type
  ON public.cultivation_progress_configs(mushroom_type_id);
CREATE INDEX idx_progress_configs_stage
  ON public.cultivation_progress_configs(stage_code);

CREATE TABLE public.cultivation_session_trays (
  session_tray_id SERIAL PRIMARY KEY,
  session_id      INTEGER NOT NULL REFERENCES public.cultivation_sessions(session_id),
  tray_id         INTEGER NOT NULL REFERENCES public.cultivation_trays(tray_id),
  assigned_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status          VARCHAR NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RELEASED')),
  notes           TEXT
);

CREATE TABLE public.tray_spawn_configs (
  config_id SMALLINT PRIMARY KEY DEFAULT 1,
  spawn_count_per_tray INTEGER NOT NULL DEFAULT 2,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_tray_spawn_config_singleton CHECK (config_id = 1),
  CONSTRAINT chk_tray_spawn_count CHECK (spawn_count_per_tray > 0)
);

INSERT INTO public.tray_spawn_configs (config_id, spawn_count_per_tray)
VALUES (1, 2)
ON CONFLICT (config_id) DO NOTHING;

CREATE TABLE public.tray_reservations (
  reservation_id SERIAL PRIMARY KEY,
  order_item_id  INTEGER NOT NULL REFERENCES public.order_items(order_item_id),
  quantity       INTEGER NOT NULL CHECK (quantity > 0),
  spawn_quantity INTEGER NOT NULL,
  spawn_count_per_tray INTEGER NOT NULL DEFAULT 2,
  status         VARCHAR NOT NULL DEFAULT 'HELD'
    CHECK (status IN ('HELD', 'CONSUMED', 'RELEASED', 'EXPIRED')),
  expires_at     TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  released_at    TIMESTAMPTZ,
  CONSTRAINT chk_tray_reservation_spawn_count CHECK (spawn_count_per_tray > 0),
  CONSTRAINT tray_reservations_spawn_quantity_check
    CHECK (spawn_quantity = quantity * spawn_count_per_tray
      OR (status = 'CONSUMED' AND spawn_quantity = quantity * 3))
);

CREATE TABLE public.harvest_requests (
  harvest_request_id SERIAL PRIMARY KEY,
  session_id         INTEGER NOT NULL UNIQUE REFERENCES public.cultivation_sessions(session_id),
  harvest_method     VARCHAR NOT NULL CHECK (harvest_method IN ('PICKUP', 'DELIVERY')),
  scheduled_at       TIMESTAMPTZ,
  status             VARCHAR NOT NULL DEFAULT 'PENDING',
  customer_note      TEXT,
  delivery_address   TEXT,
  delivery_address_snapshot JSONB,
  confirmed_at       TIMESTAMPTZ,
  completed_at       TIMESTAMPTZ
);

CREATE TABLE public.cultivation_inspections (
  inspection_id      SERIAL PRIMARY KEY,
  session_tray_id    INTEGER NOT NULL REFERENCES public.cultivation_session_trays(session_tray_id),
  inspected_by       INTEGER NOT NULL REFERENCES public.users(user_id),
  inspection_date    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  tray_condition     VARCHAR,
  mushroom_condition VARCHAR,
  growth_status      VARCHAR(50),
  notes              TEXT,
  CONSTRAINT cultivation_inspections_growth_status_check
    CHECK (
      growth_status IS NULL
      OR growth_status IN (
        'FRUITING_INITIATION',
        'THERMAL_SHOCK',
        'PINNING',
        'YOUNG_FRUITING',
        'MATURATION'
      )
    )
);

CREATE TABLE public.cultivation_inspection_images (
  image_id      SERIAL PRIMARY KEY,
  inspection_id INTEGER NOT NULL REFERENCES public.cultivation_inspections(inspection_id),
  image_url     TEXT NOT NULL,
  caption       VARCHAR,
  uploaded_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE public.harvests (
  harvest_id         SERIAL PRIMARY KEY,
  harvest_date       DATE NOT NULL,
  quality_grade      VARCHAR,
  notes              TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  harvest_request_id INTEGER REFERENCES public.harvest_requests(harvest_request_id),
  session_tray_id    INTEGER REFERENCES public.cultivation_session_trays(session_tray_id),
  harvested_by       INTEGER REFERENCES public.users(user_id),
  total_weight_kg    NUMERIC,
  usable_weight_kg   NUMERIC,
  rejected_weight_kg NUMERIC DEFAULT 0,
  images             JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE public.cameras (
  camera_id   SERIAL PRIMARY KEY,
  room_id     INTEGER NOT NULL,
  floor_id    INTEGER,
  camera_code VARCHAR NOT NULL UNIQUE,
  camera_name VARCHAR NOT NULL,
  stream_url  TEXT,
  status      VARCHAR NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE', 'OFFLINE')),
  CONSTRAINT fk_cameras_room FOREIGN KEY (room_id) REFERENCES public.cultivation_rooms(room_id),
  CONSTRAINT fk_cameras_floor_room
    FOREIGN KEY (floor_id, room_id)
    REFERENCES public.cultivation_floors(floor_id, room_id)
    ON DELETE RESTRICT,
  CONSTRAINT uq_cameras_floor UNIQUE (floor_id)
);

CREATE TABLE public.automatic_capture_configs (
  config_id       SERIAL PRIMARY KEY,
  camera_id       INTEGER NOT NULL UNIQUE,
  capture_times   TIME[] NOT NULL DEFAULT ARRAY['08:00:00'::TIME],
  timezone        VARCHAR(50) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  is_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  last_capture_at TIMESTAMPTZ,
  next_capture_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_capture_config_camera
    FOREIGN KEY (camera_id)
    REFERENCES public.cameras(camera_id)
    ON DELETE CASCADE
);

CREATE TABLE public.automatic_capture_logs (
  log_id        SERIAL PRIMARY KEY,
  camera_id     INTEGER NOT NULL,
  image_url     TEXT,
  public_id     TEXT,
  scheduled_at  TIMESTAMPTZ NOT NULL,
  captured_at   TIMESTAMPTZ,
  status        VARCHAR(30) NOT NULL DEFAULT 'PROCESSING',
  total_trays   INTEGER NOT NULL DEFAULT 0,
  success_trays INTEGER NOT NULL DEFAULT 0,
  failed_trays  INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_capture_log_camera
    FOREIGN KEY (camera_id)
    REFERENCES public.cameras(camera_id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_capture_log_status
    CHECK (status IN ('PROCESSING', 'SUCCESS', 'PARTIAL_SUCCESS', 'FAILED'))
);

ALTER TABLE public.cultivation_inspections
  ADD COLUMN source VARCHAR(30) NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN capture_log_id INTEGER,
  ADD COLUMN captured_at TIMESTAMPTZ,
  ADD CONSTRAINT fk_inspection_capture_log
    FOREIGN KEY (capture_log_id)
    REFERENCES public.automatic_capture_logs(log_id),
  ADD CONSTRAINT chk_inspection_source
    CHECK (source IN ('MANUAL', 'AUTO'));

CREATE INDEX idx_capture_logs_camera_date
  ON public.automatic_capture_logs(camera_id, captured_at DESC);
CREATE UNIQUE INDEX uq_camera_scheduled_capture
  ON public.automatic_capture_logs(camera_id, scheduled_at);
CREATE INDEX idx_inspections_capture_log
  ON public.cultivation_inspections(capture_log_id);

CREATE TABLE public.notifications (
  notification_id   SERIAL PRIMARY KEY,
  user_id           INTEGER NOT NULL,
  notification_type VARCHAR NOT NULL,
  title             VARCHAR NOT NULL,
  message           TEXT NOT NULL,
  is_read           BOOLEAN NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  read_at           TIMESTAMPTZ,
  created_by        INTEGER,
  reference_type    VARCHAR,
  reference_id      INTEGER,
  CONSTRAINT fk_notifications_user
    FOREIGN KEY (user_id) REFERENCES public.users(user_id),
  CONSTRAINT notifications_created_by_fkey
    FOREIGN KEY (created_by) REFERENCES public.users(user_id)
);

CREATE TABLE public.cultivation_issues (
  issue_id       SERIAL PRIMARY KEY,
  session_tray_id INTEGER
    REFERENCES public.cultivation_session_trays(session_tray_id),
  inspection_id  INTEGER REFERENCES public.cultivation_inspections(inspection_id),
  spawn_inspection_id BIGINT REFERENCES public.spawn_inspections(inspection_id),
  reported_by    INTEGER NOT NULL REFERENCES public.users(user_id),
  issue_type     VARCHAR NOT NULL,
  title          VARCHAR NOT NULL,
  description    TEXT,
  severity       VARCHAR CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH')),
  status         VARCHAR NOT NULL DEFAULT 'OPEN'
    CHECK (status IN (
      'OPEN', 'WAITING_EXPERT', 'IN_PROGRESS', 'MONITORING',
      'WAITING_REVIEW', 'RESOLVED'
    )),
  action_taken   TEXT,
  next_action    TEXT,
  reported_stage TEXT,
  environment_snapshot JSONB,
  reported_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at    TIMESTAMPTZ,
  resolved_by    INTEGER REFERENCES public.users(user_id),
  CONSTRAINT cultivation_issues_source_check CHECK (
    (session_tray_id IS NOT NULL AND spawn_inspection_id IS NULL)
    OR (session_tray_id IS NULL AND spawn_inspection_id IS NOT NULL)
  ),
  CONSTRAINT cultivation_issues_source_inspection_check
    CHECK (spawn_inspection_id IS NULL OR inspection_id IS NULL)
);

CREATE TABLE public.cultivation_knowledge_base (
  knowledge_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  issue_type VARCHAR(100) NOT NULL,
  problem_title VARCHAR(255) NOT NULL,
  problem_description TEXT,
  keywords TEXT[] NOT NULL DEFAULT '{}',
  diagnosis TEXT,
  solution TEXT NOT NULL,
  severity VARCHAR(20),
  approval_status VARCHAR(30) NOT NULL DEFAULT 'PENDING_REVIEW',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER NOT NULL REFERENCES public.users(user_id),
  approved_by INTEGER REFERENCES public.users(user_id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_knowledge_severity
    CHECK (severity IS NULL OR severity IN ('LOW', 'MEDIUM', 'HIGH')),
  CONSTRAINT chk_knowledge_approval_status
    CHECK (approval_status IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED')),
  CONSTRAINT chk_knowledge_approval_info
    CHECK (
      (approval_status = 'APPROVED' AND approved_by IS NOT NULL AND approved_at IS NOT NULL)
      OR approval_status <> 'APPROVED'
    )
);

CREATE TABLE public.expert_consultations (
  consultation_id SERIAL PRIMARY KEY,
  issue_id        INTEGER NOT NULL REFERENCES public.cultivation_issues(issue_id),
  expert_id       INTEGER REFERENCES public.users(user_id),
  question        TEXT NOT NULL,
  diagnosis       TEXT,
  solution        TEXT,
  knowledge_id    BIGINT REFERENCES public.cultivation_knowledge_base(knowledge_id)
    ON DELETE SET NULL,
  status          VARCHAR NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'IN_PROGRESS', 'NEED_MORE_INFO', 'ANSWERED', 'CLOSED')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  responded_at    TIMESTAMPTZ,
  closed_at       TIMESTAMPTZ
);

CREATE TABLE public.consultation_messages (
  message_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  consultation_id INTEGER NOT NULL
    REFERENCES public.expert_consultations(consultation_id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES public.users(user_id),
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.issue_media (
  media_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  issue_id INTEGER NOT NULL REFERENCES public.cultivation_issues(issue_id) ON DELETE CASCADE,
  media_url TEXT NOT NULL,
  cloudinary_public_id TEXT,
  media_type VARCHAR NOT NULL CHECK (media_type IN ('IMAGE', 'VIDEO')),
  caption TEXT,
  uploaded_by INTEGER NOT NULL REFERENCES public.users(user_id),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.disease_treatment_logs (
  treatment_log_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  consultation_id  INTEGER NOT NULL
    REFERENCES public.expert_consultations(consultation_id),
  performed_by     INTEGER NOT NULL REFERENCES public.users(user_id),
  action_description TEXT NOT NULL,
  result_description TEXT,
  performed_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.expert_treatment_reviews (
  review_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  issue_id INTEGER NOT NULL,
  treatment_log_id BIGINT,
  reviewed_by INTEGER NOT NULL,
  review_result VARCHAR NOT NULL
    CHECK (review_result IN (
      'APPROVED',
      'NEEDS_MORE_ACTION',
      'NEEDS_MORE_INFORMATION',
      'RESOLVED'
    )),
  review_comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT expert_treatment_reviews_treatment_required_check
    CHECK (review_result = 'RESOLVED' OR treatment_log_id IS NOT NULL),
  CONSTRAINT expert_treatment_reviews_issue_id_fkey
    FOREIGN KEY (issue_id)
    REFERENCES public.cultivation_issues(issue_id),
  CONSTRAINT fk_review_treatment_log
    FOREIGN KEY (treatment_log_id)
    REFERENCES public.disease_treatment_logs(treatment_log_id),
  CONSTRAINT fk_review_expert
    FOREIGN KEY (reviewed_by)
    REFERENCES public.users(user_id)
);

CREATE INDEX idx_expert_treatment_reviews_issue
ON public.expert_treatment_reviews (
  issue_id,
  created_at DESC
);

CREATE INDEX idx_expert_reviews_treatment_log
ON public.expert_treatment_reviews (
  treatment_log_id,
  created_at DESC
);

CREATE TABLE public.treatment_media (
  media_id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  treatment_log_id BIGINT NOT NULL
    REFERENCES public.disease_treatment_logs(treatment_log_id),
  media_url        TEXT NOT NULL,
  cloudinary_public_id TEXT,
  media_type       VARCHAR NOT NULL CHECK (media_type IN ('IMAGE', 'VIDEO')),
  media_stage      VARCHAR NOT NULL CHECK (media_stage IN ('BEFORE', 'DURING', 'AFTER')),
  caption          TEXT,
  uploaded_by      INTEGER NOT NULL REFERENCES public.users(user_id),
  uploaded_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- IOT ----------
CREATE TABLE public.iot_sensor_readings (
  id             BIGSERIAL PRIMARY KEY,
  master_id      INTEGER NOT NULL,
  node_address   INTEGER NOT NULL CHECK (node_address BETWEEN 1 AND 247),
  sensor_address INTEGER NOT NULL CHECK (sensor_address BETWEEN 1 AND 3),
  temperature    DOUBLE PRECISION,
  humidity       DOUBLE PRECISION,
  is_valid       BOOLEAN NOT NULL,
  received_at    TIMESTAMPTZ NOT NULL,
  measured_at    TIMESTAMPTZ,
  retained       BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT iot_sensor_readings_master_id_fkey
    FOREIGN KEY (master_id) REFERENCES public.iot_masters(id)
);

CREATE TABLE public.iot_sensor_latest (
  master_id        INTEGER NOT NULL,
  node_address     INTEGER NOT NULL CHECK (node_address BETWEEN 1 AND 247),
  sensor_address   INTEGER NOT NULL CHECK (sensor_address BETWEEN 1 AND 3),
  temperature      DOUBLE PRECISION CHECK (temperature >= -40 AND temperature <= 125),
  humidity         DOUBLE PRECISION CHECK (humidity >= 0 AND humidity <= 100),
  is_valid         BOOLEAN NOT NULL,
  last_received_at TIMESTAMPTZ NOT NULL,
  last_valid_at    TIMESTAMPTZ,
  retained         BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT iot_sensor_latest_pkey PRIMARY KEY (master_id, node_address, sensor_address),
  CONSTRAINT iot_sensor_latest_master_id_fkey
    FOREIGN KEY (master_id) REFERENCES public.iot_masters(id)
);

CREATE TABLE public.iot_ssr_states (
  id                   BIGSERIAL PRIMARY KEY,
  master_id            INTEGER NOT NULL,
  channel              INTEGER NOT NULL CHECK (channel BETWEEN 1 AND 8),
  desired_state        VARCHAR CHECK (desired_state IN ('ON', 'OFF')),
  reported_state       VARCHAR CHECK (reported_state IN ('ON', 'OFF')),
  command_requested_at TIMESTAMPTZ,
  state_reported_at    TIMESTAMPTZ,
  reported_retained    BOOLEAN,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT iot_ssr_states_master_id_fkey
    FOREIGN KEY (master_id) REFERENCES public.iot_masters(id)
);

CREATE TABLE public.iot_device_commands (
  id            UUID PRIMARY KEY,
  master_id     INTEGER NOT NULL,
  channel       INTEGER NOT NULL CHECK (channel BETWEEN 1 AND 8),
  action        VARCHAR NOT NULL CHECK (action IN ('ON', 'OFF')),
  status        VARCHAR NOT NULL
    CHECK (status IN ('PENDING', 'PUBLISHED', 'FAILED', 'TIMED_OUT')),
  requested_by  INTEGER,
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  published_at  TIMESTAMPTZ,
  completed_at  TIMESTAMPTZ,
  error_message TEXT,
  CONSTRAINT iot_device_commands_master_id_fkey
    FOREIGN KEY (master_id) REFERENCES public.iot_masters(id),
  CONSTRAINT iot_device_commands_requested_by_fkey
    FOREIGN KEY (requested_by) REFERENCES public.users(user_id)
);

-- ---------- AUTO CONTROL ----------
CREATE TABLE public.iot_auto_control_configs (
  id                           SERIAL PRIMARY KEY,
  floor_id                     INTEGER NOT NULL UNIQUE,
  mushroom_type_id             INTEGER,
  profile_name                 TEXT,
  profile_approved             BOOLEAN NOT NULL DEFAULT FALSE,
  humidity_min                 DOUBLE PRECISION NOT NULL CHECK (humidity_min BETWEEN 0 AND 100),
  humidity_max                 DOUBLE PRECISION NOT NULL CHECK (humidity_max BETWEEN 0 AND 100),
  humidity_start_threshold     DOUBLE PRECISION NOT NULL CHECK (humidity_start_threshold BETWEEN 0 AND 100),
  humidity_stop_threshold      DOUBLE PRECISION NOT NULL CHECK (humidity_stop_threshold BETWEEN 0 AND 100),
  misting_pulse_ms             INTEGER NOT NULL CHECK (misting_pulse_ms BETWEEN 1000 AND 60000),
  cooldown_ms                  INTEGER NOT NULL CHECK (cooldown_ms BETWEEN 1000 AND 86400000),
  evaluation_interval_ms       INTEGER NOT NULL CHECK (evaluation_interval_ms BETWEEN 1000 AND 60000),
  sensor_max_age_ms            INTEGER NOT NULL DEFAULT 20000 CHECK (sensor_max_age_ms BETWEEN 1000 AND 300000),
  required_valid_sensors       INTEGER NOT NULL DEFAULT 3 CHECK (required_valid_sensors BETWEEN 1 AND 3),
  max_sensor_spread_percent    DOUBLE PRECISION NOT NULL CHECK (max_sensor_spread_percent BETWEEN 0 AND 100),
  max_activations_per_hour     INTEGER NOT NULL CHECK (max_activations_per_hour BETWEEN 1 AND 3600),
  max_cumulative_on_ms_per_hour INTEGER NOT NULL CHECK (max_cumulative_on_ms_per_hour BETWEEN 1000 AND 3600000),
  configured_by                INTEGER,
  configured_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  config_source                TEXT NOT NULL DEFAULT 'LEGACY'
    CHECK (config_source IN ('LEGACY', 'FLOOR')),
  source_profiles              JSONB,
  cooling_enabled              BOOLEAN NOT NULL DEFAULT FALSE,
  temperature_min              DOUBLE PRECISION,
  temperature_max              DOUBLE PRECISION,
  temperature_start_threshold  DOUBLE PRECISION,
  temperature_stop_threshold   DOUBLE PRECISION,
  cooling_humidity_limit       DOUBLE PRECISION,
  max_temperature_spread_c     DOUBLE PRECISION,
  CONSTRAINT iot_auto_control_configs_floor_id_fkey
    FOREIGN KEY (floor_id) REFERENCES public.cultivation_floors(floor_id),
  CONSTRAINT iot_auto_control_configs_mushroom_type_id_fkey
    FOREIGN KEY (mushroom_type_id) REFERENCES public.mushroom_types(mushroom_type_id),
  CONSTRAINT iot_auto_control_configs_configured_by_fkey
    FOREIGN KEY (configured_by) REFERENCES public.users(user_id)
);

CREATE TABLE public.iot_auto_control_runs (
  id              SERIAL PRIMARY KEY,
  floor_id        INTEGER NOT NULL,
  config_id       INTEGER NOT NULL,
  config_snapshot JSONB NOT NULL,
  dry_run         BOOLEAN NOT NULL DEFAULT TRUE,
  status          TEXT NOT NULL CHECK (status IN ('RUNNING', 'STOPPED', 'FAULT')),
  started_by      INTEGER,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  stopped_by      INTEGER,
  stopped_at      TIMESTAMPTZ,
  stop_reason     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT iot_auto_control_runs_floor_id_fkey
    FOREIGN KEY (floor_id) REFERENCES public.cultivation_floors(floor_id),
  CONSTRAINT iot_auto_control_runs_config_id_fkey
    FOREIGN KEY (config_id) REFERENCES public.iot_auto_control_configs(id),
  CONSTRAINT iot_auto_control_runs_started_by_fkey
    FOREIGN KEY (started_by) REFERENCES public.users(user_id),
  CONSTRAINT iot_auto_control_runs_stopped_by_fkey
    FOREIGN KEY (stopped_by) REFERENCES public.users(user_id)
);

CREATE TABLE public.iot_auto_control_runtime (
  floor_id               INTEGER PRIMARY KEY,
  run_id                 INTEGER,
  control_state          TEXT NOT NULL DEFAULT 'DISABLED'
    CHECK (control_state IN ('DISABLED', 'IDLE', 'ON_REQUESTED', 'MISTING', 'OFF_PENDING',
                             'COOLDOWN', 'SENSOR_FAULT', 'DEVICE_OFFLINE', 'FAULT')),
  cycle_id               UUID,
  demand                 BOOLEAN NOT NULL DEFAULT FALSE,
  pulse_started_at       TIMESTAMPTZ,
  pulse_deadline_at      TIMESTAMPTZ,
  cooldown_until         TIMESTAMPTZ,
  off_requested_at       TIMESTAMPTZ,
  last_evaluated_at      TIMESTAMPTZ,
  last_average_humidity  DOUBLE PRECISION,
  last_error             TEXT,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  cooling_demand         BOOLEAN NOT NULL DEFAULT FALSE,
  last_average_temperature DOUBLE PRECISION,
  last_reason            TEXT,
  CONSTRAINT iot_auto_control_runtime_floor_id_fkey
    FOREIGN KEY (floor_id) REFERENCES public.cultivation_floors(floor_id),
  CONSTRAINT iot_auto_control_runtime_run_id_fkey
    FOREIGN KEY (run_id) REFERENCES public.iot_auto_control_runs(id)
);

CREATE TABLE public.iot_auto_control_logs (
  id                       BIGSERIAL PRIMARY KEY,
  floor_id                 INTEGER NOT NULL,
  run_id                   INTEGER,
  event_type               TEXT NOT NULL,
  average_humidity         DOUBLE PRECISION,
  sensor_values_json       JSONB,
  thresholds_snapshot_json JSONB,
  command_id               UUID,
  reason                   TEXT,
  reserved_on_ms           INTEGER NOT NULL DEFAULT 0,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  average_temperature      DOUBLE PRECISION,
  CONSTRAINT iot_auto_control_logs_floor_id_fkey
    FOREIGN KEY (floor_id) REFERENCES public.cultivation_floors(floor_id),
  CONSTRAINT iot_auto_control_logs_run_id_fkey
    FOREIGN KEY (run_id) REFERENCES public.iot_auto_control_runs(id),
  CONSTRAINT iot_auto_control_logs_command_id_fkey
    FOREIGN KEY (command_id) REFERENCES public.iot_device_commands(id)
);

CREATE TABLE public.iot_auto_control_worker (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  heartbeat_at TIMESTAMPTZ NOT NULL
);

-- ---------- INDEXES (gợi ý, không có trong bản gốc) ----------
CREATE INDEX idx_users_role_id               ON public.users(role_id);
CREATE INDEX idx_orders_user_id              ON public.orders(user_id);
CREATE INDEX idx_order_items_order_id        ON public.order_items(order_id);
CREATE INDEX idx_payments_order_id           ON public.payments(order_id);
CREATE INDEX idx_shipments_order_id          ON public.shipments(order_id);
CREATE INDEX idx_sessions_order_item_id      ON public.cultivation_sessions(order_item_id);
CREATE INDEX idx_sessions_status             ON public.cultivation_sessions(status);
CREATE INDEX idx_inventory_transactions_inventory_id
  ON public.inventory_transactions(inventory_id);
CREATE INDEX idx_inventory_transactions_session_id
  ON public.inventory_transactions(session_id);
CREATE INDEX idx_session_trays_session_id    ON public.cultivation_session_trays(session_id);
CREATE INDEX idx_session_trays_tray_id       ON public.cultivation_session_trays(tray_id);
CREATE UNIQUE INDEX uq_active_tray
  ON public.cultivation_session_trays(tray_id) WHERE status = 'ACTIVE';
CREATE INDEX idx_tray_reservations_item_status
  ON public.tray_reservations(order_item_id, status);
CREATE INDEX idx_tray_reservations_active_hold
  ON public.tray_reservations(status, expires_at);
CREATE INDEX idx_payments_payos_pending_expiry
  ON public.payments(order_id, status, expires_at)
  WHERE payment_method = 'PAYOS';
CREATE INDEX idx_inspections_session_tray_date
  ON public.cultivation_inspections(session_tray_id, inspection_date DESC);
CREATE UNIQUE INDEX uq_manual_inspection_per_tray_day
  ON public.cultivation_inspections (
    session_tray_id,
    ((inspection_date AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
  )
  WHERE source IS DISTINCT FROM 'AUTO';
CREATE INDEX idx_cultivation_issues_session_tray_id
  ON public.cultivation_issues(session_tray_id);
CREATE INDEX idx_cultivation_issues_spawn_inspection_id
  ON public.cultivation_issues(spawn_inspection_id);
CREATE INDEX idx_expert_consultations_issue_id
  ON public.expert_consultations(issue_id);
CREATE INDEX idx_knowledge_issue_type
  ON public.cultivation_knowledge_base(issue_type);
CREATE INDEX idx_knowledge_approved_active
  ON public.cultivation_knowledge_base(approval_status, is_active)
  WHERE approval_status = 'APPROVED' AND is_active = TRUE;
CREATE INDEX idx_knowledge_keywords
  ON public.cultivation_knowledge_base USING GIN(keywords);
CREATE INDEX idx_consultation_knowledge
  ON public.expert_consultations(knowledge_id);
CREATE INDEX idx_consultation_messages_consultation_id
  ON public.consultation_messages(consultation_id, created_at);
CREATE INDEX idx_issue_media_issue_id
  ON public.issue_media(issue_id, uploaded_at);
CREATE INDEX idx_treatment_logs_consultation_id
  ON public.disease_treatment_logs(consultation_id, performed_at DESC);
CREATE INDEX idx_treatment_media_log_id
  ON public.treatment_media(treatment_log_id, uploaded_at);
CREATE INDEX idx_trays_room_id               ON public.cultivation_trays(room_id);
CREATE UNIQUE INDEX uq_cultivation_trays_qr_token
  ON public.cultivation_trays(qr_token)
  WHERE qr_token IS NOT NULL;
CREATE INDEX idx_notifications_user_unread   ON public.notifications(user_id, is_read);
CREATE INDEX idx_sensor_readings_master_time ON public.iot_sensor_readings(master_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_iot_readings_floor_report_time
  ON public.iot_sensor_readings (master_id, node_address, received_at)
  INCLUDE (temperature, humidity)
  WHERE is_valid AND NOT retained;
CREATE INDEX idx_ssr_states_master_channel   ON public.iot_ssr_states(master_id, channel);
CREATE INDEX idx_device_commands_master      ON public.iot_device_commands(master_id, requested_at DESC);
CREATE INDEX idx_auto_logs_floor_time        ON public.iot_auto_control_logs(floor_id, created_at DESC);

-- ---------- AUTO CONTROL INTEGRITY ----------
CREATE UNIQUE INDEX IF NOT EXISTS uq_iot_ssr_master_channel
 ON public.iot_ssr_states(master_id, channel);
CREATE UNIQUE INDEX IF NOT EXISTS uq_floor_room_number
 ON public.cultivation_floors(room_id, floor_number);
CREATE UNIQUE INDEX IF NOT EXISTS uq_floor_master_channel
 ON public.cultivation_floors(master_id, misting_ssr_channel);
CREATE UNIQUE INDEX IF NOT EXISTS uq_floor_master_node
 ON public.cultivation_floors(master_id, node_address);
CREATE UNIQUE INDEX IF NOT EXISTS idx_auto_one_run
 ON public.iot_auto_control_runs(floor_id) WHERE status='RUNNING';
CREATE INDEX IF NOT EXISTS idx_auto_runs_floor
 ON public.iot_auto_control_runs(floor_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_trays_floor ON public.cultivation_trays(floor_id);

CREATE OR REPLACE FUNCTION public.save_cultivation_environment_history(
  p_period_start TIMESTAMPTZ,
  p_period_end TIMESTAMPTZ
)
RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
  inserted_count INTEGER;
BEGIN
  IF p_period_start IS NULL
    OR p_period_end IS NULL
    OR p_period_end - p_period_start <> INTERVAL '10 minutes'
    OR date_bin(INTERVAL '10 minutes', p_period_start, TIMESTAMPTZ '2000-01-01 00:00:00+00') <> p_period_start
  THEN
    RAISE EXCEPTION 'Expected an aligned 10-minute period';
  END IF;

  WITH session_floors AS (
    SELECT s.session_id, s.start_at, s.end_at,
           MIN(st.assigned_at) AS assigned_at,
           f.floor_id, f.master_id, f.node_address
    FROM public.cultivation_sessions s
    INNER JOIN public.cultivation_session_trays st
      ON st.session_id = s.session_id AND st.status = 'ACTIVE'
    INNER JOIN public.cultivation_trays t
      ON t.tray_id = st.tray_id AND t.status = 'OCCUPIED'
    INNER JOIN public.cultivation_floors f
      ON f.floor_id = t.floor_id AND f.status = 'ACTIVE'
    WHERE s.status = 'CULTIVATING'
      AND s.start_at < p_period_end
      AND (s.end_at IS NULL OR s.end_at > p_period_start)
    GROUP BY s.session_id, s.start_at, s.end_at,
             f.floor_id, f.master_id, f.node_address
  ),
  sensor_averages AS (
    SELECT sf.session_id, sf.floor_id, r.sensor_address,
           AVG(r.temperature) FILTER (
             WHERE r.temperature BETWEEN -40 AND 125
           ) AS temperature_avg,
           AVG(r.humidity) FILTER (
             WHERE r.humidity BETWEEN 0 AND 100
           ) AS humidity_avg
    FROM session_floors sf
    INNER JOIN public.iot_sensor_readings r
      ON r.master_id = sf.master_id
     AND r.node_address = sf.node_address
     AND r.received_at >= GREATEST(
       p_period_start,
       sf.start_at,
       sf.assigned_at
     )
     AND r.received_at < LEAST(
       p_period_end,
       COALESCE(sf.end_at, p_period_end)
     )
    WHERE r.is_valid AND NOT r.retained
    GROUP BY sf.session_id, sf.floor_id, r.sensor_address
  ),
  floor_averages AS (
    SELECT session_id, floor_id,
           AVG(temperature_avg) FILTER (WHERE temperature_avg IS NOT NULL) AS temperature_avg,
           AVG(humidity_avg) FILTER (WHERE humidity_avg IS NOT NULL) AS humidity_avg
    FROM sensor_averages
    GROUP BY session_id, floor_id
  )
  INSERT INTO public.cultivation_environment_history (
    session_id, floor_id, period_start, period_end, growth_stage,
    temperature_avg, humidity_avg
  )
  SELECT sf.session_id, sf.floor_id, p_period_start, p_period_end,
         COALESCE(progress.current_stage, 'UNKNOWN'),
         averages.temperature_avg, averages.humidity_avg
  FROM session_floors sf
  LEFT JOIN floor_averages averages
    ON averages.session_id = sf.session_id AND averages.floor_id = sf.floor_id
  LEFT JOIN LATERAL (
    SELECT cp.current_stage
    FROM public.cultivation_progress cp
    WHERE cp.session_id = sf.session_id
      AND cp.current_stage IS NOT NULL
      AND cp.updated_at < p_period_end
    ORDER BY cp.updated_at DESC, cp.progress_id DESC
    LIMIT 1
  ) progress ON TRUE
  ON CONFLICT (session_id, floor_id, period_start) DO NOTHING;

  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  RETURN inserted_count;
END;
$$;

-- Reintroduce the cross-column checks omitted by the table-only export.
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.mushroom_conditions'::regclass AND conname='chk_humidity_range') THEN
  ALTER TABLE public.mushroom_conditions ADD CONSTRAINT chk_humidity_range CHECK (humidity_min <= humidity_max);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.mushroom_conditions'::regclass AND conname='chk_temperature_range') THEN
  ALTER TABLE public.mushroom_conditions ADD CONSTRAINT chk_temperature_range CHECK (temperature_min <= temperature_max);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.iot_auto_control_configs'::regclass AND conname='auto_humidity_bounds') THEN
  ALTER TABLE public.iot_auto_control_configs ADD CONSTRAINT auto_humidity_bounds CHECK (
   humidity_min < humidity_max AND humidity_start_threshold < humidity_stop_threshold
   AND humidity_start_threshold <= humidity_min AND humidity_stop_threshold <= humidity_max
   AND max_cumulative_on_ms_per_hour >= misting_pulse_ms);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.iot_auto_control_configs'::regclass AND conname='auto_profile_source') THEN
  ALTER TABLE public.iot_auto_control_configs ADD CONSTRAINT auto_profile_source CHECK (
   (config_source='LEGACY' AND mushroom_type_id IS NOT NULL) OR
   (config_source='FLOOR' AND source_profiles IS NOT NULL AND jsonb_typeof(source_profiles)='array'));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.iot_auto_control_configs'::regclass AND conname='auto_cooling_bounds') THEN
  ALTER TABLE public.iot_auto_control_configs ADD CONSTRAINT auto_cooling_bounds CHECK (NOT cooling_enabled OR (
   temperature_min IS NOT NULL AND temperature_max IS NOT NULL
   AND temperature_start_threshold IS NOT NULL AND temperature_stop_threshold IS NOT NULL
   AND cooling_humidity_limit IS NOT NULL AND max_temperature_spread_c IS NOT NULL
   AND temperature_min >= -40 AND temperature_max <= 80 AND temperature_min < temperature_max
   AND temperature_stop_threshold >= temperature_min AND temperature_stop_threshold < temperature_start_threshold
   AND temperature_start_threshold <= temperature_max
   AND cooling_humidity_limit > humidity_stop_threshold AND cooling_humidity_limit <= humidity_max
   AND max_temperature_spread_c BETWEEN 0 AND 20));
 END IF;
END $$;

INSERT INTO public.permissions(permission_name, description)
 VALUES ('iot.automation.manage', 'Configure, start, stop and map floor automation')
 ON CONFLICT (permission_name) DO NOTHING;
INSERT INTO public.role_permissions(role_id, permission_id)
 SELECT r.role_id, p.permission_id FROM public.roles r CROSS JOIN public.permissions p
 WHERE lower(regexp_replace(r.role_name, '[ _-]', '', 'g')) IN ('admin', 'farmoperator')
 AND p.permission_name='iot.automation.manage'
 ON CONFLICT DO NOTHING;

-- Refuse inconsistent existing mappings; let the operator resolve them explicitly.
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.cultivation_floors f JOIN public.iot_masters m ON m.id=f.master_id
  WHERE f.room_id IS DISTINCT FROM m.cultivation_room_id) THEN
  RAISE EXCEPTION 'Master must belong to the floor room' USING ERRCODE='23514';
 END IF;
 IF EXISTS (SELECT 1 FROM public.iot_masters m WHERE m.light_ssr_channel IS NOT NULL
  AND (m.cultivation_room_id IS NULL OR EXISTS (SELECT 1 FROM public.cultivation_floors f
   WHERE f.master_id=m.id AND f.misting_ssr_channel=m.light_ssr_channel))) THEN
  RAISE EXCEPTION 'Light mapping conflicts with room or floor valve' USING ERRCODE='23514';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.check_floor_master_room() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE master_room INTEGER;
BEGIN
 SELECT cultivation_room_id INTO master_room FROM public.iot_masters WHERE id=NEW.master_id FOR UPDATE;
 IF master_room IS DISTINCT FROM NEW.room_id THEN
  RAISE EXCEPTION 'Master must belong to the floor room' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS floor_master_room ON public.cultivation_floors;
CREATE TRIGGER floor_master_room BEFORE INSERT OR UPDATE ON public.cultivation_floors
 FOR EACH ROW EXECUTE FUNCTION public.check_floor_master_room();

CREATE OR REPLACE FUNCTION public.protect_master_floor_room() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.cultivation_floors WHERE master_id=NEW.id
  AND room_id IS DISTINCT FROM NEW.cultivation_room_id) THEN
  RAISE EXCEPTION 'Master is assigned to floors in another room' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS master_floor_room ON public.iot_masters;
CREATE TRIGGER master_floor_room BEFORE UPDATE OF cultivation_room_id ON public.iot_masters
 FOR EACH ROW EXECUTE FUNCTION public.protect_master_floor_room();

CREATE OR REPLACE FUNCTION public.check_master_light_channel() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.light_ssr_channel IS NOT NULL THEN
  IF NEW.cultivation_room_id IS NULL THEN
   RAISE EXCEPTION 'Assign the master to a room before configuring its light'
    USING ERRCODE='23514', CONSTRAINT='light_mapping_conflict';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cultivation_floors WHERE master_id=NEW.id
   AND misting_ssr_channel=NEW.light_ssr_channel) THEN
   RAISE EXCEPTION 'Light channel is already assigned to a floor valve'
    USING ERRCODE='23514', CONSTRAINT='light_mapping_conflict';
  END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS master_light_channel_guard ON public.iot_masters;
CREATE TRIGGER master_light_channel_guard BEFORE INSERT OR UPDATE ON public.iot_masters
 FOR EACH ROW EXECUTE FUNCTION public.check_master_light_channel();

CREATE OR REPLACE FUNCTION public.check_floor_light_channel() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE light_channel INTEGER;
BEGIN
 SELECT light_ssr_channel INTO light_channel FROM public.iot_masters WHERE id=NEW.master_id FOR UPDATE;
 IF light_channel=NEW.misting_ssr_channel THEN
  RAISE EXCEPTION 'Valve channel is already assigned to the room light'
   USING ERRCODE='23514', CONSTRAINT='light_mapping_conflict';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS floor_light_channel_guard ON public.cultivation_floors;
CREATE TRIGGER floor_light_channel_guard BEFORE INSERT OR UPDATE ON public.cultivation_floors
 FOR EACH ROW EXECUTE FUNCTION public.check_floor_light_channel();

COMMIT;

-- ===========================================================================
-- WF-03 SUPABASE UPGRADE FOR AN EXISTING DATABASE
-- Run only this BEGIN...COMMIT block in Supabase SQL Editor after updating
-- application code. Do not rerun this entire fresh-schema file on a database
-- that already contains the project tables.
-- ===========================================================================
BEGIN;

ALTER TABLE public.cultivation_sessions
  ADD COLUMN IF NOT EXISTS harvest_status VARCHAR NOT NULL DEFAULT 'NOT_READY';

ALTER TABLE public.cultivation_sessions
  DROP CONSTRAINT IF EXISTS chk_cultivation_session_harvest_status;
ALTER TABLE public.cultivation_sessions
  ADD CONSTRAINT chk_cultivation_session_harvest_status
  CHECK (harvest_status IN ('NOT_READY', 'HARVEST_READY')) NOT VALID;

UPDATE public.cultivation_sessions
SET harvest_status = 'HARVEST_READY'
WHERE status IN ('HARVESTING', 'COMPLETED')
  AND harvest_status = 'NOT_READY';

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_tray
  ON public.cultivation_session_trays (tray_id)
  WHERE status = 'ACTIVE';

COMMIT;

BEGIN;
-- One shared incident table for sensors, nodes and masters.
CREATE TABLE IF NOT EXISTS device_incidents (
  incident_id SERIAL PRIMARY KEY,
  floor_id INTEGER REFERENCES cultivation_floors(floor_id),
  master_id INTEGER NOT NULL REFERENCES iot_masters(id),
  node_address INTEGER,
  sensor_address INTEGER CHECK (sensor_address BETWEEN 1 AND 3),
  device_type TEXT NOT NULL DEFAULT 'SENSOR',
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  resolved_by INTEGER REFERENCES users(user_id),
  repair_note TEXT,
  auto_resolved BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT device_incidents_resolution_check CHECK (
    (status='OPEN' AND resolved_at IS NULL AND resolved_by IS NULL AND NOT auto_resolved)
    OR (status='RESOLVED' AND resolved_at IS NOT NULL AND (
      (NOT auto_resolved AND resolved_by IS NOT NULL)
      OR (auto_resolved AND resolved_by IS NULL)
    ))
  ),
  CONSTRAINT device_incidents_target_check CHECK (
  (device_type='MASTER' AND floor_id IS NULL AND node_address IS NULL AND sensor_address IS NULL)
  OR (device_type='NODE' AND floor_id IS NOT NULL AND node_address BETWEEN 1 AND 247
    AND node_address IS NOT NULL AND sensor_address IS NULL)
  OR (device_type='SENSOR' AND floor_id IS NOT NULL AND node_address BETWEEN 1 AND 247
    AND node_address IS NOT NULL AND sensor_address BETWEEN 1 AND 3 AND sensor_address IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS device_incidents_open_sensor
  ON device_incidents(master_id,node_address,sensor_address) WHERE status='OPEN' AND device_type='SENSOR';
CREATE UNIQUE INDEX IF NOT EXISTS device_incidents_open_node
  ON device_incidents(master_id,node_address) WHERE status='OPEN' AND device_type='NODE';
CREATE UNIQUE INDEX IF NOT EXISTS device_incidents_open_master
  ON device_incidents(master_id) WHERE status='OPEN' AND device_type='MASTER';
CREATE INDEX IF NOT EXISTS notifications_device_reference
  ON notifications(reference_id) WHERE reference_type='DEVICE_INCIDENT';
COMMIT;

-- One optional manual fan per floor. Existing floors remain unconfigured.
BEGIN;
ALTER TABLE public.cultivation_floors
 ADD COLUMN IF NOT EXISTS fan_ssr_channel INTEGER
 CHECK (fan_ssr_channel BETWEEN 1 AND 8);

CREATE OR REPLACE FUNCTION public.check_floor_fan_channel() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE light_channel INTEGER;
BEGIN
 -- Serialize mapping changes for floors sharing the same master.
 SELECT light_ssr_channel INTO light_channel FROM public.iot_masters WHERE id=NEW.master_id FOR UPDATE;
 IF NEW.fan_ssr_channel=NEW.misting_ssr_channel OR NEW.fan_ssr_channel=light_channel
 OR EXISTS (
  SELECT 1 FROM public.cultivation_floors f
  WHERE f.master_id=NEW.master_id AND f.floor_id<>NEW.floor_id
  AND (f.fan_ssr_channel=NEW.fan_ssr_channel
   OR f.misting_ssr_channel=NEW.fan_ssr_channel
   OR f.fan_ssr_channel=NEW.misting_ssr_channel)
 ) THEN
  RAISE EXCEPTION 'SSR channel is already assigned to a fan, valve or room light'
   USING ERRCODE='23514', CONSTRAINT='fan_mapping_conflict';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS floor_fan_channel_guard ON public.cultivation_floors;
CREATE TRIGGER floor_fan_channel_guard BEFORE INSERT OR UPDATE ON public.cultivation_floors
 FOR EACH ROW EXECUTE FUNCTION public.check_floor_fan_channel();

CREATE OR REPLACE FUNCTION public.check_light_fan_channel() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.cultivation_floors
  WHERE master_id=NEW.id AND fan_ssr_channel=NEW.light_ssr_channel) THEN
  RAISE EXCEPTION 'Light channel is already assigned to a floor fan'
   USING ERRCODE='23514', CONSTRAINT='light_mapping_conflict';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS light_fan_channel_guard ON public.iot_masters;
CREATE TRIGGER light_fan_channel_guard BEFORE UPDATE ON public.iot_masters
 FOR EACH ROW EXECUTE FUNCTION public.check_light_fan_channel();
COMMIT;

BEGIN;
ALTER TABLE iot_auto_control_configs
 ADD COLUMN IF NOT EXISTS fan_enabled BOOLEAN NOT NULL DEFAULT FALSE,
 ADD COLUMN IF NOT EXISTS fan_run_minutes INTEGER CHECK(fan_run_minutes BETWEEN 1 AND 1440),
 ADD COLUMN IF NOT EXISTS fan_rest_minutes INTEGER CHECK(fan_rest_minutes BETWEEN 1 AND 1440);
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='auto_fan_durations') THEN
 ALTER TABLE iot_auto_control_configs ADD CONSTRAINT auto_fan_durations CHECK(NOT fan_enabled OR (fan_run_minutes IS NOT NULL AND fan_rest_minutes IS NOT NULL));
 END IF;
END $$;
ALTER TABLE iot_auto_control_runtime
 ADD COLUMN IF NOT EXISTS fan_state TEXT NOT NULL DEFAULT 'STOPPED' CHECK(fan_state IN ('STOPPED','OFF_PENDING','READY','ON_PENDING','RUNNING','RESTING')),
 ADD COLUMN IF NOT EXISTS fan_after_off TEXT DEFAULT 'REST' CHECK(fan_after_off IN ('RUN','REST','STOP')),
 ADD COLUMN IF NOT EXISTS fan_master_id INTEGER REFERENCES iot_masters(id),
 ADD COLUMN IF NOT EXISTS fan_channel INTEGER CHECK(fan_channel BETWEEN 1 AND 8),
 ADD COLUMN IF NOT EXISTS fan_deadline_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS fan_requested_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS fan_retry_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS fan_last_error TEXT;
DO $$ BEGIN
 IF to_regclass('iot_fan_auto_control') IS NOT NULL THEN
  IF EXISTS(SELECT 1 FROM iot_fan_auto_control WHERE enabled OR state<>'STOPPED') THEN
   RAISE EXCEPTION 'Stop legacy fan AUTO and confirm OFF before migration';
  END IF;
  INSERT INTO iot_auto_control_logs(floor_id,event_type,thresholds_snapshot_json)
   SELECT floor_id,'FAN_LEGACY_CONFIG',to_jsonb(c) FROM iot_fan_auto_control c;
  UPDATE iot_auto_control_configs c SET fan_run_minutes=f.run_minutes,fan_rest_minutes=f.rest_minutes
   FROM iot_fan_auto_control f WHERE c.floor_id=f.floor_id;
  DROP TABLE iot_fan_auto_control;
 END IF;
 IF to_regclass('iot_fan_auto_logs') IS NOT NULL THEN
  INSERT INTO iot_auto_control_logs(floor_id,event_type,thresholds_snapshot_json,created_at)
   SELECT floor_id,'FAN_LEGACY_'||event_type,details,created_at FROM iot_fan_auto_logs;
  DROP TABLE iot_fan_auto_logs;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION protect_running_fan_mapping() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.master_id IS DISTINCT FROM OLD.master_id OR NEW.fan_ssr_channel IS DISTINCT FROM OLD.fan_ssr_channel OR NEW.status IS DISTINCT FROM OLD.status)
 AND (EXISTS(SELECT 1 FROM iot_auto_control_runtime WHERE floor_id=OLD.floor_id AND fan_state<>'STOPPED')
 OR EXISTS(SELECT 1 FROM iot_auto_control_runs WHERE floor_id=OLD.floor_id AND status='RUNNING' AND config_snapshot->>'fan_enabled'='true')) THEN
 RAISE EXCEPTION 'Stop AUTO and confirm fan OFF before changing mapping' USING ERRCODE='23514',CONSTRAINT='fan_mapping_conflict';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS running_fan_mapping_guard ON cultivation_floors;
CREATE TRIGGER running_fan_mapping_guard BEFORE UPDATE ON cultivation_floors FOR EACH ROW EXECUTE FUNCTION protect_running_fan_mapping();
COMMIT;

BEGIN;
ALTER TABLE cultivation_trays
 ADD COLUMN IF NOT EXISTS last_cleaned_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS last_cleaned_by INTEGER REFERENCES users(user_id);
COMMIT;

BEGIN;

ALTER TABLE public.cameras
  ADD COLUMN IF NOT EXISTS floor_id INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cameras'::regclass
      AND conname = 'fk_cameras_floor_room'
  ) THEN
    ALTER TABLE public.cameras
      ADD CONSTRAINT fk_cameras_floor_room
      FOREIGN KEY (floor_id, room_id)
      REFERENCES public.cultivation_floors(floor_id, room_id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cameras'::regclass
      AND conname = 'uq_cameras_floor'
  ) THEN
    ALTER TABLE public.cameras
      ADD CONSTRAINT uq_cameras_floor UNIQUE (floor_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.automatic_capture_configs (
  config_id       SERIAL PRIMARY KEY,
  camera_id       INTEGER NOT NULL UNIQUE,
  capture_times   TIME[] NOT NULL DEFAULT ARRAY['08:00:00'::TIME],
  timezone        VARCHAR(50) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  is_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  last_capture_at TIMESTAMPTZ,
  next_capture_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_capture_config_camera
    FOREIGN KEY (camera_id)
    REFERENCES public.cameras(camera_id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.automatic_capture_logs (
  log_id        SERIAL PRIMARY KEY,
  camera_id     INTEGER NOT NULL,
  image_url     TEXT,
  public_id     TEXT,
  scheduled_at  TIMESTAMPTZ NOT NULL,
  captured_at   TIMESTAMPTZ,
  status        VARCHAR(30) NOT NULL DEFAULT 'PROCESSING',
  total_trays   INTEGER NOT NULL DEFAULT 0,
  success_trays INTEGER NOT NULL DEFAULT 0,
  failed_trays  INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_capture_log_camera
    FOREIGN KEY (camera_id)
    REFERENCES public.cameras(camera_id)
    ON DELETE RESTRICT,
  CONSTRAINT chk_capture_log_status
    CHECK (status IN ('PROCESSING', 'SUCCESS', 'PARTIAL_SUCCESS', 'FAILED'))
);

ALTER TABLE public.cultivation_inspections
  ADD COLUMN IF NOT EXISTS source VARCHAR(30) NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS capture_log_id INTEGER,
  ADD COLUMN IF NOT EXISTS captured_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cultivation_inspections'::regclass
      AND conname = 'fk_inspection_capture_log'
  ) THEN
    ALTER TABLE public.cultivation_inspections
      ADD CONSTRAINT fk_inspection_capture_log
      FOREIGN KEY (capture_log_id)
      REFERENCES public.automatic_capture_logs(log_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.cultivation_inspections'::regclass
      AND conname = 'chk_inspection_source'
  ) THEN
    ALTER TABLE public.cultivation_inspections
      ADD CONSTRAINT chk_inspection_source
      CHECK (source IN ('MANUAL', 'AUTO'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_capture_logs_camera_date
  ON public.automatic_capture_logs(camera_id, captured_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_camera_scheduled_capture
  ON public.automatic_capture_logs(camera_id, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_inspections_capture_log
  ON public.cultivation_inspections(capture_log_id);

COMMIT;
