ALTER TABLE public.harvests
  ADD COLUMN images JSONB NOT NULL DEFAULT '[]'::jsonb;
