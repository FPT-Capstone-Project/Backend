BEGIN;

CREATE TABLE IF NOT EXISTS public.cultivation_knowledge_base (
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

ALTER TABLE public.expert_consultations
  ADD COLUMN IF NOT EXISTS knowledge_id BIGINT
    REFERENCES public.cultivation_knowledge_base(knowledge_id)
    ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_knowledge_issue_type
  ON public.cultivation_knowledge_base(issue_type);
CREATE INDEX IF NOT EXISTS idx_knowledge_approved_active
  ON public.cultivation_knowledge_base(approval_status, is_active)
  WHERE approval_status = 'APPROVED' AND is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_knowledge_keywords
  ON public.cultivation_knowledge_base USING GIN(keywords);
CREATE INDEX IF NOT EXISTS idx_consultation_knowledge
  ON public.expert_consultations(knowledge_id);

COMMIT;
