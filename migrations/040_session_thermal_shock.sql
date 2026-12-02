BEGIN;

ALTER TABLE public.cultivation_sessions
  DROP CONSTRAINT IF EXISTS cultivation_sessions_status_check;
ALTER TABLE public.cultivation_sessions
  DROP CONSTRAINT IF EXISTS chk_session_status;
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

COMMIT;
