// QUANTUM API: one Fastify process standing in for the blueprint's project, circuit, simulation, algorithm, job, hardware-adapter
// and collaboration services (see README "Not built"). Simulations run in-request; hardware submissions go through a queue in
// Postgres that a background loop drains against the mock backend, with the backend's online flag as the failure switch.
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import swagger from "@fastify/swagger";
import { randomBytes, randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import pg from "pg";
import {
  MockQpu, MAX_DM_QUBITS, TEMPLATES, distribution, isClifford, noisyProbabilities, probabilities, rng, run, sample, stabilizerSample, validate, validateNoise,
  type Circuit, type Kernel, type Noise,
} from "../../../packages/domain/src/index.ts";
import { loadWasm } from "../../../packages/domain/src/wasm.ts";
import { readFileSync } from "node:fs";
import { audit, pool, sha256, withTenant } from "./db.ts";

interface Auth { org: string; slug: string; role: "viewer" | "operator" | "admin"; label: string }
declare module "fastify" { interface FastifyRequest { auth?: Auth; traceId: string; t0: bigint } }
class ApiError extends Error {
  status: number; code: string; details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) { super(message); this.status = status; this.code = code; this.details = details; }
}

const Err = { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, traceId: { type: "string" }, details: {} }, required: ["code", "message"] } }, required: ["error"] };
const Any = { type: "object", additionalProperties: true };
const CircuitS = { type: "object", additionalProperties: true, required: ["qubits", "steps"], properties: { qubits: { type: "integer" }, steps: { type: "array", items: { type: "array", items: Any } } } };
const CircuitRecord = { type: "object", required: ["id", "version", "qubits", "circuit"], properties: { id: { type: "string" }, projectId: { type: "string" }, name: { type: ["string", "null"] }, version: { type: "integer" }, qubits: { type: "integer" }, circuit: CircuitS, createdAt: { type: "string" } } };
const RunS = { type: "object", required: ["id", "status", "backendType"], properties: { id: { type: "string" }, circuitId: { type: "string" }, circuitVersion: { type: "integer" }, status: { type: "string", enum: ["queued", "running", "completed", "failed"] }, backendType: { type: "string" }, backendName: { type: "string" }, shots: { type: "integer" }, queuePosition: { type: "integer" }, etaS: { type: "number" }, message: { type: ["string", "null"] }, attempts: { type: "integer" }, result: { type: ["object", "null"], additionalProperties: true } } };
const NoiseS = { type: "object", properties: { depol1: { type: "number" }, depol2: { type: "number" }, damping: { type: "number" }, readout: { type: "number" } }, required: ["depol1", "depol2", "damping", "readout"] };
const idem = { type: "object", properties: { "idempotency-key": { type: "string", minLength: 8, maxLength: 128 } }, required: ["idempotency-key"] };
const sec = [{ bearer: [] }];
const idParam = { type: "object", properties: { id: { type: "string" } }, required: ["id"] };

function limiter(capacity: number, perSec: number) {
  const b = new Map<string, { tokens: number; at: number }>();
  return (key: string) => {
    const now = Date.now(), s = b.get(key) ?? { tokens: capacity, at: now };
    s.tokens = Math.min(capacity, s.tokens + ((now - s.at) / 1000) * perSec); s.at = now;
    const ok = s.tokens >= 1;
    if (ok) s.tokens -= 1;
    b.set(key, s);
    return { ok, remaining: Math.floor(s.tokens), resetS: Math.ceil((capacity - s.tokens) / perSec) };
  };
}

const rowCircuit = (x: Record<string, unknown>) => ({ id: x.id as string, projectId: x.project_id as string, name: x.name as string | null, version: x.version as number, qubits: x.qubit_count as number, circuit: x.circuit_json as Circuit, createdAt: new Date(x.created_at as string).toISOString() });
const rowRun = (x: Record<string, unknown>, extra: { queuePosition?: number; etaS?: number } = {}) => ({
  id: x.id as string, circuitId: x.circuit_id as string, circuitVersion: x.circuit_version as number, status: x.status as string, backendType: x.backend_type as string, backendName: x.backend_name as string,
  shots: x.shots as number, message: (x.message as string | null) ?? null, attempts: x.attempts as number, result: (x.result_json as object | null) ?? null, ...extra,
});

export const HARDWARE_QUOTA_PER_HOUR = 20;

export async function build(opts: { rateLimit?: number; mail?: { host: string; port: number } | null; logger?: boolean; queue?: boolean; ownerUrl?: string } = {}) {
  const app = Fastify({ logger: opts.logger ?? true, genReqId: () => randomBytes(8).toString("hex"), bodyLimit: 512 * 1024 });
  let kernel: Kernel | undefined;
  try { kernel = (await loadWasm(readFileSync(new URL("../../../packages/domain/wasm/statevector.wasm", import.meta.url)))).kernel; } catch { kernel = undefined; }
  const qpu = new MockQpu();
  const limit = limiter(opts.rateLimit ?? 120, (opts.rateLimit ?? 120) / 60);
  const mailer = opts.mail === null ? null : nodemailer.createTransport({ host: opts.mail?.host ?? process.env.MAIL_HOST ?? "127.0.0.1", port: opts.mail?.port ?? Number(process.env.MAIL_PORT ?? 1025), secure: false });
  const owner = new pg.Pool({ connectionString: opts.ownerUrl ?? process.env.OWNER_DATABASE_URL ?? "postgresql://quantum:owner-dev-only@127.0.0.1:55510/quantum", max: 3 });
  const metrics = new Map<string, { n: number; errors: number; lat: number[] }>();

  await app.register(swagger, {
    openapi: { openapi: "3.1.0", info: { title: "QUANTUM API", version: "1.0.0", description: "Visual quantum circuit lab API. Mutations need an Idempotency-Key header. Errors are {error:{code,message,traceId}}. Simulated backends only: the hardware backend Linden-5 is a mock." },
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } }, servers: [{ url: "http://localhost:8510" }] },
  });

  app.addHook("onRequest", async (req, reply) => {
    req.t0 = process.hrtime.bigint();
    const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-0[01]$/.exec(String(req.headers.traceparent ?? ""));
    req.traceId = m ? m[1] : randomBytes(16).toString("hex");
    reply.header("traceparent", `00-${req.traceId}-${randomBytes(8).toString("hex")}-01`);
    reply.header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer").header("cache-control", "no-store");
    const origin = String(req.headers.origin ?? "");
    const allowed = (process.env.CORS_ORIGINS ?? "http://localhost:8511,http://127.0.0.1:8511,http://localhost:3000").split(",");
    if (allowed.includes(origin)) reply.header("access-control-allow-origin", origin).header("vary", "origin").header("access-control-allow-methods", "GET,POST,PUT,OPTIONS").header("access-control-allow-headers", "authorization,content-type,idempotency-key,traceparent").header("access-control-expose-headers", "traceparent,ratelimit-limit,ratelimit-remaining,ratelimit-reset");
    if (req.method === "OPTIONS") return reply.code(204).send();
    const h = String(req.headers.authorization ?? "");
    if (h.startsWith("Bearer ")) {
      const r = await pool.query("SELECT t.role, t.label, o.id, o.slug FROM api_tokens t JOIN organizations o ON o.id = t.organization_id WHERE t.token_sha256 = $1", [sha256(h.slice(7))]);
      if (!r.rows[0]) throw new ApiError(401, "unauthenticated", "unknown token");
      req.auth = { org: r.rows[0].id, slug: r.rows[0].slug, role: r.rows[0].role, label: r.rows[0].label };
    }
    const rl = limit(req.auth?.label ?? req.ip);
    reply.header("ratelimit-limit", opts.rateLimit ?? 120).header("ratelimit-remaining", rl.remaining).header("ratelimit-reset", rl.resetS);
    if (!rl.ok) { reply.header("retry-after", rl.resetS); throw new ApiError(429, "rate_limited", "too many requests"); }
  });
  app.addHook("onResponse", async (req, reply) => {
    const route = `${req.method} ${req.routeOptions.url ?? "unmatched"}`;
    const m = metrics.get(route) ?? { n: 0, errors: 0, lat: [] };
    m.n++; if (reply.statusCode >= 500) m.errors++;
    m.lat.push(Number(process.hrtime.bigint() - req.t0) / 1e6); if (m.lat.length > 2000) m.lat.shift();
    metrics.set(route, m);
    req.log.info({ traceId: req.traceId, route, status: reply.statusCode, tenant: req.auth?.slug }, "request");
  });
  app.setErrorHandler((e: Error & { statusCode?: number; validation?: unknown }, req, reply) => {
    if (e instanceof ApiError) return reply.code(e.status).send({ error: { code: e.code, message: e.message, traceId: req.traceId, details: e.details } });
    if (e.validation) return reply.code(400).send({ error: { code: "invalid_request", message: e.message, traceId: req.traceId } });
    req.log.error({ err: e, traceId: req.traceId }, "unhandled");
    return reply.code(e.statusCode && e.statusCode < 500 ? e.statusCode : 500).send({ error: { code: "internal", message: e.statusCode && e.statusCode < 500 ? e.message : "internal error", traceId: req.traceId } });
  });

  const need = (req: FastifyRequest, role?: "operator"): Auth => {
    if (!req.auth) throw new ApiError(401, "unauthenticated", "Bearer token required");
    if (role && req.auth.role === "viewer") throw new ApiError(403, "forbidden", "viewer tokens cannot change anything");
    return req.auth;
  };
  async function idempotent(req: FastifyRequest, reply: FastifyReply, runIt: () => Promise<{ status: number; body: unknown }>) {
    const a = need(req, "operator");
    const key = String(req.headers["idempotency-key"]);
    const hash = sha256(JSON.stringify(req.body ?? null) + req.url);
    const prior = await withTenant(a.org, (c) => c.query("SELECT request_sha256, status, response FROM idempotency_keys WHERE key = $1", [key]));
    if (prior.rows[0]) {
      if (prior.rows[0].request_sha256 !== hash) throw new ApiError(409, "idempotency_conflict", "this Idempotency-Key was used with a different request");
      return reply.code(prior.rows[0].status).header("idempotent-replayed", "true").send(prior.rows[0].response);
    }
    const out = await runIt();
    await withTenant(a.org, (c) => c.query("INSERT INTO idempotency_keys (tenant_id, key, method, path, request_sha256, status, response) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING", [a.org, key, req.method, req.url, hash, out.status, out.body]));
    return reply.code(out.status).send(out.body);
  }
  const checkCircuit = (c: unknown) => { const e = validate(c); if (e.length) throw new ApiError(400, "invalid_circuit", e.join("; "), e); return c as Circuit; };
  const getCircuit = async (org: string, id: string) => {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ApiError(400, "invalid_request", "bad id");
    const r = await withTenant(org, (c) => c.query("SELECT * FROM circuits WHERE id = $1 AND deleted_at IS NULL", [id]));
    if (!r.rows[0]) throw new ApiError(404, "not_found", `no circuit ${id}`); // other tenants' rows are invisible: 404, not 403
    return r.rows[0];
  };

  // ---- ops ----
  app.get("/healthz", { schema: { hide: true } }, async () => { await pool.query("SELECT 1"); return { ok: true, wasm: !!kernel }; });
  app.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());
  app.get("/metrics", { schema: { hide: true } }, async (_, reply) => {
    const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
    const lines = ["# TYPE quantum_requests_total counter", "# TYPE quantum_request_latency_ms summary"];
    for (const [r, m] of metrics) {
      const l = `route="${r}"`;
      lines.push(`quantum_requests_total{${l}} ${m.n}`, `quantum_request_errors_total{${l}} ${m.errors}`);
      for (const p of [0.5, 0.95, 0.99]) lines.push(`quantum_request_latency_ms{${l},quantile="${p}"} ${q(m.lat, p).toFixed(2)}`);
    }
    const qd = await owner.query("SELECT count(*) FILTER (WHERE status = 'queued')::int queued, count(*) FILTER (WHERE status = 'running')::int running FROM simulation_runs");
    lines.push(`quantum_queue_depth ${qd.rows[0].queued}`, `quantum_jobs_running ${qd.rows[0].running}`, `quantum_db_pool_total ${pool.totalCount}`, `quantum_db_pool_waiting ${pool.waitingCount}`);
    return reply.type("text/plain; version=0.0.4").send(lines.join("\n") + "\n");
  });
  app.post("/v1/telemetry", { schema: { hide: true } }, async (req, reply) => {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (!body || typeof body !== "object") throw new ApiError(400, "invalid_request", "telemetry sample must be an object");
    await owner.query("INSERT INTO client_telemetry (sample) VALUES ($1)", [body]);
    return reply.code(204).send();
  });

  // ---- circuits ----
  app.post("/v1/circuits", { schema: { tags: ["circuits"], security: sec, headers: idem, body: { type: "object", required: ["circuit"], properties: { name: { type: "string", maxLength: 120 }, projectId: { type: "string" }, circuit: CircuitS } }, response: { 201: CircuitRecord, 400: Err, 401: Err, 403: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const b = req.body as { name?: string; projectId?: string; circuit: unknown };
      const c = checkCircuit(b.circuit);
      const row = await withTenant(a.org, async (db) => {
        const p = b.projectId ?? (await db.query("SELECT id FROM projects ORDER BY created_at LIMIT 1")).rows[0]?.id;
        if (!p || !(await db.query("SELECT 1 FROM projects WHERE id = $1", [p])).rowCount) throw new ApiError(404, "not_found", "no such project");
        const id = randomUUID();
        const r = await db.query("INSERT INTO circuits (id, tenant_id, project_id, name, qubit_count, version, circuit_json, created_by) VALUES ($1,$2,$3,$4,$5,1,$6,$7) RETURNING *", [id, a.org, p, b.name ?? null, c.qubits, c, a.label]);
        await db.query("INSERT INTO circuit_versions (circuit_id, tenant_id, version, circuit_json) VALUES ($1,$2,1,$3)", [id, a.org, c]);
        await audit(db, a.org, a.label, "circuit.create", id, { qubits: c.qubits }, req.traceId);
        return r.rows[0];
      });
      return { status: 201, body: rowCircuit(row) };
    }));

  app.get("/v1/circuits", { schema: { tags: ["circuits"], security: sec, querystring: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 200, default: 50 }, cursor: { type: "string" } } }, response: { 200: { type: "object", properties: { items: { type: "array", items: CircuitRecord }, nextCursor: { type: ["string", "null"] } } }, 401: Err } } }, async (req) => {
    const a = need(req);
    const q = req.query as { limit: number; cursor?: string };
    // keyset cursor on (created_at, id): the cursor is the last id, so Postgres' microsecond timestamps never round-trip through JS
    const after = q.cursor ? Buffer.from(q.cursor, "base64url").toString() : null;
    if (after && !/^[0-9a-f-]{36}$/.test(after)) throw new ApiError(400, "invalid_request", "bad cursor");
    const r = await withTenant(a.org, (c) => c.query(`SELECT * FROM circuits WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR (created_at, id) > (SELECT created_at, id FROM circuits WHERE id = $1)) ORDER BY created_at, id LIMIT $2`, [after, q.limit + 1]));
    const items = r.rows.slice(0, q.limit).map(rowCircuit);
    return { items, nextCursor: r.rows.length > q.limit ? Buffer.from(items.at(-1)!.id).toString("base64url") : null };
  });

  app.get("/v1/circuits/:id", { schema: { tags: ["circuits"], security: sec, params: idParam, response: { 200: CircuitRecord, 400: Err, 401: Err, 404: Err } } }, async (req) => rowCircuit(await getCircuit(need(req).org, (req.params as { id: string }).id)));

  app.put("/v1/circuits/:id", { schema: { tags: ["circuits"], security: sec, headers: idem, params: idParam, body: { type: "object", required: ["circuit"], properties: { name: { type: "string", maxLength: 120 }, circuit: CircuitS } }, response: { 200: CircuitRecord, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const id = (req.params as { id: string }).id, b = req.body as { name?: string; circuit: unknown };
      const c = checkCircuit(b.circuit);
      const cur = await getCircuit(a.org, id);
      const row = await withTenant(a.org, async (db) => {
        const r = await db.query("UPDATE circuits SET version = version + 1, circuit_json = $2, qubit_count = $3, name = COALESCE($4, name), updated_at = now() WHERE id = $1 RETURNING *", [id, c, c.qubits, b.name ?? null]);
        await db.query("INSERT INTO circuit_versions (circuit_id, tenant_id, version, circuit_json) VALUES ($1,$2,$3,$4)", [id, a.org, r.rows[0].version, c]);
        await audit(db, a.org, a.label, "circuit.update", id, { from: cur.version, to: r.rows[0].version }, req.traceId);
        return r.rows[0];
      });
      return { status: 200, body: rowCircuit(row) };
    }));

  // ---- simulation ----
  app.post("/v1/circuits/:id/simulate", { schema: { tags: ["runs"], security: sec, headers: idem, params: idParam, body: { type: "object", properties: { shots: { type: "integer", minimum: 1, maximum: 100000, default: 1000 }, seed: { type: "integer" }, noise: NoiseS } }, response: { 201: RunS, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const cur = await getCircuit(a.org, (req.params as { id: string }).id);
      const b = req.body as { shots: number; seed?: number; noise?: Noise };
      const c = cur.circuit_json as Circuit, n = c.qubits, r = rng(b.seed ?? 1);
      if (b.noise) { const e = validateNoise(b.noise); if (e.length) throw new ApiError(400, "invalid_noise", e.join("; ")); if (n > MAX_DM_QUBITS) throw new ApiError(400, "too_many_qubits", `noise is simulated exactly up to ${MAX_DM_QUBITS} qubits`); }
      if (!b.noise && n > 20 && !isClifford(c)) throw new ApiError(400, "too_many_qubits", "state-vector runs on the server are limited to 20 qubits; Clifford circuits use the stabilizer simulator at any size");
      const t0 = performance.now();
      let type: string, result: Record<string, unknown>;
      if (!b.noise && n > 12 && isClifford(c)) { type = "stabilizer"; result = { counts: stabilizerSample(c, Math.min(b.shots, 2000), r).counts }; }
      else {
        const p = probabilities(run(c, kernel).at(-1)!);
        result = { ideal: distribution(p, n), counts: sample(p, n, b.shots, r) };
        type = "statevector";
        if (b.noise) { const { noisy } = noisyProbabilities(c, b.noise, kernel); result = { ...result, noisy: distribution(noisy, n), noisyCounts: sample(noisy, n, b.shots, rng((b.seed ?? 1) + 1)) }; type = "density-matrix"; }
      }
      result.ms = +(performance.now() - t0).toFixed(2);
      const row = await withTenant(a.org, async (db) => (await db.query(`INSERT INTO simulation_runs (id, tenant_id, circuit_id, circuit_version, shots, backend_type, backend_name, status, result_json, created_by, started_at, completed_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'completed',$8,$9,now(),now()) RETURNING *`, [randomUUID(), a.org, cur.id, cur.version, b.shots, type, kernel ? "rust-wasm" : "typescript", result, a.label])).rows[0]);
      return { status: 201, body: rowRun(row) };
    }));

  const runOut = async (org: string, x: Record<string, unknown>) => {
    if (x.status !== "queued" && x.status !== "running") return rowRun(x);
    // the backend is shared: position counts every tenant's queued jobs ahead (read through the owner pool, counts only)
    const ahead = (await owner.query("SELECT count(*)::int n FROM simulation_runs WHERE status = 'queued' AND queued_at < $1", [x.queued_at])).rows[0].n;
    const per = qpu.describe().queueSecondsPerJob;
    void org;
    return rowRun(x, { queuePosition: x.status === "running" ? 0 : ahead, etaS: x.status === "running" ? per : (ahead + 1) * per + per });
  };
  app.get("/v1/runs/:id", { schema: { tags: ["runs"], security: sec, params: idParam, response: { 200: RunS, 400: Err, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req), id = (req.params as { id: string }).id;
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ApiError(400, "invalid_request", "bad id");
    const r = await withTenant(a.org, (c) => c.query("SELECT * FROM simulation_runs WHERE id = $1", [id]));
    if (!r.rows[0]) throw new ApiError(404, "not_found", `no run ${id}`);
    return runOut(a.org, r.rows[0]);
  });

  // ---- hardware ----
  app.post("/v1/circuits/:id/hardware", { schema: { tags: ["hardware"], security: sec, headers: idem, params: idParam, body: { type: "object", properties: { shots: { type: "integer", minimum: 1, maximum: 20000, default: 1000 }, backend: { type: "string", enum: ["linden-5"], default: "linden-5" } } }, response: { 202: RunS, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err, 429: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const cur = await getCircuit(a.org, (req.params as { id: string }).id);
      const b = req.body as { shots: number };
      try { qpu.transpile(cur.circuit_json as Circuit); } catch (e) { throw new ApiError(400, "not_executable", (e as Error).message); }
      const row = await withTenant(a.org, async (db) => {
        const used = (await db.query("SELECT count(*)::int n FROM simulation_runs WHERE backend_type = 'hardware' AND queued_at > now() - interval '1 hour'")).rows[0].n;
        if (used >= HARDWARE_QUOTA_PER_HOUR) throw new ApiError(429, "quota_exceeded", `hardware quota: ${HARDWARE_QUOTA_PER_HOUR} jobs per hour per organization`);
        const r = await db.query(`INSERT INTO simulation_runs (id, tenant_id, circuit_id, circuit_version, shots, backend_type, backend_name, status, created_by) VALUES ($1,$2,$3,$4,$5,'hardware','linden-5','queued',$6) RETURNING *`, [randomUUID(), a.org, cur.id, cur.version, b.shots, a.label]);
        await audit(db, a.org, a.label, "hardware.submit", r.rows[0].id, { circuit: cur.id, version: cur.version, shots: b.shots }, req.traceId);
        return r.rows[0];
      });
      return { status: 202, body: await runOut(a.org, row) };
    }));

  app.get("/v1/backends", { schema: { tags: ["hardware"], response: { 200: { type: "object", properties: { items: { type: "array", items: Any } } } } } }, async () => {
    const r = await owner.query("SELECT b.id, b.name, b.online, b.info, (SELECT count(*)::int FROM simulation_runs WHERE status = 'queued' AND backend_name = b.id) queued FROM backends b");
    return { items: r.rows.map((x) => ({ id: x.id, name: x.name, online: x.online, queued: x.queued, ...x.info })) };
  });
  app.post("/v1/admin/backends/:id", { schema: { tags: ["hardware"], security: sec, summary: "Take a backend offline or online (the failure lab)", params: idParam, body: { type: "object", required: ["online"], properties: { online: { type: "boolean" } } }, response: { 200: Any, 401: Err, 403: Err, 404: Err } } }, async (req) => {
    const a = need(req, "operator");
    const id = (req.params as { id: string }).id, online = (req.body as { online: boolean }).online;
    const r = await owner.query("UPDATE backends SET online = $2, updated_at = now() WHERE id = $1 RETURNING id, online", [id, online]);
    if (!r.rows[0]) throw new ApiError(404, "not_found", `no backend ${id}`);
    await withTenant(a.org, (db) => audit(db, a.org, a.label, online ? "backend.online" : "backend.offline", id, {}, req.traceId));
    return r.rows[0];
  });

  // ---- library and sharing ----
  app.get("/v1/algorithms", { schema: { tags: ["library"], response: { 200: { type: "object", properties: { items: { type: "array", items: Any } } } } } }, async () => ({
    items: TEMPLATES.map((t) => ({ id: t.id, name: t.name, summary: t.summary, qubits: t.circuit.qubits, steps: t.circuit.steps.length, circuit: t.circuit, expected: t.expected })),
  }));
  app.post("/v1/circuits/:id/share", { schema: { tags: ["circuits"], security: sec, headers: idem, params: idParam, response: { 201: { type: "object", properties: { token: { type: "string" }, url: { type: "string" } } }, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const cur = await getCircuit(a.org, (req.params as { id: string }).id);
      const token = randomBytes(18).toString("base64url");
      await withTenant(a.org, async (db) => {
        await db.query("INSERT INTO shares (token, tenant_id, circuit_id, version, created_by) VALUES ($1,$2,$3,$4,$5)", [token, a.org, cur.id, cur.version, a.label]);
        await audit(db, a.org, a.label, "circuit.share", cur.id, { version: cur.version }, req.traceId);
      });
      return { status: 201, body: { token, url: `/v1/shared/${token}` } };
    }));
  app.get("/v1/shared/:token", { schema: { tags: ["circuits"], summary: "A shared circuit, read-only, no token needed", params: { type: "object", properties: { token: { type: "string" } } }, response: { 200: { type: "object", properties: { version: { type: "integer" }, circuit: CircuitS, name: { type: ["string", "null"] } } }, 404: Err } } }, async (req) => {
    const t = (req.params as { token: string }).token;
    if (!/^[A-Za-z0-9_-]{20,40}$/.test(t)) throw new ApiError(404, "not_found", "no such share");
    const r = await owner.query("SELECT s.version, v.circuit_json, c.name FROM shares s JOIN circuit_versions v ON v.circuit_id = s.circuit_id AND v.version = s.version JOIN circuits c ON c.id = s.circuit_id WHERE s.token = $1", [t]);
    if (!r.rows[0]) throw new ApiError(404, "not_found", "no such share");
    return { version: r.rows[0].version, circuit: r.rows[0].circuit_json, name: r.rows[0].name };
  });

  app.get("/v1/audit", { schema: { tags: ["admin"], security: sec, response: { 200: { type: "object", properties: { items: { type: "array", items: Any }, chainValid: { type: "boolean" } } }, 401: Err } } }, async (req) => {
    const a = need(req);
    const { canonical } = await import("./db.ts");
    const r = await withTenant(a.org, (c) => c.query("SELECT tenant_id, actor, action, target, detail, prev_hash, hash, at FROM audit_log ORDER BY id"));
    let prev = "genesis", ok = true;
    for (const x of r.rows) { if (x.prev_hash !== prev || sha256(prev + canonical({ tenant: x.tenant_id, actor: x.actor, action: x.action, target: x.target, detail: x.detail })) !== x.hash) ok = false; prev = x.hash; }
    return { items: r.rows.map((x) => ({ actor: x.actor, action: x.action, target: x.target, at: x.at })), chainValid: ok };
  });

  // ---- the hardware queue: one job at a time, FIFO across tenants, held while the backend is offline ----
  async function drain() {
    const c = await owner.connect();
    try {
      const be = (await c.query("SELECT online FROM backends WHERE id = 'linden-5'")).rows[0];
      if (!be) return;
      if (!be.online) {
        await c.query("UPDATE simulation_runs SET attempts = attempts + 1, message = 'backend offline, job kept in the queue' WHERE status = 'queued' AND backend_type = 'hardware'");
        return;
      }
      const per = qpu.describe().queueSecondsPerJob;
      const running = (await c.query("SELECT r.*, v.circuit_json FROM simulation_runs r JOIN circuit_versions v ON v.circuit_id = r.circuit_id AND v.version = r.circuit_version WHERE r.status = 'running' AND r.backend_type = 'hardware' ORDER BY started_at LIMIT 1")).rows[0];
      if (running) {
        if (Date.now() - new Date(running.started_at).getTime() < per * 1000) return;
        try {
          const tr = qpu.transpile(running.circuit_json as Circuit);
          const ex = qpu.execute(tr, running.shots, rng(Number.parseInt(running.id.slice(0, 8), 16)));
          const result = { ...ex, swaps: tr.swaps, twoQubitGates: tr.twoQubitGates, depth: tr.depth, finalLayout: tr.finalLayout };
          await c.query("UPDATE simulation_runs SET status = 'completed', result_json = $2, message = NULL, completed_at = now() WHERE id = $1", [running.id, result]);
          const org = (await c.query("SELECT slug FROM organizations WHERE id = $1", [running.tenant_id])).rows[0];
          if (mailer) await mailer.sendMail({ from: "jobs@quantum.local", to: `notify@${org.slug}.example`, subject: `Linden-5 job ${running.id.slice(0, 8)} completed`, text: `[QUANTUM demo, mock hardware] ${running.shots} shots, ${tr.swaps} SWAPs inserted, ${tr.twoQubitGates} two-qubit gates, depth ${tr.depth}.` }).catch(() => {});
        } catch (e) {
          await c.query("UPDATE simulation_runs SET status = 'failed', message = $2, completed_at = now() WHERE id = $1", [running.id, (e as Error).message]);
        }
        return;
      }
      await c.query("UPDATE simulation_runs SET status = 'running', started_at = now(), message = NULL WHERE id = (SELECT id FROM simulation_runs WHERE status = 'queued' AND backend_type = 'hardware' ORDER BY queued_at LIMIT 1 FOR UPDATE SKIP LOCKED)");
    } finally { c.release(); }
  }
  let timer: ReturnType<typeof setInterval> | null = null;
  if (opts.queue !== false) timer = setInterval(() => { drain().catch((e) => app.log.error({ err: e }, "queue")); }, 500);
  app.decorate("drain", drain);
  app.addHook("onClose", async () => { if (timer) clearInterval(timer); await owner.end(); });
  return app;
}
