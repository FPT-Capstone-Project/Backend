BEGIN;

CREATE TABLE public.email_outbox (
  email_type TEXT NOT NULL CHECK (email_type IN ('PAYMENT_PAID', 'HARVEST_READY')),
  reference_id INTEGER NOT NULL,
  recipient TEXT,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'SENDING', 'SENT', 'FAILED', 'UNCERTAIN')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  last_attempt_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (email_type, reference_id)
);

CREATE INDEX email_outbox_due_idx ON public.email_outbox (next_attempt_at)
  WHERE status IN ('PENDING', 'FAILED') AND next_attempt_at IS NOT NULL;

COMMIT;
