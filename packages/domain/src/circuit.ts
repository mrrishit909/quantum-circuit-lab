// Circuit model: qubits and a list of steps (columns); the ops in a step act on disjoint qubits. Qubit 0 is the least significant
// bit of a basis-state index, and bitstrings are printed q(n-1)...q0, the convention most toolkits use.

export const GATES_1Q = ["H", "X", "Y", "Z", "S", "Sdg", "T", "Tdg", "RX", "RY", "RZ"] as const;
export const GATES_2Q = ["CNOT", "CZ", "SWAP"] as const;
export type Gate = (typeof GATES_1Q)[number] | (typeof GATES_2Q)[number] | "CCX";
export const ROTATIONS: Gate[] = ["RX", "RY", "RZ"];

export interface Op {
  gate: Gate;
  /** target qubits: 1 for single-qubit gates, CNOT/CZ/CCX use the last of `qubits` as target and the rest as controls, SWAP both */
  qubits: number[];
  theta?: number;
}
export interface Circuit { qubits: number; steps: Op[][] }

export const MAX_QUBITS = 24; // state vector: 2^24 amplitudes x 16 bytes = 256 MiB, the ceiling for a browser tab
export const arity = (g: Gate) => (g === "CCX" ? 3 : (GATES_2Q as readonly string[]).includes(g) ? 2 : 1);

export function validate(c: unknown): string[] {
  const e: string[] = [];
  const x = c as Partial<Circuit>;
  if (!x || typeof x !== "object") return ["circuit must be an object"];
  if (!Number.isInteger(x.qubits) || x.qubits! < 1 || x.qubits! > MAX_QUBITS) e.push(`qubits: integer 1-${MAX_QUBITS}`);
  if (!Array.isArray(x.steps) || x.steps.length > 500) { e.push("steps: array of at most 500 steps"); return e; }
  x.steps.forEach((step, s) => {
    if (!Array.isArray(step)) { e.push(`step ${s}: must be an array`); return; }
    const used = new Set<number>();
    for (const op of step) {
      if (!op || ![...GATES_1Q, ...GATES_2Q, "CCX"].includes(op.gate)) { e.push(`step ${s}: unknown gate ${op?.gate}`); continue; }
      if (!Array.isArray(op.qubits) || op.qubits.length !== arity(op.gate)) { e.push(`step ${s}: ${op.gate} needs ${arity(op.gate)} qubit(s)`); continue; }
      for (const q of op.qubits) {
        if (!Number.isInteger(q) || q < 0 || q >= (x.qubits ?? 0)) e.push(`step ${s}: qubit ${q} out of range`);
        else if (used.has(q)) e.push(`step ${s}: qubit ${q} used twice in one step`);
        used.add(q);
      }
      if (ROTATIONS.includes(op.gate) && !(typeof op.theta === "number" && Number.isFinite(op.theta))) e.push(`step ${s}: ${op.gate} needs an angle`);
    }
  });
  return e;
}

/** Compact text form for URLs: "2_h0_cx0.1" = 2 qubits, step 1 H on q0, step 2 CNOT q0 -> q1; ops in a step joined by "~". */
const CODE: Record<Gate, string> = { H: "h", X: "x", Y: "y", Z: "z", S: "s", Sdg: "sd", T: "t", Tdg: "td", RX: "rx", RY: "ry", RZ: "rz", CNOT: "cx", CZ: "cz", SWAP: "sw", CCX: "ccx" };
const DECODE = Object.fromEntries(Object.entries(CODE).map(([k, v]) => [v, k])) as Record<string, Gate>;

export function encode(c: Circuit): string {
  return [String(c.qubits), ...c.steps.map((st) => st.map((o) => `${CODE[o.gate]}${o.qubits.join(".")}${o.theta !== undefined ? `r${+o.theta.toFixed(4)}` : ""}`).join("~") || "-")].join("_");
}
export function decode(s: string): Circuit {
  const [n, ...steps] = s.split("_");
  const c: Circuit = { qubits: Number(n), steps: steps.map((st) => (st === "-" ? [] : st.split("~").map((tok) => {
    const m = /^([a-z]+?)(\d+(?:\.\d+)*)(?:r(-?[\d.]+))?$/.exec(tok);
    if (!m || !DECODE[m[1]]) throw new Error(`bad op "${tok}"`);
    return { gate: DECODE[m[1]], qubits: m[2].split(".").map(Number), ...(m[3] !== undefined ? { theta: Number(m[3]) } : {}) };
  }))) };
  const errors = validate(c);
  if (errors.length) throw new Error(errors.join("; "));
  return c;
}

/** OpenQASM 2 export (for interoperability; there is no QASM import). */
export function toQasm(c: Circuit): string {
  const name: Record<Gate, string> = { H: "h", X: "x", Y: "y", Z: "z", S: "s", Sdg: "sdg", T: "t", Tdg: "tdg", RX: "rx", RY: "ry", RZ: "rz", CNOT: "cx", CZ: "cz", SWAP: "swap", CCX: "ccx" };
  const lines = ['OPENQASM 2.0;', 'include "qelib1.inc";', `qreg q[${c.qubits}];`, `creg c[${c.qubits}];`];
  for (const st of c.steps) for (const o of st) lines.push(`${name[o.gate]}${o.theta !== undefined ? `(${o.theta})` : ""} ${o.qubits.map((q) => `q[${q}]`).join(",")};`);
  lines.push("measure q -> c;");
  return lines.join("\n");
}

const op = (gate: Gate, ...qubits: number[]): Op => ({ gate, qubits });

/** Grover search for one marked bitstring (n = 2 or 3), with the optimal number of iterations. */
export function grover(n: 2 | 3, marked: number): Circuit {
  const all = Array.from({ length: n }, (_, i) => i);
  const steps: Op[][] = [all.map((q) => op("H", q))];
  const flipUnmarked = () => all.filter((q) => !((marked >> q) & 1)).map((q) => op("X", q));
  const cz = (): Op[][] => (n === 2 ? [[op("CZ", 0, 1)]] : [[op("H", 2)], [op("CCX", 0, 1, 2)], [op("H", 2)]]);
  const iterations = n === 2 ? 1 : 2;
  for (let k = 0; k < iterations; k++) {
    // oracle: phase-flip |marked>
    const xs = flipUnmarked();
    if (xs.length) steps.push(xs);
    steps.push(...cz());
    if (xs.length) steps.push(flipUnmarked());
    // diffusion: reflect about the uniform superposition
    steps.push(all.map((q) => op("H", q)), all.map((q) => op("X", q)), ...cz(), all.map((q) => op("X", q)), all.map((q) => op("H", q)));
  }
  return { qubits: n, steps };
}

export interface Template { id: string; name: string; summary: string; circuit: Circuit; expected: Record<string, number> }

const qft3: Circuit = {
  qubits: 3,
  steps: [
    [op("X", 0)], // input |001>
    [op("H", 2)],
    // controlled phases expressed with CNOT + RZ (no CP gate in the palette)
    [{ gate: "RZ", qubits: [2], theta: Math.PI / 4 }], [op("CNOT", 1, 2)], [{ gate: "RZ", qubits: [2], theta: -Math.PI / 4 }], [op("CNOT", 1, 2)], [{ gate: "RZ", qubits: [1], theta: Math.PI / 4 }],
    [{ gate: "RZ", qubits: [2], theta: Math.PI / 8 }], [op("CNOT", 0, 2)], [{ gate: "RZ", qubits: [2], theta: -Math.PI / 8 }], [op("CNOT", 0, 2)], [{ gate: "RZ", qubits: [0], theta: Math.PI / 8 }],
    [op("H", 1)],
    [{ gate: "RZ", qubits: [1], theta: Math.PI / 4 }], [op("CNOT", 0, 1)], [{ gate: "RZ", qubits: [1], theta: -Math.PI / 4 }], [op("CNOT", 0, 1)], [{ gate: "RZ", qubits: [0], theta: Math.PI / 4 }],
    [op("H", 0)], [op("SWAP", 0, 2)],
  ],
};

export const TEMPLATES: Template[] = [
  { id: "bell", name: "Bell state", summary: "H then CNOT: two qubits that always agree", circuit: { qubits: 2, steps: [[op("H", 0)], [op("CNOT", 0, 1)]] }, expected: { "00": 0.5, "11": 0.5 } },
  { id: "ghz", name: "GHZ (3 qubits)", summary: "all three agree; no pair is entangled on its own", circuit: { qubits: 3, steps: [[op("H", 0)], [op("CNOT", 0, 1)], [op("CNOT", 1, 2)]] }, expected: { "000": 0.5, "111": 0.5 } },
  {
    id: "teleport", name: "Teleportation", summary: "moves q0's state RY(1.2)|0> to q2 (deferred measurement: corrections are controlled gates)",
    circuit: { qubits: 3, steps: [[{ gate: "RY", qubits: [0], theta: 1.2 }, op("H", 1)], [op("CNOT", 1, 2)], [op("CNOT", 0, 1)], [op("H", 0)], [op("CNOT", 1, 2)], [op("CZ", 0, 2)]] },
    // q2 ends in cos(0.6)|0> + sin(0.6)|1>, q0 and q1 uniform
    expected: Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i.toString(2).padStart(3, "0"), ((i >> 2) & 1 ? Math.sin(0.6) ** 2 : Math.cos(0.6) ** 2) / 4])),
  },
  {
    id: "deutsch-jozsa", name: "Deutsch–Jozsa (balanced)", summary: "one query decides constant vs balanced: q0 q1 never read 00",
    circuit: { qubits: 3, steps: [[op("X", 2)], [op("H", 0), op("H", 1), op("H", 2)], [op("CNOT", 0, 2)], [op("CNOT", 1, 2)], [op("H", 0), op("H", 1)]] },
    expected: { "011": 0.5, "111": 0.5 },
  },
  { id: "grover2", name: "Grover (2 qubits, find 11)", summary: "one iteration finds the marked item with certainty", circuit: grover(2, 3), expected: { "11": 1 } },
  { id: "grover3", name: "Grover (3 qubits, find 101)", summary: "two iterations: 94.5% on the marked item", circuit: grover(3, 5), expected: Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i.toString(2).padStart(3, "0"), i === 5 ? 0.9453125 : 0.0078125])) },
  { id: "qft3", name: "QFT (3 qubits, input 001)", summary: "a basis state becomes a uniform superposition with linearly rising phases", circuit: qft3, expected: Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i.toString(2).padStart(3, "0"), 0.125])) },
];

export const bitstring = (i: number, n: number) => i.toString(2).padStart(n, "0");
