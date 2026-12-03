BEGIN;

-- A pre-dispatch cancellation preserves its link while allowing a later delivery.
ALTER TABLE public.shipments DROP CONSTRAINT shipments_harvest_request_id_key;
CREATE UNIQUE INDEX uq_shipments_harvest_request
  ON public.shipments (harvest_request_id)
  WHERE status <> 'CANCELLED' OR delivery_result IS NOT NULL OR shipped_at IS NOT NULL
    OR delivered_at IS NOT NULL OR confirmed_at IS NOT NULL;

COMMIT;
