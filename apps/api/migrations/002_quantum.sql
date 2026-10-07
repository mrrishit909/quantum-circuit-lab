-- QUANTUM tables (blueprint 09 section 5) with tenant_id, created_by, updated_at, soft delete and row-level security added.
-- (+) marks additions to the blueprint's model.
CREATE TABLE projects (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),     -- (+)
  owner_id UUID NOT NULL,
  name TEXT NOT NULL,
  created_by TEXT, updated_at TIMESTAMPTZ DEFAULT now(), deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE circuits (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),     -- (+)
  project_id UUID REFERENCES projects(id),
  name TEXT,
  qubit_count INT NOT NULL CHECK (qubit_count BETWEEN 1 AND 24),
  version INT NOT NULL,
  circuit_json JSONB NOT NULL,
  created_by TEXT, updated_at TIMESTAMPTZ DEFAULT now(), deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE circuit_versions (                              -- (+) every PUT keeps the previous version
  circuit_id UUID REFERENCES circuits(id),
  tenant_id UUID NOT NULL REFERENCES organizations(id),
  version INT NOT NULL,
  circuit_json JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (circuit_id, version)
);

CREATE TABLE simulation_runs (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),     -- (+)
  circuit_id UUID REFERENCES circuits(id),
  circuit_version INT,                                      -- (+)
  shots INT CHECK (shots BETWEEN 1 AND 100000),
  backend_type TEXT CHECK (backend_type IN ('statevector','density-matrix','stabilizer','hardware')),
  backend_name TEXT,
  status TEXT CHECK (status IN ('queued','running','completed','failed')),
  statevector_uri TEXT,
  result_json JSONB,
  message TEXT,                                             -- (+) why a job waits or failed
  attempts INT DEFAULT 0,                                   -- (+)
  created_by TEXT,
  queued_at TIMESTAMPTZ DEFAULT now(),                      -- (+)
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);
CREATE INDEX simulation_runs_queue ON simulation_runs (status, queued_at) WHERE status IN ('queued','running');

CREATE TABLE experiments (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),     -- (+)
  project_id UUID REFERENCES projects(id),
  name TEXT,
  variants JSONB,
  metrics JSONB,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE shares (                                        -- (+) read-only public links
  token TEXT PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),
  circuit_id UUID REFERENCES circuits(id),
  version INT NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE backends (                                      -- (+) hardware adapters and their status
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  online BOOLEAN NOT NULL DEFAULT true,
  info JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE client_telemetry (id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), sample JSONB NOT NULL);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'quantum_app') THEN CREATE ROLE quantum_app LOGIN PASSWORD 'app-dev-only'; END IF;
END $$;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO quantum_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO quantum_app;
REVOKE UPDATE, DELETE ON audit_log FROM quantum_app;
-- pooled connections come back with app.tenant = '' (not NULL): NULLIF turns that into "no tenant" instead of a cast error
DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['projects','circuits','circuit_versions','simulation_runs','experiments','shares','audit_log','idempotency_keys'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid)', t);
  END LOOP;
END $$;
