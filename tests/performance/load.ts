// Load test: concurrent clients mixing simulations (Bell and Grover-3, 1,000 shots, half with noise) with reads.
// node tests/performance/load.ts [base] [clients] [seconds]   (start the API with RATE_LIMIT=1000000)
const [base = "http://127.0.0.1:8510", clients = "32", secs = "10"] = process.argv.slice(2);
const H = { authorization: "Bearer usf-author-demo", "content-type": "application/json" };
const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))];
const circuits = (await (await fetch(`${base}/v1/circuits?limit=10`, { headers: H })).json()).items as { id: string; name: string }[];
const bell = circuits.find((c) => c.name === "Bell state")!.id, grover = circuits.find((c) => c.name?.startsWith("Grover (3"))!.id;
const noise = { depol1: 0.01, depol2: 0.03, damping: 0.02, readout: 0.02 };
const lat: Record<string, number[]> = { simulate: [], read: [] };
let errors = 0;
const end = Date.now() + +secs * 1000;
await Promise.all(Array.from({ length: +clients }, async (_, c) => {
  for (let i = c; Date.now() < end; i++) {
    const t = performance.now();
    const sim = i % 3 !== 0;
    const r = await fetch(sim ? `${base}/v1/circuits/${i % 2 ? bell : grover}/simulate` : `${base}/v1/algorithms`, sim
      ? { method: "POST", headers: { ...H, "idempotency-key": `load-${c}-${i}-${Date.now()}` }, body: JSON.stringify({ shots: 1000, seed: i, ...(i % 4 === 1 ? { noise } : {}) }) }
      : { headers: H }).catch(() => null);
    (sim ? lat.simulate : lat.read).push(performance.now() - t);
    if (!r || r.status >= 400) errors++;
    await r?.arrayBuffer();
  }
}));
const sum = (a: number[]) => ({ n: a.length, p50: +q(a, 0.5).toFixed(1), p95: +q(a, 0.95).toFixed(1), p99: +q(a, 0.99).toFixed(1) });
console.log(JSON.stringify({ base, clients: +clients, seconds: +secs, rps: Math.round((lat.simulate.length + lat.read.length) / +secs), simulate: sum(lat.simulate), read: sum(lat.read), errors }, null, 1));
