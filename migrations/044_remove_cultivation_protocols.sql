BEGIN;

ALTER TABLE IF EXISTS public.cultivation_sessions
  DROP CONSTRAINT IF EXISTS cultivation_sessions_protocol_id_fkey,
  DROP COLUMN IF EXISTS protocol_id;

DROP TABLE IF EXISTS public.cultivation_protocol_steps;
DROP TABLE IF EXISTS public.cultivation_protocols;

COMMIT;
