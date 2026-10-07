// Seeds two demo tenants (a university classroom and a company), their tokens, a default project each, the Linden-5 backend row,
// and the algorithm templates as saved circuits for the first tenant. Idempotent; `--reset` truncates first. Demo tokens are local only.
import pg from "pg";
import { MockQpu, TEMPLATES } from "../../../packages/domain/src/index.ts";
import { sha256 } from "./db.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ORGS = [
  { id: uuid(1), slug: "usf-physics", name: "USF Physics (classroom demo)", plan: "classroom", project: uuid(101) },
  { id: uuid(2), slug: "acme-quantum", name: "Acme Quantum (enterprise demo)", plan: "enterprise", project: uuid(102) },
] as const;
export const TOKENS = [
  { token: "usf-author-demo", org: "usf-physics", role: "operator" },
  { token: "usf-student-demo", org: "usf-physics", role: "viewer" },
  { token: "acme-author-demo", org: "acme-quantum", role: "operator" },
] as const;

export async function seed(url = process.env.OWNER_DATABASE_URL ?? "postgresql://quantum:owner-dev-only@127.0.0.1:55510/quantum", reset = false) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query("BEGIN");
  if (reset) await c.query("TRUNCATE shares, experiments, simulation_runs, circuit_versions, circuits, projects, backends, api_tokens, idempotency_keys, audit_log, client_telemetry, organizations CASCADE");
  if ((await c.query("SELECT count(*)::int n FROM organizations")).rows[0].n > 0 && !reset) { await c.query("ROLLBACK"); await c.end(); console.log(JSON.stringify({ msg: "already seeded" })); return; }
  for (const o of ORGS) {
    await c.query("INSERT INTO organizations (id, slug, name, plan) VALUES ($1,$2,$3,$4)", [o.id, o.slug, o.name, o.plan]);
    await c.query("INSERT INTO projects (id, tenant_id, owner_id, name, created_by) VALUES ($1,$2,$2,$3,'seed')", [o.project, o.id, "Default project"]);
  }
  for (const t of TOKENS) await c.query("INSERT INTO api_tokens (token_sha256, organization_id, role, label) VALUES ($1,$2,$3,$4)", [sha256(t.token), ORGS.find((o) => o.slug === t.org)!.id, t.role, t.token]);
  const info = new MockQpu().describe();
  await c.query("INSERT INTO backends (id, name, online, info) VALUES ($1,$2,true,$3)", [info.id, info.name, info]);
  let k = 0;
  for (const t of TEMPLATES) {
    const id = uuid(1000 + ++k), org = ORGS[0];
    await c.query("INSERT INTO circuits (id, tenant_id, project_id, name, qubit_count, version, circuit_json, created_by) VALUES ($1,$2,$3,$4,$5,1,$6,'seed')", [id, org.id, org.project, t.name, t.circuit.qubits, t.circuit]);
    await c.query("INSERT INTO circuit_versions (circuit_id, tenant_id, version, circuit_json) VALUES ($1,$2,1,$3)", [id, org.id, t.circuit]);
  }
  await c.query("COMMIT");
  await c.end();
  console.log(JSON.stringify({ msg: "seeded", tenants: ORGS.length, circuits: TEMPLATES.length }));
}

if (import.meta.url === `file://${process.argv[1]}`) await seed(undefined, process.argv.includes("--reset"));
