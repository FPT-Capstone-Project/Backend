BEGIN;

ALTER TABLE public.shipments
  ADD COLUMN delivery_result VARCHAR(10),
  ADD COLUMN confirmed_by INTEGER REFERENCES public.users(user_id),
  ADD COLUMN confirmed_by_role_id INTEGER,
  ADD COLUMN confirmed_at TIMESTAMPTZ,
  ADD CONSTRAINT chk_shipment_delivery_result CHECK (
    delivery_result IS NULL
    OR (status = 'DELIVERED' AND delivery_result = 'SUCCESSFUL')
    OR (status = 'CANCELLED' AND delivery_result = 'FAILED')
  ),
  ADD CONSTRAINT chk_shipment_receipt_audit CHECK (
    num_nonnulls(confirmed_by, confirmed_by_role_id, confirmed_at) IN (0, 3)
    AND (confirmed_by_role_id IS NULL OR confirmed_by_role_id IN (2, 3))
  );

UPDATE public.shipments SET delivery_result = 'SUCCESSFUL' WHERE status = 'DELIVERED';

-- Legacy completed pickup requests recorded handover at completion.
UPDATE public.harvest_requests SET confirmed_at = completed_at
WHERE harvest_method = 'PICKUP' AND status = 'COMPLETED' AND confirmed_at IS NULL;

-- Finish the cultivation stages for legacy harvests already waiting for handover.
WITH ready AS (
  SELECT s.session_id, s.order_id, hr.harvest_request_id,
         COALESCE(h.updated_at, CURRENT_TIMESTAMP) AS completed_at
  FROM public.harvests h
  JOIN public.cultivation_sessions s ON s.session_id = h.session_id
  JOIN public.harvest_requests hr ON hr.harvest_request_id = h.harvest_request_id
    AND hr.session_id = s.session_id
  WHERE h.status = 'COMPLETED' AND s.status = 'HARVESTING'
    AND hr.status NOT IN ('COMPLETED', 'CANCELLED')
),
completed_requests AS (
  UPDATE public.harvest_requests hr SET status = 'COMPLETED', completed_at = r.completed_at
  FROM ready r WHERE hr.harvest_request_id = r.harvest_request_id
),
completed_sessions AS (
  UPDATE public.cultivation_sessions s
  SET status = 'COMPLETED', harvest_status = 'NOT_READY', end_at = r.completed_at
  FROM ready r WHERE s.session_id = r.session_id
),
released_assignments AS (
  UPDATE public.cultivation_session_trays st
  SET status = 'RELEASED', notes = 'Đang chờ vệ sinh sau khi bàn giao thu hoạch'
  FROM ready r WHERE st.session_id = r.session_id AND st.status = 'ACTIVE'
  RETURNING st.tray_id
),
maintenance_trays AS (
  UPDATE public.cultivation_trays SET status = 'MAINTENANCE'
  WHERE tray_id IN (SELECT tray_id FROM released_assignments)
)
UPDATE public.orders o SET status = 'COMPLETED'
WHERE o.order_id IN (SELECT order_id FROM ready)
  AND o.status IN ('CONFIRMED', 'PROCESSING');

COMMIT;
