// API contract, authorization matrix, tenant isolation, idempotency, the hardware queue (with a backend outage) and sharing, against
// a real Postgres. Every response body is validated against the OpenAPI document the server publishes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Ajv } from "ajv";
import pg from "pg";
import { migrate } from "../src/migrate.ts";
import { seed } from "../src/seed.ts";
import { build, HARDWARE_QUOTA_PER_HOUR } from "../src/server.ts";
import { canonical, pool } from "../src/db.ts";
import { TEMPLATES } from "../../../packages/domain/src/index.ts";

type App = Awaited<ReturnType<typeof build>> & { drain: () => Promise<void> };
let app: App;
let spec: { paths: Record<string, Record<string, { responses: Record<string, { content?: { "application/json"?: { schema: object } } }> }>> };
const ajv = new Ajv({ strict: false, allErrors: true });
ajv.addFormat("uuid", /^[0-9a-f-]{36}$/).addFormat("date-time", (s: string) => !Number.isNaN(Date.parse(s)));
const AUTHOR = { authorization: "Bearer usf-author-demo" }, STUDENT = { authorization: "Bearer usf-student-demo" }, OTHER = { authorization: "Bearer acme-author-demo" };
let key = 0;
const K = () => ({ "idempotency-key": `test-key-${++key}-${Date.now()}` });

async function call(method: "GET" | "POST" | "PUT", url: string, headers: Record<string, string> = {}, body?: unknown, route?: string) {
  const r = await app.inject({ method, url, headers: body !== undefined ? { "content-type": "application/json", ...headers } : headers, payload: body !== undefined ? JSON.stringify(body) : undefined });
  const path = route ?? url.split("?")[0];
  const schema = spec.paths[path]?.[method.toLowerCase()]?.responses?.[String(r.statusCode)]?.content?.["application/json"]?.schema;
  if (schema && r.headers["content-type"]?.toString().includes("json") && !ajv.validate(schema, r.json())) throw new Error(`${method} ${url} ${r.statusCode} breaks its OpenAPI schema: ${ajv.errorsText()}`);
  return r;
}

beforeAll(async () => {
  await migrate();
  await seed(undefined, true);
  app = (await build({ logger: false, rateLimit: 60, mail: null, queue: false })) as App;
  await app.ready();
  spec = app.swagger() as unknown as typeof spec;
}, 120_000);
afterAll(async () => { await app.close(); await pool.end(); });

describe("contract", () => {
  it("OpenAPI 3.1 covers the blueprint's endpoints", () => {
    const s = app.swagger() as { openapi: string; paths: Record<string, unknown> };
    expect(s.openapi).toBe("3.1.0");
    for (const p of ["/v1/circuits", "/v1/circuits/{id}", "/v1/circuits/{id}/simulate", "/v1/runs/{id}", "/v1/circuits/{id}/hardware", "/v1/algorithms", "/v1/circuits/{id}/share"]) expect(Object.keys(s.paths)).toContain(p);
  });
  it("lists algorithms and paginates circuits", async () => {
    expect((await call("GET", "/v1/algorithms")).json().items.map((a: { id: string }) => a.id)).toEqual(TEMPLATES.map((t) => t.id));
    const a = await call("GET", "/v1/circuits?limit=3", AUTHOR);
    expect(a.json().items).toHaveLength(3);
    const b = await call("GET", `/v1/circuits?limit=10&cursor=${a.json().nextCursor}`, AUTHOR);
    expect(b.json().items).toHaveLength(4);
    expect(b.json().nextCursor).toBeNull();
  });
});

describe("circuits and simulation", () => {
  let id = "";
  it("creates, versions and validates circuits", async () => {
    const r = await call("POST", "/v1/circuits", { ...AUTHOR, ...K() }, { name: "bell", circuit: TEMPLATES[0].circuit });
    expect(r.statusCode).toBe(201);
    id = r.json().id;
    expect(r.json().version).toBe(1);
    const u = await call("PUT", `/v1/circuits/${id}`, { ...AUTHOR, ...K() }, { circuit: TEMPLATES[1].circuit }, "/v1/circuits/{id}");
    expect(u.json().version).toBe(2);
    expect(u.json().qubits).toBe(3);
    const bad = await call("POST", "/v1/circuits", { ...AUTHOR, ...K() }, { circuit: { qubits: 2, steps: [[{ gate: "CNOT", qubits: [0, 0] }]] } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("invalid_circuit");
    expect((await call("POST", "/v1/circuits", { ...AUTHOR, ...K() }, { circuit: { qubits: 40, steps: [] } })).statusCode).toBe(400);
  });
  it("simulates exactly, with noise, and with the stabilizer for large Clifford circuits", async () => {
    const r = await call("POST", `/v1/circuits/${id}/simulate`, { ...AUTHOR, ...K() }, { shots: 2000, seed: 3 }, "/v1/circuits/{id}/simulate");
    expect(r.statusCode).toBe(201);
    const j = r.json();
    expect(j.backendType).toBe("statevector");
    expect(j.backendName).toBe("rust-wasm");
    expect(Object.keys(j.result.counts).sort()).toEqual(["000", "111"]);
    const nz = await call("POST", `/v1/circuits/${id}/simulate`, { ...AUTHOR, ...K() }, { shots: 2000, seed: 3, noise: { depol1: 0.01, depol2: 0.03, damping: 0.02, readout: 0.02 } }, "/v1/circuits/{id}/simulate");
    expect(nz.json().backendType).toBe("density-matrix");
    expect(Object.keys(nz.json().result.noisyCounts).length).toBeGreaterThan(2);
    expect((await call("POST", `/v1/circuits/${id}/simulate`, { ...AUTHOR, ...K() }, { shots: 10, noise: { depol1: 3, depol2: 0, damping: 0, readout: 0 } }, "/v1/circuits/{id}/simulate")).json().error.code).toBe("invalid_noise");
    const ghz = { qubits: 20, steps: [[{ gate: "H", qubits: [0] }], ...Array.from({ length: 19 }, (_, i) => [{ gate: "CNOT", qubits: [i, i + 1] }])] };
    const big = await call("POST", "/v1/circuits", { ...AUTHOR, ...K() }, { circuit: ghz });
    const s = await call("POST", `/v1/circuits/${big.json().id}/simulate`, { ...AUTHOR, ...K() }, { shots: 200 }, "/v1/circuits/{id}/simulate");
    expect(s.json().backendType).toBe("stabilizer");
    for (const k of Object.keys(s.json().result.counts)) expect(k === "0".repeat(20) || k === "1".repeat(20)).toBe(true);
    const run = await call("GET", `/v1/runs/${r.json().id}`, AUTHOR, undefined, "/v1/runs/{id}");
    expect(run.json().status).toBe("completed");
  });
  it("idempotency: same key and body replays; same key, different body is a conflict; missing key is rejected", async () => {
    const h = { ...AUTHOR, "idempotency-key": "fixed-key-123456" };
    const a = await call("POST", "/v1/circuits", h, { name: "x", circuit: TEMPLATES[0].circuit });
    const b = await call("POST", "/v1/circuits", h, { name: "x", circuit: TEMPLATES[0].circuit });
    expect(b.headers["idempotent-replayed"]).toBe("true");
    expect(b.json().id).toBe(a.json().id);
    expect((await call("POST", "/v1/circuits", h, { name: "y", circuit: TEMPLATES[0].circuit })).statusCode).toBe(409);
    expect((await call("POST", "/v1/circuits", AUTHOR, { circuit: TEMPLATES[0].circuit })).statusCode).toBe(400);
  });
});

describe("authorization and tenant isolation", () => {
  it("needs a token; viewers read but cannot write; another tenant sees nothing and gets 404", async () => {
    expect((await call("GET", "/v1/circuits")).statusCode).toBe(401);
    expect((await call("GET", "/v1/circuits", { authorization: "Bearer nope" })).statusCode).toBe(401);
    const mine = (await call("GET", "/v1/circuits?limit=1", AUTHOR)).json().items[0].id;
    expect((await call("GET", `/v1/circuits/${mine}`, STUDENT, undefined, "/v1/circuits/{id}")).statusCode).toBe(200);
    expect((await call("POST", "/v1/circuits", { ...STUDENT, ...K() }, { circuit: TEMPLATES[0].circuit })).statusCode).toBe(403);
    expect((await call("POST", `/v1/circuits/${mine}/simulate`, { ...STUDENT, ...K() }, { shots: 10 }, "/v1/circuits/{id}/simulate")).statusCode).toBe(403);
    expect((await call("GET", "/v1/circuits", OTHER)).json().items).toHaveLength(0);
    expect((await call("GET", `/v1/circuits/${mine}`, OTHER, undefined, "/v1/circuits/{id}")).statusCode).toBe(404);
    expect((await call("PUT", `/v1/circuits/${mine}`, { ...OTHER, ...K() }, { circuit: TEMPLATES[0].circuit }, "/v1/circuits/{id}")).statusCode).toBe(404);
    expect((await call("POST", `/v1/circuits/${mine}/hardware`, { ...OTHER, ...K() }, { shots: 10 }, "/v1/circuits/{id}/hardware")).statusCode).toBe(404);
  });
  it("row-level security holds with no tenant, with a pooled connection's empty tenant, and against cross-tenant inserts", async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL ?? "postgresql://quantum_app:app-dev-only@127.0.0.1:55510/quantum" });
    await c.connect();
    expect((await c.query("SELECT count(*)::int n FROM circuits")).rows[0].n).toBe(0);
    await c.query("BEGIN"); await c.query("SELECT set_config('app.tenant', (SELECT id::text FROM organizations WHERE slug = 'usf-physics'), true)");
    expect((await c.query("SELECT count(*)::int n FROM circuits")).rows[0].n).toBeGreaterThan(5);
    await c.query("COMMIT");
    expect((await c.query("SELECT current_setting('app.tenant', true) s")).rows[0].s).toBe("");
    expect((await c.query("SELECT count(*)::int n FROM circuits")).rows[0].n).toBe(0);
    await c.query("BEGIN"); await c.query("SELECT set_config('app.tenant', (SELECT id::text FROM organizations WHERE slug = 'acme-quantum'), true)");
    await expect(c.query("INSERT INTO circuits (id, tenant_id, qubit_count, version, circuit_json) SELECT gen_random_uuid(), id, 1, 1, '{}' FROM organizations WHERE slug = 'usf-physics'")).rejects.toThrow(/row-level security/);
    await c.query("ROLLBACK"); await c.end();
  });
});

describe("hardware queue", () => {
  it("queues FIFO, holds jobs while the backend is offline, completes when it returns", async () => {
    const id = (await call("GET", "/v1/circuits?limit=1", AUTHOR)).json().items[0].id; // Bell (seeded first)
    const j = await call("POST", `/v1/circuits/${id}/hardware`, { ...AUTHOR, ...K() }, { shots: 500 }, "/v1/circuits/{id}/hardware");
    expect(j.statusCode).toBe(202);
    expect(j.json().status).toBe("queued");
    expect(j.json().queuePosition).toBe(0);
    expect((await call("POST", "/v1/admin/backends/linden-5", AUTHOR, { online: false }, "/v1/admin/backends/{id}")).json().online).toBe(false);
    await app.drain(); await app.drain();
    const held = await call("GET", `/v1/runs/${j.json().id}`, AUTHOR, undefined, "/v1/runs/{id}");
    expect(held.json().status).toBe("queued");
    expect(held.json().message).toMatch(/offline/);
    expect(held.json().attempts).toBe(2);
    await call("POST", "/v1/admin/backends/linden-5", AUTHOR, { online: true }, "/v1/admin/backends/{id}");
    await app.drain(); // -> running
    expect((await call("GET", `/v1/runs/${j.json().id}`, AUTHOR, undefined, "/v1/runs/{id}")).json().status).toBe("running");
    await new Promise((r) => setTimeout(r, 2100));
    await app.drain(); // -> completed
    const done = await call("GET", `/v1/runs/${j.json().id}`, AUTHOR, undefined, "/v1/runs/{id}");
    expect(done.json().status).toBe("completed");
    expect(done.json().result.swaps).toBe(0);
    expect(Object.values(done.json().result.counts as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(500);
    expect((await call("GET", `/v1/runs/${j.json().id}`, OTHER, undefined, "/v1/runs/{id}")).statusCode).toBe(404);
  }, 30_000);
  it("refuses circuits the backend cannot run, and enforces the hourly quota", async () => {
    const six = await call("POST", "/v1/circuits", { ...OTHER, ...K() }, { circuit: { qubits: 6, steps: [[{ gate: "H", qubits: [5] }]] } });
    expect((await call("POST", `/v1/circuits/${six.json().id}/hardware`, { ...OTHER, ...K() }, { shots: 10 }, "/v1/circuits/{id}/hardware")).json().error.code).toBe("not_executable");
    const small = await call("POST", "/v1/circuits", { ...OTHER, ...K() }, { circuit: TEMPLATES[0].circuit });
    let last = 0;
    for (let i = 0; i <= HARDWARE_QUOTA_PER_HOUR; i++) last = (await call("POST", `/v1/circuits/${small.json().id}/hardware`, { ...OTHER, ...K() }, { shots: 10 }, "/v1/circuits/{id}/hardware")).statusCode;
    expect(last).toBe(429);
  }, 30_000);
});

describe("sharing, audit, operations", () => {
  it("shares a version read-only by token", async () => {
    const id = (await call("GET", "/v1/circuits?limit=1", AUTHOR)).json().items[0].id;
    const s = await call("POST", `/v1/circuits/${id}/share`, { ...AUTHOR, ...K() }, {}, "/v1/circuits/{id}/share");
    expect(s.statusCode).toBe(201);
    const pub = await call("GET", `/v1/shared/${s.json().token}`, {}, undefined, "/v1/shared/{token}");
    expect(pub.json().circuit.qubits).toBe(2);
    expect((await call("GET", "/v1/shared/not-a-real-token-xxxxxxxx", {}, undefined, "/v1/shared/{token}")).statusCode).toBe(404);
  });
  it("keeps a valid hash-chained audit log per tenant, independent of jsonb key order", async () => {
    const a = await call("GET", "/v1/audit", AUTHOR);
    expect(a.json().chainValid).toBe(true);
    expect(a.json().items.map((x: { action: string }) => x.action)).toContain("hardware.submit");
    expect(canonical({ b: 1, a: [{ y: 2, x: 1 }] })).toBe(canonical({ a: [{ x: 1, y: 2 }], b: 1 }));
  });
  it("trace ids, metrics, rate limit", async () => {
    const tp = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01";
    const r = await app.inject({ method: "GET", url: "/v1/algorithms", headers: { traceparent: tp } });
    expect(String(r.headers.traceparent)).toContain("0123456789abcdef0123456789abcdef");
    expect((await app.inject({ method: "GET", url: "/metrics" })).body).toMatch(/quantum_queue_depth \d+/);
    let last = 200;
    for (let i = 0; i < 80 && last !== 429; i++) last = (await app.inject({ method: "GET", url: "/v1/algorithms", headers: STUDENT })).statusCode;
    expect(last).toBe(429);
  });
});
