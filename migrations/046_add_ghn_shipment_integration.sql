-- Reconstructed from the applied PostgreSQL schema. Apply only to databases
-- where these objects have not already been provisioned.
BEGIN;

ALTER TABLE public.shipments
  ADD COLUMN estimated_shipping_fee numeric(12,2),
  ADD COLUMN fee_quoted_at timestamptz,
  ADD COLUMN shipping_fee_confirmed_at timestamptz,
  ADD COLUMN revision integer NOT NULL DEFAULT 1,
  ADD COLUMN approval_status text,
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN approved_by integer REFERENCES public.users(user_id),
  ADD COLUMN approval_revision integer,
  ADD COLUMN ghn_order_code text,
  ADD COLUMN ghn_order_state text,
  ADD COLUMN ghn_create_reference text,
  ADD COLUMN ghn_raw_status text,
  ADD COLUMN ghn_status_at timestamptz,
  ADD COLUMN ghn_delivery_reported_at timestamptz,
  ADD COLUMN shipping_fee_payment_status text,
  ADD COLUMN shipping_fee_paid_at timestamptz,
  ADD COLUMN shipping_fee_verified_by integer REFERENCES public.users(user_id),
  ADD COLUMN shipping_fee_verification_source text,
  ADD COLUMN shipping_details jsonb,
  ADD CONSTRAINT chk_shipments_ghn_revision CHECK (revision > 0),
  ADD CONSTRAINT chk_shipments_ghn_approval_status CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  ADD CONSTRAINT chk_shipments_ghn_fee_quote CHECK (
    (estimated_shipping_fee IS NULL) = (fee_quoted_at IS NULL)
    AND (estimated_shipping_fee IS NULL OR estimated_shipping_fee >= 0)
  ),
  ADD CONSTRAINT chk_shipments_ghn_approval_audit CHECK (
    CASE WHEN approval_status = 'APPROVED' THEN
      approved_at IS NOT NULL AND approved_by IS NOT NULL AND approval_revision IS NOT NULL
      AND approval_revision = revision AND fee_quoted_at IS NOT NULL
    ELSE num_nonnulls(approved_at, approved_by, approval_revision) = 0 END
  ),
  ADD CONSTRAINT chk_shipments_ghn_order_state CHECK (
    ghn_order_state IN ('NOT_CREATED', 'CREATING', 'CREATE_UNKNOWN', 'CREATE_FAILED',
      'CREATED', 'CANCELLING', 'CANCEL_UNKNOWN', 'CANCELLED')
  ),
  ADD CONSTRAINT chk_shipments_ghn_order_identifiers CHECK (
    (ghn_order_code IS NULL OR btrim(ghn_order_code) <> '')
    AND (ghn_create_reference IS NULL OR btrim(ghn_create_reference) <> '')
    AND CASE
      WHEN ghn_order_state IN ('CREATING', 'CREATE_UNKNOWN', 'CREATE_FAILED')
        THEN ghn_create_reference IS NOT NULL AND ghn_order_code IS NULL
      WHEN ghn_order_state IN ('CREATED', 'CANCELLING', 'CANCEL_UNKNOWN', 'CANCELLED')
        THEN ghn_order_code IS NOT NULL AND ghn_create_reference IS NOT NULL
      ELSE ghn_order_code IS NULL AND ghn_create_reference IS NULL
    END
  ),
  ADD CONSTRAINT chk_shipments_ghn_workflow_initialized CHECK (
    num_nonnulls(approval_status, ghn_order_state, shipping_fee_payment_status) IN (0, 3)
  ),
  ADD CONSTRAINT chk_shipments_shipping_details_object CHECK (jsonb_typeof(shipping_details) = 'object'),
  ADD CONSTRAINT chk_shipments_shipping_fee_payment_status CHECK (shipping_fee_payment_status IN ('UNVERIFIED', 'PAID')),
  ADD CONSTRAINT chk_shipments_shipping_fee_payment_evidence CHECK (
    CASE WHEN shipping_fee_payment_status = 'PAID' THEN
      shipping_fee_paid_at IS NOT NULL AND CASE shipping_fee_verification_source
        WHEN 'FARM_VERIFICATION' THEN shipping_fee_verified_by IS NOT NULL
        WHEN 'GHN_PAYMENT_EVIDENCE' THEN true
        ELSE false END
    ELSE num_nonnulls(shipping_fee_paid_at, shipping_fee_verified_by, shipping_fee_verification_source) = 0 END
  );

CREATE UNIQUE INDEX uq_shipments_ghn_order_code ON public.shipments (ghn_order_code)
  WHERE ghn_order_code IS NOT NULL;
CREATE UNIQUE INDEX uq_shipments_ghn_create_reference ON public.shipments (ghn_create_reference)
  WHERE ghn_create_reference IS NOT NULL;

CREATE TABLE public.shipment_events (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shipment_id integer REFERENCES public.shipments(shipment_id),
  revision integer CHECK (revision > 0),
  actor_user_id integer REFERENCES public.users(user_id),
  event_type text NOT NULL CHECK (btrim(event_type) <> ''),
  event_key text NOT NULL UNIQUE CHECK (btrim(event_key) <> ''),
  ghn_order_code text,
  ghn_create_reference text,
  ghn_raw_status text,
  occurred_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at timestamptz,
  payload jsonb NOT NULL,
  CONSTRAINT chk_shipment_events_farm_approval CHECK (
    event_type NOT IN ('FARM_APPROVED', 'FARM_REJECTED')
    OR (shipment_id IS NOT NULL AND revision IS NOT NULL AND actor_user_id IS NOT NULL
      AND occurred_at IS NOT NULL AND jsonb_typeof(payload) = 'object'
      AND ((NOT (payload ? 'reason') AND event_type = 'FARM_APPROVED')
        OR (jsonb_typeof(payload -> 'reason') IS NOT DISTINCT FROM 'string'
            AND btrim(payload ->> 'reason') <> '')))
  ),
  CONSTRAINT chk_shipment_events_ghn_order_attempt CHECK (
    event_type NOT IN ('GHN_CREATE_REQUESTED', 'GHN_CREATE_FAILED', 'GHN_CREATE_UNKNOWN', 'GHN_ORDER_LINKED',
      'GHN_CANCEL_REQUESTED', 'GHN_CANCEL_FAILED', 'GHN_CANCEL_UNKNOWN', 'GHN_ORDER_CANCELLED')
    OR (shipment_id IS NOT NULL AND revision IS NOT NULL AND occurred_at IS NOT NULL
      AND ghn_create_reference IS NOT NULL AND btrim(ghn_create_reference) <> ''
      AND jsonb_typeof(payload) = 'object'
      AND (event_type IN ('GHN_CREATE_REQUESTED', 'GHN_CREATE_FAILED', 'GHN_CREATE_UNKNOWN')
        OR (ghn_order_code IS NOT NULL AND btrim(ghn_order_code) <> '')))
  )
);

ALTER TABLE public.shipment_events ENABLE ROW LEVEL SECURITY;

CREATE INDEX idx_shipment_events_shipment_received ON public.shipment_events (shipment_id, received_at, event_id);
CREATE INDEX idx_shipment_events_unprocessed ON public.shipment_events (received_at, event_id)
  WHERE processed_at IS NULL;
CREATE UNIQUE INDEX uq_shipment_events_linked_ghn_order ON public.shipment_events (ghn_order_code)
  WHERE event_type = 'GHN_ORDER_LINKED';
CREATE UNIQUE INDEX uq_shipment_events_linked_ghn_reference ON public.shipment_events (ghn_create_reference)
  WHERE event_type = 'GHN_ORDER_LINKED';
CREATE UNIQUE INDEX uq_shipment_events_linked_shipment_revision ON public.shipment_events (shipment_id, revision)
  WHERE event_type = 'GHN_ORDER_LINKED';

COMMIT;
