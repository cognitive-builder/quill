-- Early installations recorded 002 without the contract reference. Job IDs
-- are opaque: only the tenant's next reconciliation can match them to sources.
-- Keep delivery timestamps and receipts; never drop or reissue existing jobs.
ALTER TABLE quill_notification_jobs ADD COLUMN IF NOT EXISTS contract_id text;
ALTER TABLE quill_notification_jobs
  ADD CONSTRAINT quill_active_notification_contract
  CHECK (contract_id IS NOT NULL OR cancelled_at IS NOT NULL) NOT VALID;
