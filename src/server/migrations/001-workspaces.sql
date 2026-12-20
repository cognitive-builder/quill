-- Tenant identity is selected by the server's workspace, never an HTTP header.
CREATE TABLE quill_tenants (
  tenant_id text PRIMARY KEY,
  protected boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE quill_contracts (
  tenant_id text REFERENCES quill_tenants ON DELETE CASCADE,
  contract_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  stage text NOT NULL,
  updated_at timestamptz NOT NULL,
  object_id uuid NOT NULL,
  metadata bytea NOT NULL,
  PRIMARY KEY (tenant_id, contract_id)
);
CREATE INDEX quill_contract_stage ON quill_contracts (tenant_id, stage, updated_at DESC);

CREATE TABLE quill_approvals (
  tenant_id text NOT NULL,
  contract_id text NOT NULL,
  step_id text NOT NULL,
  ordinal integer NOT NULL,
  status text NOT NULL,
  due_at timestamptz,
  payload bytea NOT NULL,
  PRIMARY KEY (tenant_id, contract_id, step_id),
  FOREIGN KEY (tenant_id, contract_id) REFERENCES quill_contracts ON DELETE CASCADE
);
CREATE INDEX quill_pending ON quill_approvals (tenant_id, status, due_at);
CREATE TABLE quill_obligations (
  tenant_id text NOT NULL,
  contract_id text NOT NULL,
  obligation_id text NOT NULL,
  ordinal integer NOT NULL,
  status text NOT NULL,
  due_on date,
  payload bytea NOT NULL,
  PRIMARY KEY (tenant_id, contract_id, obligation_id),
  FOREIGN KEY (tenant_id, contract_id) REFERENCES quill_contracts ON DELETE CASCADE
);
CREATE INDEX quill_deadlines ON quill_obligations (tenant_id, status, due_on);

-- Versioned policy bundles, projects, assistant history, settings and registries.
-- Attachments store only a pointer. Protected payloads use the workspace codec.
CREATE TABLE quill_records (
  tenant_id text REFERENCES quill_tenants ON DELETE CASCADE,
  record_key text NOT NULL,
  payload bytea,
  object_id uuid,
  CHECK ((payload IS NULL) <> (object_id IS NULL)),
  PRIMARY KEY (tenant_id, record_key)
);
CREATE TABLE quill_workflow_events (
  tenant_id text REFERENCES quill_tenants ON DELETE CASCADE,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  payload bytea NOT NULL,
  PRIMARY KEY (tenant_id, sequence)
);

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['quill_tenants', 'quill_contracts', 'quill_approvals',
    'quill_obligations', 'quill_records', 'quill_workflow_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('CREATE POLICY workspace_only ON %I
      USING (tenant_id = current_setting(''quill.tenant_id'',true))
      WITH CHECK (tenant_id = current_setting(''quill.tenant_id'',true))', tbl);
  END LOOP;
END $$;
