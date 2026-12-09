BEGIN;

CREATE TABLE IF NOT EXISTS public.cultivation_progress_configs (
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

CREATE INDEX IF NOT EXISTS idx_progress_configs_mushroom_type
  ON public.cultivation_progress_configs(mushroom_type_id);
CREATE INDEX IF NOT EXISTS idx_progress_configs_stage
  ON public.cultivation_progress_configs(stage_code);

INSERT INTO public.cultivation_progress_configs (
  mushroom_type_id, stage_code, progress_percent
)
SELECT mt.mushroom_type_id, stages.stage_code, stages.progress_percent
FROM public.mushroom_types mt
CROSS JOIN (
  VALUES
    ('PENDING', 0),
    ('SPAWN_PENDING', 0),
    ('SPAWN_RESTING', 10),
    ('MYCELIAL_DEVELOPMENT', 10),
    ('THERMAL_SHOCK', 20),
    ('READY_FOR_CULTIVATION', 30),
    ('CULTIVATING', 35),
    ('FRUITING_INITIATION', 35),
    ('PINNING', 50),
    ('YOUNG_FRUITING', 60),
    ('MATURATION', 90),
    ('HARVEST_READY', 95),
    ('HARVESTING', 98),
    ('COMPLETED', 100)
) AS stages(stage_code, progress_percent)
ON CONFLICT (mushroom_type_id, stage_code) DO NOTHING;

COMMIT;
