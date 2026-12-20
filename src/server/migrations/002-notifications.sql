-- Delivery is the transition to a non-null delivered_at, not a second write
-- to a queue. Resolve the opaque job ID against live, authorized data on read.
CREATE TABLE quill_notification_jobs (
  tenant_id text REFERENCES quill_tenants ON DELETE CASCADE,
  job_id text NOT NULL,
  contract_id text NOT NULL,
  fire_at timestamptz NOT NULL,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  PRIMARY KEY (tenant_id, job_id)
);
CREATE INDEX quill_notification_due ON quill_notification_jobs (tenant_id, fire_at)
  WHERE delivered_at IS NULL AND cancelled_at IS NULL;

CREATE TABLE quill_notification_reads (
  tenant_id text REFERENCES quill_tenants ON DELETE CASCADE,
  job_id text NOT NULL,
  user_id text NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, job_id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES quill_notification_jobs ON DELETE CASCADE
);

ALTER TABLE quill_notification_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE quill_notification_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_only ON quill_notification_jobs
  USING (tenant_id = current_setting('quill.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('quill.tenant_id', true));

ALTER TABLE quill_notification_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE quill_notification_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_only ON quill_notification_reads
  USING (tenant_id = current_setting('quill.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('quill.tenant_id', true));
