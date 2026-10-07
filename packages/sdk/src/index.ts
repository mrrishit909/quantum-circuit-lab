// Typed client for the QUANTUM API (shapes match docs/openapi.json). Adds the bearer token, a W3C traceparent per call, an
// Idempotency-Key on every mutation, and turns error bodies into ApiError.
import type { Circuit, Noise } from "@quantum/domain";

export class ApiError extends Error {
  status: number; code: string; traceId?: string;
  constructor(status: number, code: string, message: string, traceId?: string) { super(message); this.status = status; this.code = code; this.traceId = traceId; }
}
export interface CircuitRecord { id: string; projectId: string; name: string; version: number; qubits: number; circuit: Circuit; createdAt: string }
export interface RunRecord {
  id: string; circuitId: string; status: "queued" | "running" | "completed" | "failed"; backendType: "statevector" | "density-matrix" | "stabilizer" | "hardware";
  backendName: string; shots: number; queuePosition?: number; etaS?: number; message?: string | null;
  result?: { counts: Record<string, number>; expected: Record<string, number>; swaps: number; twoQubitGates: number; depth: number } | null;
}

const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

export class QuantumClient {
  private base: string; private token?: string;
  constructor(base: string, token?: string) { this.base = base.replace(/\/$/, ""); this.token = token; }
  private async req<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { traceparent: `00-${hex(16)}-${hex(8)}-01` };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? crypto.randomUUID();
    const r = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = r.status === 204 ? null : await r.json().catch(() => null);
    if (!r.ok) throw new ApiError(r.status, j?.error?.code ?? "http_error", j?.error?.message ?? r.statusText, j?.error?.traceId);
    return j as T;
  }
  createCircuit(b: { name: string; circuit: Circuit; projectId?: string }, key?: string) { return this.req<CircuitRecord>("POST", "/v1/circuits", b, key); }
  updateCircuit(id: string, b: { name?: string; circuit: Circuit }, key?: string) { return this.req<CircuitRecord>("PUT", `/v1/circuits/${id}`, b, key); }
  simulate(id: string, b: { shots: number; noise?: Noise; seed?: number }, key?: string) { return this.req<RunRecord>("POST", `/v1/circuits/${id}/simulate`, b, key); }
  run(id: string) { return this.req<RunRecord>("GET", `/v1/runs/${id}`); }
  submitHardware(id: string, b: { shots: number; backend?: string }, key?: string) { return this.req<RunRecord>("POST", `/v1/circuits/${id}/hardware`, b, key); }
  algorithms() { return this.req<{ items: { id: string; name: string; summary: string; qubits: number }[] }>("GET", "/v1/algorithms"); }
  share(id: string, key?: string) { return this.req<{ token: string; url: string }>("POST", `/v1/circuits/${id}/share`, {}, key); }
}
