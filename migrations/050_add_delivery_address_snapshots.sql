BEGIN;

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS delivery_address_details JSONB;

ALTER TABLE public.harvest_requests
  ADD COLUMN IF NOT EXISTS delivery_address_snapshot JSONB;

ALTER TABLE public.shipments
  DROP CONSTRAINT chk_shipment_receipt_audit,
  ADD CONSTRAINT chk_shipment_receipt_audit CHECK (
    num_nonnulls(confirmed_by, confirmed_by_role_id, confirmed_at) IN (0, 3)
    AND (confirmed_by_role_id IS NULL OR confirmed_by_role_id IN (1, 2, 3))
  );

COMMIT;
