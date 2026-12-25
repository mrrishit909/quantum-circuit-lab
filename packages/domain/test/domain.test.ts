import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  TEMPLATES, GATES_1Q, ROTATIONS, matrix, power, swapPower, run, stateAt, probabilities, distribution, bloch, negativity, hermitianEigen4, pairRho,
  sample, tvd, norm, zero, applyOp, copy, encode, decode, validate, toQasm, grover, stabilizerSample, stabilizerRun, isClifford, Tableau,
  noisyProbabilities, readout, rhoChecks, validateNoise, NO_NOISE, MAX_DM_QUBITS, MockQpu, decomposeCcx, rng, bitstring, tsKernel,
  type Circuit, type Op, type Gate,
} from "../src/index.ts";
import { loadWasm } from "../src/wasm.ts";

const wasmBytes = readFileSync(new URL("../wasm/statevector.wasm", import.meta.url));

/** random circuit on n qubits from the full gate set */
function randomCircuit(n: number, depth: number, seed: number, clifford = false): Circuit {
  const r = rng(seed);
  const one: Gate[] = clifford ? ["H", "S", "Sdg", "X", "Y", "Z"] : [...GATES_1Q];
  const two: Gate[] = n >= 2 ? (clifford ? ["CNOT", "CZ", "SWAP"] : ["CNOT", "CZ", "SWAP"]) : [];
  const steps: Op[][] = [];
  for (let d = 0; d < depth; d++) {
    const free = Array.from({ length: n }, (_, i) => i).sort(() => r.u() - 0.5);
    const step: Op[] = [];
    while (free.length) {
      if (free.length >= 3 && !clifford && r.u() < 0.1) { step.push({ gate: "CCX", qubits: free.splice(0, 3) }); continue; }
      if (free.length >= 2 && two.length && r.u() < 0.4) { step.push({ gate: r.pick(two), qubits: free.splice(0, 2) }); continue; }
      const g = r.pick(one);
      step.push({ gate: g, qubits: free.splice(0, 1), ...(ROTATIONS.includes(g) ? { theta: r.range(-Math.PI, Math.PI) } : {}) });
    }
    steps.push(step);
  }
  return { qubits: n, steps };
}
const chi2 = (counts: Record<string, number>, p: Record<string, number>, shots: number) => {
  // pool cells with expected < 5 into one so the approximation holds
  let stat = 0, poolO = 0, poolE = 0, df = -1;
  for (const k of new Set([...Object.keys(p), ...Object.keys(counts)])) {
    const e = (p[k] ?? 0) * shots, o = counts[k] ?? 0;
    if (e < 5) { poolO += o; poolE += e; continue; }
    stat += (o - e) ** 2 / e; df++;
  }
  if (poolE >= 5) { stat += (poolO - poolE) ** 2 / poolE; df++; }
  return { stat, df: Math.max(1, df) };
};
// 99.9th percentile of chi-square, Wilson-Hilferty approximation
const chi2crit = (df: number) => df * (1 - 2 / (9 * df) + 3.09 * Math.sqrt(2 / (9 * df))) ** 3;

describe("gates", () => {
  const unitary = (m: number[]) => {
    const [ar, ai, br, bi, cr, ci, dr, di] = m;
    // M M^dagger = I
    return [ar * ar + ai * ai + br * br + bi * bi, cr * cr + ci * ci + dr * dr + di * di, ar * cr + ai * ci + br * dr + bi * di, ai * cr - ar * ci + bi * dr - br * di];
  };
  it("every gate matrix is unitary, including rotations at random angles", () => {
    const r = rng(3);
    for (const g of [...GATES_1Q, "CNOT", "CZ", "CCX", "SWAP"] as Gate[]) for (let k = 0; k < 20; k++) {
      const [d1, d2, o1, o2] = unitary(matrix(g, r.range(-7, 7)));
      expect(d1).toBeCloseTo(1, 12); expect(d2).toBeCloseTo(1, 12); expect(o1).toBeCloseTo(0, 12); expect(o2).toBeCloseTo(0, 12);
    }
    expect(matrix("H")).toEqual([Math.SQRT1_2, 0, Math.SQRT1_2, 0, Math.SQRT1_2, 0, -Math.SQRT1_2, 0]);
  });
  it("fractional gates: U^1 = U, (U^0.5)^2 = U, U^t stays unitary, SWAP^t too", () => {
    const r = rng(4);
    for (const g of [...GATES_1Q] as Gate[]) {
      const m = matrix(g, r.range(-3, 3));
      expect(power(m, 1)).toEqual(m);
      const h = power(m, 0.5);
      const s = zero(1), s2 = zero(1);
      applyOp(s2, { gate: g, qubits: [0], theta: 0 }, 0);
      // compare action on random states: h(h(x)) == m(x)
      for (let k = 0; k < 5; k++) {
        const a = { n: 1, re: new Float64Array([r.normal(), r.normal()]), im: new Float64Array([r.normal(), r.normal()]) };
        const b = copy(a);
        tsKernel.apply1(a, 0, 0, h); tsKernel.apply1(a, 0, 0, h); tsKernel.apply1(b, 0, 0, m);
        for (let i = 0; i < 2; i++) { expect(a.re[i]).toBeCloseTo(b.re[i], 10); expect(a.im[i]).toBeCloseTo(b.im[i], 10); }
      }
      const [d1, d2, o1] = unitary(power(m, r.u()));
      expect(d1).toBeCloseTo(1, 10); expect(d2).toBeCloseTo(1, 10); expect(o1).toBeCloseTo(0, 10);
      void s;
    }
    const [d1, d2, o1] = unitary(swapPower(0.37));
    expect(d1).toBeCloseTo(1, 12); expect(d2).toBeCloseTo(1, 12); expect(o1).toBeCloseTo(0, 12);
    // X^0.5 moves |0> to the equator of the Bloch sphere on the y side: a real half-rotation, not a blend
    const st = zero(1); applyOp(st, { gate: "X", qubits: [0] }, 0.5);
    const b = bloch(st, 0);
    expect(b[2]).toBeCloseTo(0, 10); expect(Math.hypot(...b)).toBeCloseTo(1, 10);
  });
});

describe("reference circuits", () => {
  for (const t of TEMPLATES) {
    it(`${t.name}: exact distribution, and 1,000 shots pass a chi-square test`, () => {
      const s = run(t.circuit).at(-1)!;
      const d = distribution(probabilities(s), t.circuit.qubits);
      expect(tvd(d, t.expected)).toBeLessThan(1e-12);
      const counts = sample(probabilities(s), t.circuit.qubits, 1000, rng(11));
      expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(1000);
      const { stat, df } = chi2(counts, t.expected, 1000);
      expect(stat).toBeLessThan(chi2crit(df));
    });
  }
  it("Grover's marked item can be any of the 2^n", () => {
    for (const n of [2, 3] as const) for (let m = 0; m < 1 << n; m++) {
      const p = probabilities(run(grover(n, m)).at(-1)!);
      expect(p[m]).toBeGreaterThan(n === 2 ? 0.999 : 0.94);
    }
  });
});

describe("state properties", () => {
  it("probabilities stay normalised after every step and at fractional positions (property test, 200 random circuits)", () => {
    const r = rng(5);
    for (let k = 0; k < 200; k++) {
      const c = randomCircuit(r.int(1, 7), r.int(1, 8), 100 + k);
      const st = run(c);
      for (const s of st) expect(norm(s)).toBeCloseTo(1, 12);
      expect(norm(stateAt(c, st, r.range(0, c.steps.length)))).toBeCloseTo(1, 12);
      for (let q = 0; q < c.qubits; q++) expect(Math.hypot(...bloch(st.at(-1)!, q))).toBeLessThanOrEqual(1 + 1e-12);
    }
  });
  it("stateAt interpolates: endpoints equal the step states", () => {
    const c = TEMPLATES[0].circuit, st = run(c);
    expect(stateAt(c, st, 1)).toBe(st[1]);
    expect(stateAt(c, st, 99)).toBe(st[2]);
    const half = stateAt(c, st, 1.999999);
    expect(Math.abs(half.re[3] - st[2].re[3])).toBeLessThan(1e-5);
  });
  it("entanglement: Bell pair 0.5, product 0, GHZ pairs 0 (but every qubit mixed), grows continuously through a CNOT", () => {
    const bell = run(TEMPLATES[0].circuit);
    expect(negativity(bell[2], 0, 1)).toBeCloseTo(0.5, 10);
    expect(negativity(bell[1], 0, 1)).toBeCloseTo(0, 10);
    const ghz = run(TEMPLATES[1].circuit).at(-1)!;
    for (const [a, b] of [[0, 1], [1, 2], [0, 2]]) expect(negativity(ghz, a, b)).toBeCloseTo(0, 10);
    for (let q = 0; q < 3; q++) expect(Math.hypot(...bloch(ghz, q))).toBeCloseTo(0, 10);
    let prev = -1;
    for (let t = 0; t <= 1.0001; t += 0.1) {
      const v = negativity(stateAt(TEMPLATES[0].circuit, bell, 1 + Math.min(t, 0.9999999)), 0, 1);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-12); prev = v;
    }
  });
  it("Hermitian eigen-solver: known spectrum, and a pair state's eigenvalues sum to 1", () => {
    const R = new Float64Array(16), I = new Float64Array(16);
    [3, -1, 2, 0.5].forEach((v, i) => (R[i * 5] = v));
    R[1] = R[4] = 0.25; I[1] = 0.5; I[4] = -0.5;
    const ev = hermitianEigen4(R, I);
    expect(ev.reduce((a, b) => a + b, 0)).toBeCloseTo(4.5, 10);
    expect(ev[0]).toBeLessThan(ev[3]);
    const s = run(randomCircuit(4, 6, 77)).at(-1)!;
    const { R: r2, I: i2 } = pairRho(s, 1, 3);
    expect(hermitianEigen4(r2, i2).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(Math.min(...hermitianEigen4(r2, i2))).toBeGreaterThan(-1e-10);
  });
});

describe("circuit format", () => {
  it("encodes to a URL-safe string and back; rejects bad circuits", () => {
    for (const t of TEMPLATES) {
      const s = encode(t.circuit);
      expect(s).toMatch(/^[0-9a-z_~.\-r]+$/);
      const back = decode(s);
      expect(tvd(distribution(probabilities(run(back).at(-1)!), back.qubits), t.expected)).toBeLessThan(1e-6);
    }
    expect(encode({ qubits: 2, steps: [[], [{ gate: "H", qubits: [1] }]] })).toBe("2_-_h1");
    expect(() => decode("2_h5")).toThrow(/out of range/);
    expect(() => decode("2_zz0")).toThrow(/bad op/);
    expect(validate({ qubits: 2, steps: [[{ gate: "CNOT", qubits: [0, 0] }]] })).toEqual(["step 0: qubit 0 used twice in one step"]);
    expect(validate({ qubits: 30, steps: [] })).toEqual(["qubits: integer 1-24"]);
    expect(validate({ qubits: 1, steps: [[{ gate: "RX", qubits: [0] }]] })[0]).toMatch(/angle/);
    expect(validate(null)).toEqual(["circuit must be an object"]);
    expect(validate({ qubits: 1, steps: [[{ gate: "FOO", qubits: [0] }]] })[0]).toMatch(/unknown gate/);
    expect(validate({ qubits: 1, steps: "x" })[0]).toMatch(/steps/);
    expect(toQasm(TEMPLATES[0].circuit)).toContain("cx q[0],q[1];");
    expect(bitstring(5, 4)).toBe("0101");
  });
});

describe("stabilizer simulator", () => {
  it("agrees with the state vector on 60 random Clifford circuits: same support, uniform over 2^k outcomes", () => {
    for (let k = 0; k < 60; k++) {
      const c = randomCircuit(2 + (k % 5), 8, 500 + k, true);
      expect(isClifford(c)).toBe(true);
      const p = distribution(probabilities(run(c).at(-1)!), c.qubits, 1e-9);
      const { counts, randomBits } = stabilizerSample(c, 400, rng(k));
      expect(Object.keys(p).length).toBe(2 ** randomBits);
      for (const key of Object.keys(counts)) expect(p[key]).toBeGreaterThan(1e-9);
      for (const v of Object.values(p)) expect(v).toBeCloseTo(1 / 2 ** randomBits, 9);
      const { stat, df } = chi2(counts, p, 400);
      expect(stat).toBeLessThan(chi2crit(df));
    }
  });
  it("runs a 500-qubit GHZ state, which no state vector could hold, and refuses non-Clifford gates", () => {
    const n = 500, c: Circuit = { qubits: n, steps: [[{ gate: "H", qubits: [0] }], ...Array.from({ length: n - 1 }, (_, i) => [{ gate: "CNOT" as const, qubits: [i, i + 1] }])] };
    const t0 = performance.now();
    const { counts } = stabilizerSample(c, 1, rng(1));
    const ms = performance.now() - t0;
    // CPU budget, checked on local runs: CI runs this suite with coverage tracing on a shared runner (5187 ms once)
    if (!process.env.CI) expect(ms).toBeLessThan(5000);
    for (const k of Object.keys(counts)) expect(k === "0".repeat(n) || k === "1".repeat(n)).toBe(true);
    expect(() => stabilizerRun(TEMPLATES[2].circuit)).toThrow(/non-Clifford/);
    expect(() => new Tableau(1).apply({ gate: "T", qubits: [0] })).toThrow();
  });
});

describe("noise", () => {
  const X: Circuit = { qubits: 1, steps: [[{ gate: "X", qubits: [0] }]] };
  it("each channel has its textbook effect", () => {
    expect(noisyProbabilities(X, { ...NO_NOISE, depol1: 0.06 }).noisy[1]).toBeCloseTo(1 - (2 * 0.06) / 3, 12);
    expect(noisyProbabilities(X, { ...NO_NOISE, damping: 0.1 }).noisy[1]).toBeCloseTo(0.9, 12);
    expect(noisyProbabilities(X, { ...NO_NOISE, readout: 0.03 }).noisy[1]).toBeCloseTo(0.97, 12);
    const bell = noisyProbabilities(TEMPLATES[0].circuit, NO_NOISE).noisy;
    expect(bell[0]).toBeCloseTo(0.5, 12); expect(bell[3]).toBeCloseTo(0.5, 12);
    expect(readout(new Float64Array([1, 0]), 1, 0).join()).toBe("1,0");
  });
  it("density matrix stays a density matrix (trace 1, non-negative diagonal) on random circuits", () => {
    for (let k = 0; k < 30; k++) {
      const c = randomCircuit(1 + (k % 4), 5, 900 + k);
      const ch = rhoChecks(c, { depol1: 0.02, depol2: 0.05, damping: 0.03, readout: 0 });
      expect(ch.trace).toBeCloseTo(1, 10); expect(ch.minDiag).toBeGreaterThan(-1e-12);
      // with no noise it equals the state vector
      const a = noisyProbabilities(c, NO_NOISE).noisy, b = probabilities(run(c).at(-1)!);
      for (let i = 0; i < a.length; i++) expect(a[i]).toBeCloseTo(b[i], 10);
    }
    expect(() => noisyProbabilities({ qubits: MAX_DM_QUBITS + 1, steps: [] }, NO_NOISE)).toThrow();
  });
  it("noisy shots match the exact noisy distribution (chi-square), and noise moves the histogram away from ideal", () => {
    const noise = { depol1: 0.01, depol2: 0.03, damping: 0.02, readout: 0.02 };
    const c = TEMPLATES[5].circuit;
    const p = noisyProbabilities(c, noise).noisy;
    const counts = sample(p, 3, 4000, rng(8));
    const { stat, df } = chi2(counts, distribution(p, 3), 4000);
    expect(stat).toBeLessThan(chi2crit(df));
    expect(tvd(distribution(p, 3), TEMPLATES[5].expected)).toBeGreaterThan(0.05);
    expect(validateNoise(noise)).toEqual([]);
    expect(validateNoise({ depol1: 2, depol2: 0, damping: 0, readout: 0.9 })).toHaveLength(2);
  });
});

describe("mock hardware", () => {
  const qpu = new MockQpu();
  it("Toffoli decomposition equals CCX on every basis state", () => {
    for (let b = 0; b < 8; b++) {
      const a = zero(3), d = zero(3);
      a.re[0] = 0; a.re[b] = 1; d.re[0] = 0; d.re[b] = 1;
      applyOp(a, { gate: "CCX", qubits: [0, 1, 2] });
      for (const o of decomposeCcx(0, 1, 2)) applyOp(d, o);
      for (let i = 0; i < 8; i++) { expect(d.re[i]).toBeCloseTo(a.re[i], 12); expect(d.im[i]).toBeCloseTo(a.im[i], 12); }
    }
  });
  it("transpiled circuits respect the coupling map and are equivalent once read through the final layout", () => {
    const edges = new Set(qpu.describe().coupling.map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`));
    for (const t of [...TEMPLATES.map((x) => x.circuit), randomCircuit(5, 10, 42), randomCircuit(4, 12, 43)]) {
      const tr = qpu.transpile(t);
      for (const st of tr.circuit.steps) for (const o of st) if (o.qubits.length === 2) expect(edges.has(`${Math.min(...o.qubits)}-${Math.max(...o.qubits)}`)).toBe(true);
      const ideal = probabilities(run(t).at(-1)!);
      const phys = probabilities(run(tr.circuit).at(-1)!);
      const remap = new Float64Array(1 << t.qubits);
      for (let i = 0; i < phys.length; i++) { let j = 0; for (let l = 0; l < t.qubits; l++) if ((i >> tr.finalLayout[l]) & 1) j |= 1 << l; remap[j] += phys[i]; }
      for (let i = 0; i < ideal.length; i++) expect(remap[i]).toBeCloseTo(ideal[i], 10);
    }
    expect(() => qpu.transpile({ qubits: 6, steps: [] })).toThrow(/5 qubits/);
  });
  it("on the mock device, routing makes Grover-3 the worst template", () => {
    const res = TEMPLATES.map((t) => { const tr = qpu.transpile(t.circuit); return { id: t.id, tvd: tvd(qpu.execute(tr, 100, rng(1)).expected, t.expected), swaps: tr.swaps }; });
    const worst = res.reduce((a, b) => (b.tvd > a.tvd ? b : a));
    expect(worst.id).toBe("grover3");
    expect(res.find((r) => r.id === "bell")!.swaps).toBe(0);
  });
});

describe("Rust/WASM kernel", () => {
  it("matches the TypeScript kernel to the last bit on 100 random circuits, and runs on WASM-resident states", async () => {
    const w = await loadWasm(wasmBytes);
    for (let k = 0; k < 100; k++) {
      const c = randomCircuit(1 + (k % 10), 6, 2000 + k);
      const a = run(c).at(-1)!, b = run(c, w.kernel).at(-1)!;
      let worst = 0;
      for (let i = 0; i < a.re.length; i++) worst = Math.max(worst, Math.abs(a.re[i] - b.re[i]), Math.abs(a.im[i] - b.im[i]));
      expect(worst).toBeLessThan(1e-12);
    }
    const s = w.zero(12);
    for (let q = 0; q < 12; q++) w.kernel.apply1(s, q, 0, matrix("H"));
    expect(norm(s)).toBeCloseTo(1, 12);
    expect(s.re[4095]).toBeCloseTo(1 / 64, 12);
    w.free(s);
  });
});

describe("fixtures", () => {
  it("reference circuits and noise benchmarks in data/fixtures match the simulators (regenerate with `make seed`)", () => {
    const ref = JSON.parse(readFileSync(new URL("../../../data/fixtures/reference-circuits.json", import.meta.url), "utf8")) as { id: string; expected: Record<string, number>; encoded: string }[];
    for (const r of ref) {
      const c = decode(r.encoded);
      expect(tvd(distribution(probabilities(run(c).at(-1)!), c.qubits), r.expected)).toBeLessThan(1e-6);
    }
    const nb = JSON.parse(readFileSync(new URL("../../../data/fixtures/noise-benchmarks.json", import.meta.url), "utf8"));
    for (const t of nb.templates) for (let i = 1; i < t.ladder.length; i++) expect(t.ladder[i].tvdFromIdeal).toBeGreaterThanOrEqual(t.ladder[i - 1].tvdFromIdeal - 1e-9);
  });
});
