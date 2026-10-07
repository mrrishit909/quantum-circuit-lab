// Data providers. The public sandbox (StaticProvider) keeps circuits in the browser and runs the mock hardware queue itself; the
// Docker stack builds with NEXT_PUBLIC_API_URL and uses ApiProvider (circuits, runs and hardware jobs in Postgres). Both can be told
// that the mock backend is offline, the failure scenario of this blueprint.
import { traceparent } from "@quantum/telemetry";
import { encode, type Circuit } from "@quantum/domain";
import { QuantumClient } from "@quantum/sdk";

export interface Job { id: string; status: "queued" | "running" | "completed" | "failed"; position: number; etaS: number; message?: string; result?: { counts: Record<string, number>; expected: Record<string, number>; swaps: number; twoQubitGates: number; depth: number } }
export interface SavedCircuit { id: string; version: number; name: string }

export interface DataProvider {
  readonly kind: "static" | "api";
  backendOnline: boolean;
  saveCircuit(name: string, c: Circuit, existing?: SavedCircuit): Promise<SavedCircuit>;
  share(c: Circuit, saved?: SavedCircuit): Promise<string>;
  /** submit to the mock hardware backend; `execute` runs the transpile + noisy execution (the worker in static mode) */
  submitJob(c: Circuit, shots: number, execute: () => Promise<Job["result"]>): Promise<string>;
  job(id: string): Promise<Job>;
  /** server-side simulation (API mode only; the static sandbox simulates in the worker) */
  simulate?(c: Circuit, shots: number, noise: import("@quantum/domain").Noise | null): Promise<{ backendType: string; result: Record<string, unknown> }>;
}

const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

/** In-browser stand-in for the provider's queue: two jobs from other users ahead of yours, 2 s each; offline = jobs wait and retry. */
export class StaticProvider implements DataProvider {
  readonly kind = "static" as const;
  backendOnline = true;
  private jobs = new Map<string, Job & { readyAt: number; execute: () => Promise<Job["result"]>; started: boolean; attempts: number }>();
  async saveCircuit(name: string, c: Circuit, existing?: SavedCircuit) {
    const id = existing?.id ?? crypto.randomUUID(), version = (existing?.version ?? 0) + 1;
    try { localStorage.setItem(`quantum:circuit:${id}`, JSON.stringify({ name, version, circuit: c })); } catch { /* private mode: saved in this tab only */ }
    return { id, version, name };
  }
  async share(c: Circuit) { return `${location.origin}${base}/?c=${encode(c)}&enter=1`; }
  async submitJob(_c: Circuit, _shots: number, execute: () => Promise<Job["result"]>) {
    const id = crypto.randomUUID();
    this.jobs.set(id, { id, status: "queued", position: 2, etaS: 6, readyAt: Date.now() + 4000, execute, started: false, attempts: 0 });
    return id;
  }
  async job(id: string): Promise<Job> {
    const j = this.jobs.get(id);
    if (!j) throw new Error("no such job");
    const now = Date.now();
    if (j.status === "queued") {
      if (!this.backendOnline) {
        j.attempts++;
        j.message = `backend offline, job kept in the queue (check ${j.attempts})`;
        j.readyAt = Math.max(j.readyAt, now + 2000);
      } else {
        j.message = undefined;
        j.position = Math.max(0, Math.ceil((j.readyAt - now) / 2000));
        j.etaS = Math.max(0, Math.ceil((j.readyAt - now) / 1000) + 2);
        if (now >= j.readyAt) { j.status = "running"; j.position = 0; j.readyAt = now + 2000; }
      }
    } else if (j.status === "running" && !j.started && now >= j.readyAt) {
      j.started = true;
      try { j.result = await j.execute(); j.status = "completed"; } catch (e) { j.status = "failed"; j.message = (e as Error).message; }
    }
    const { readyAt, execute, started, attempts, ...pub } = j; void readyAt; void execute; void started; void attempts;
    return { ...pub, etaS: j.status === "running" ? Math.max(0, Math.ceil((j.readyAt - now) / 1000)) : pub.etaS };
  }
}

export class ApiProvider implements DataProvider {
  readonly kind = "api" as const;
  backendOnline = true;
  private client: QuantumClient;
  private url: string;
  constructor(url: string, token: string) { this.url = url; this.client = new QuantumClient(url, token); }
  async saveCircuit(name: string, c: Circuit, existing?: SavedCircuit) {
    const r = existing ? await this.client.updateCircuit(existing.id, { name, circuit: c }) : await this.client.createCircuit({ name, circuit: c });
    return { id: r.id, version: r.version, name: r.name };
  }
  async share(c: Circuit, saved?: SavedCircuit) {
    const s = saved ?? (await this.saveCircuit("shared circuit", c));
    const r = await this.client.share(s.id);
    return `${location.origin}${base}/?c=${encode(c)}&enter=1&share=${r.token}`;
  }
  async submitJob(c: Circuit, shots: number) {
    const s = await this.saveCircuit("hardware submission", c);
    return (await this.client.submitHardware(s.id, { shots })).id;
  }
  async simulate(c: Circuit, shots: number, noise: import("@quantum/domain").Noise | null) {
    const s = await this.saveCircuit("simulation", c);
    const r = await this.client.simulate(s.id, { shots, seed: Date.now() % 1e9, ...(noise ? { noise } : {}) });
    return { backendType: r.backendType, result: r.result as Record<string, unknown> };
  }
  async job(id: string): Promise<Job> {
    const r = await this.client.run(id);
    return { id: r.id, status: r.status, position: r.queuePosition ?? 0, etaS: r.etaS ?? 0, message: r.message ?? undefined, result: r.result ?? undefined };
  }
  async setBackend(online: boolean) {
    this.backendOnline = online;
    await fetch(`${this.url}/v1/admin/backends/linden-5`, { method: "POST", headers: { authorization: "Bearer usf-author-demo", "content-type": "application/json", traceparent: traceparent() }, body: JSON.stringify({ online }) });
  }
}

export function makeProvider(): DataProvider {
  const api = process.env.NEXT_PUBLIC_API_URL;
  return api ? new ApiProvider(api, process.env.NEXT_PUBLIC_DEMO_TOKEN ?? "usf-author-demo") : new StaticProvider();
}
