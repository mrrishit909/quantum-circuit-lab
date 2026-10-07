# QUANTUM: a visual quantum circuit lab

A circuit lab where the state is something you can see. Scrolling the public page turns one qubit into an entangled pair, then a
measurement, then four qubits, and hands over to a working lab with the same spheres. In the lab you can:

- drag gates onto a grid, or place them with the keyboard
- step forward and back through the circuit, watching the real intermediate states
- run 1,000 shots, with or without noise
- load Grover, teleportation, Deutsch–Jozsa or a QFT
- submit to a mock 5-qubit hardware backend through a queued job

The state vector runs in **Rust compiled to WebAssembly inside a Web Worker**. It is checked bit for bit against a TypeScript
kernel, and a stabilizer simulator handles large Clifford circuits.

Built from blueprint 09 of the *Motion-First Interactive Product Engineering Build Book (Volume V)* as a **vertical slice**: the
section 17 demo is built end to end, and the parts that are not are listed under [Not built, and why](#not-built-and-why).

**Everything is simulated.** There is no quantum hardware here: "Linden-5" is an invented backend with a made-up calibration, run by
the same density-matrix simulator. The tenants, tokens and saved circuits are demo data.

- Live lab (static, runs entirely in your browser): https://mrrishit909.github.io/projects/quantum-circuit-lab/demo/
- 2 min 16 s captioned recording: [`docs/video/demo.mp4`](docs/video/demo.mp4)
- Case study: https://mrrishit909.github.io/projects/quantum-circuit-lab/

## Run it

```bash
docker compose up --build -d --wait   # web :8511 (API mode), API :8510, Postgres :55510, mail sink :8512, OTel collector, generator
make test                             # 41 unit + API tests in Docker against a throwaway Postgres
make e2e                              # 7 Playwright journeys against the static export (needs Google Chrome)
make bench                            # TypeScript vs Rust/WASM kernel by qubit count -> docs/benchmark.json
make wasm                             # rebuild the Rust kernel (rustup + wasm32-unknown-unknown); the binary is committed
make load-test | make seed | make reset | make record
```

The static lab needs no backend: `npm ci && npm run build -w @quantum/web && node scripts/serve.ts` (port 8519). Demo tokens for
the API (local only):
- `usf-author-demo`: an author at a university classroom
- `usf-student-demo`: a viewer at the same classroom
- `acme-author-demo`: a second organization, used to test tenant isolation

Hardware-job e-mails land at http://localhost:8432.

## The demo, step by step (section 17)

1. **Create two qubits.** The scroll intro sets this up first:
   - One qubit: a Hadamard applied as you scroll. Every scroll position draws H<sup>t</sup>|0⟩, so the arrow follows the real rotation.
   - Two qubits: H then CNOT. Both arrows shrink to the centre while the pair's negativity grows from 0 to 0.5. It is 0.354
     halfway through the CNOT.
   - Measurement: the Bell pair collapses to 00.
   - Four qubits in GHZ: every arrow sits at the centre, but **no pair is entangled on its own**. Negativity is 0 for all six
     pairs, so no arcs are drawn. That is the point the chapter makes.
2. **Apply H then CNOT.** On a blank two-qubit grid, H is dragged onto q0 and the CNOT is placed with the keyboard (C on the
   control, arrow down, C on the target).
3. **Watch Bloch/entanglement update.** Stepping forward tweens the drawn position, and each frame is the true state at that
   fraction of the gate:
   - CNOT<sup>t</sup>, SWAP<sup>t</sup> and U<sup>t</sup> come from each gate's eigen-decomposition, so they are not blends of
     before and after.
   - After step 1, q0's Bloch vector is (1, 0, 0).
   - After step 2 both vectors have length 0 and the pair's negativity is 0.50.
4. **Run 1,000 shots.** Only 00 and 11 come out, about 500 each.
5. **Add noise and compare histograms.** The noise model has depolarizing error after each gate (1% for one-qubit gates, 3% for
   two-qubit), 2% amplitude damping on every qubit per step, and 2% readout error. It is simulated exactly with a density matrix
   (up to 10 qubits), and the noisy shots are drawn from it.
   - The Bell distribution moves by **9.2%** (total variation).
   - Grover-3 moves by **64.4%**: the marked item falls from 94.5% to 30.2%.
6. **Load the Grover template.** Two iterations on three qubits put **94.5%** of the probability on the marked item 101, matching
   the textbook value 0.9453125.
7. **Submit to mock hardware.** The submission goes through the hardware-adapter interface (describe, transpile, execute) to
   Linden-5: five qubits, linear coupling 0–1–2–3–4.
   - **Transpiling** turns the two Toffolis into CNOT + T gates and routes the result with a greedy lookahead router: **10 SWAPs,
     34 two-qubit gates, depth 64**.
   - **Result:** the marked item drops to **39.9%**.
   - **The router matters:** the first, naive router needed 15 SWAPs and got 37.7%.
   - **The failure scenario:** with the backend offline, the job stays queued, is retried, and completes when the backend
     returns.

The URL carries the circuit, step, noise and view. For example `?c=2_h0_cx0.1&s=2&noise=0.01,0.03,0.02,0.02` reopens the noisy
Bell pair.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js + React lab<br/>store = source of truth] --> MO[packages/motion<br/>state machines + clocked tweens]
    MO --> R3F[R3F scene<br/>Bloch spheres, entanglement arcs]
    UI --> WK[Web Worker]
    WK --> WASM[Rust/WASM kernel<br/>kernels/statevector]
    WK --> DOM
    UI --> TEL[packages/telemetry]
  end
  UI -- api mode, packages/sdk --> API
  subgraph Docker
    API[Fastify API<br/>OpenAPI 3.1, idempotency,<br/>quota, audit] --> PG[(Postgres 16<br/>row-level security)]
    API --> Q[hardware queue loop] --> QPU[MockQpu adapter]
    Q --> MAIL[Mailpit]
    API --> OTEL[OTel collector]
    GEN[generator] --> FX[(fixtures)]
  end
  API --> DOM[packages/domain<br/>circuits, state vector, stabilizer,<br/>density-matrix noise, hardware adapter]
```

| Piece | What it does |
|---|---|
| `packages/domain` | **Circuit model**: steps of non-overlapping ops; a URL encoding; OpenQASM 2 export; seven templates with expected distributions. **State vector**: two kernels, a 2×2 gate under a control mask and a SWAP-family two-level gate, plus fractional powers for interpolation. **Readouts**: Bloch vectors from reduced density matrices, and pairwise negativity from the partial transpose (Jacobi on the 8×8 real embedding). **Stabilizer**: an Aaronson–Gottesman tableau. **Noise**: an exact density matrix stored as a 2n-qubit vector, so the same kernel applies U and conj(U). **Hardware adapter** with `MockQpu`: Toffoli decomposition, lookahead SWAP routing, ASAP layering, noisy execution, and the final layout remapped at readout. |
| `kernels/statevector` | The two kernels in Rust as raw `extern "C"` exports (no wasm-bindgen), 20 KB of WASM. States can live in WASM memory, so kernels run in place. |
| `packages/motion` | Deterministic machines (`transition`, `replay`) and an orchestrator on an explicit clock. The store's integer step is the truth; the drawn position tweens toward it. Reduced motion makes every tween instant, and pause holds them. |
| `apps/web` | Next.js 16 static export. Intro chapters scroll over the same canvas the lab uses. The grid takes HTML5 drag-and-drop and full keyboard input, with every cell named. Also: step controls, state readout, histograms, noise sliders, the hardware panel, share/save, a QASM view, a list view, a telemetry HUD with an in-browser kernel benchmark, and a failure lab (backend offline, GPU context loss). |
| `apps/api` | Fastify, covering the blueprint's endpoints plus listing, backends, shared links and audit. Requests carry bearer tokens with roles and get rate-limit headers and structured errors; mutations take idempotency keys. Postgres has row-level security per organization, with `NULLIF(app.tenant, '')` so pooled connections fail closed. There is a per-organization hardware quota (20 jobs an hour), a hash-chained audit log over canonical JSON, OpenTelemetry spans, and `/metrics`. |
| Hardware queue | Runs one job at a time, FIFO across tenants, on the owner connection. A job runs for the backend's 2 s per job, then executes, stores its result and e-mails the organization. While the backend is offline, queued jobs are held with a message and an attempt count. |

## What the tests check

| Check | Result |
|---|---|
| Gate matrices | every gate is unitary at random angles; U<sup>1</sup> = U; (U<sup>½</sup>)² = U on random states; SWAP<sup>t</sup> is unitary |
| Reference circuits (Bell, GHZ, teleportation, Deutsch–Jozsa, Grover 2 and 3, QFT) | exact distributions within 10⁻¹² of the textbook values; 1,000 shots pass a chi-square test; Grover finds every possible marked item |
| Normalization property test | 200 random circuits (1–7 qubits, Toffolis included) stay normalized at every step and at random fractional positions; Bloch vectors never exceed length 1 |
| Entanglement | Bell 0.5, product 0, GHZ pairs 0 with every qubit fully mixed, and monotone growth through a CNOT |
| Stabilizer vs state vector | 60 random Clifford circuits give the same support, uniform over 2<sup>k</sup> outcomes, and pass chi-square. A 500-qubit GHZ applies in ~3 ms; one full 500-qubit measurement takes ~0.3 s (it is O(n²) per qubit). Non-Clifford gates are refused. |
| Noise statistics | each channel has its textbook effect exactly (X then depolarizing p: P(1) = 1 − 2p/3; damping γ: 1 − γ; readout e: 1 − e); trace stays 1 and diagonals stay non-negative on 30 random noisy circuits; noise-free density matrix equals the state vector; noisy shots pass chi-square against the exact noisy distribution |
| Mock hardware | the Toffoli decomposition equals CCX on all 8 basis states; every transpiled two-qubit gate is on a coupling edge; transpiled circuits read through the final layout equal the originals |
| **WASM / native parity** | 100 random circuits (1–10 qubits): Rust/WASM and TypeScript agree to 10⁻¹²; also on WASM-resident states |
| Fixtures | `data/fixtures` reference and noise-benchmark files match the simulators; noise TVD rises monotonically with the noise level |
| Coverage | 99.2% of statements, 100% of lines in domain + motion (threshold 85%) |
| API (12 tests, every response validated against the published OpenAPI 3.1) | circuits created, versioned and validated; simulate exact, noisy and with the stabilizer (a 20-qubit GHZ); idempotency replay, 409 conflict and 400 when the key is missing; authz matrix (no token / unknown / viewer / author / other organization → 404); RLS with no tenant, with a pooled connection's empty tenant, and against cross-tenant inserts; the hardware queue held while offline then completed; 400 for circuits the backend cannot run; the hourly quota → 429; read-only share tokens; audit chain valid; trace ids; metrics; rate limit |
| Playwright (7 journeys) | the section 17 walk with deep-link restore; reduced motion (no in-between frames, measurement still collapses); keyboard only (build a GHZ circuit, delete, replace, list view, every control named); backend outage held and recovered; GPU context loss and recovery; in-browser kernel benchmark (WASM faster from 16 qubits); visual baselines of three motion states, stable on rerun |

Bugs found and fixed while testing:
- **Pagination:** the cursor was a JavaScript (millisecond) timestamp while Postgres stores microseconds, so page 2 repeated page 1. It is now a keyset cursor on (created_at, id).
- **Mock-device depth:** the transpiler scheduled one gate per step, which charged idle damping per gate and inflated depth. It now uses ASAP layers.
- **Stabilizer claim:** my first comment said "hundreds of qubits in milliseconds", but measurement is quadratic. The comment now gives the measured figures.
- **Intro:** the GHZ chapter could not be scrolled far enough to finish its circuit.

## Performance

- **Kernel benchmark** (Node 24, one layer = H on every qubit + a CNOT chain, `docs/benchmark.json`). Rust/WASM vs TypeScript with
  the same loop structure:

  | Qubits | TypeScript | Rust/WASM |
  |---|---|---|
  | 16 | 4.57 ms | 1.64 ms |
  | 20 | 92.5 ms | 37.4 ms |
  | 24 | 1.78 s | 0.67 s |

  WASM is 2.5–2.8× faster from 12 qubits up. A SIMD build (`+simd128`) was no faster, so it is not shipped. In the browser's worker
  (e2e): 20 qubits take 73 ms (TypeScript) vs 40 ms (WASM).
- **Rendering:** 60 FPS with a real GPU (p95 frame 18.2 ms, recorded during the demo). Headless SwiftShader in the e2e run gives
  30 FPS, which is a floor.
- **API load** (same machine, `docs/load-test.json`): 32 clients for 10 s gave 1,195 req/s with 0 errors. Full simulations
  (1,000 shots, a quarter with exact noise): p50 34 ms, p95 54.6 ms. Reads: p95 9.8 ms.

## Tradeoffs

- **The worker uses WASM for the state vector only.** The stabilizer, density matrix and router are TypeScript; the expensive inner
  loop is the place where WASM pays, and keeping one implementation of everything else avoids a second source of bugs.
- **Noise is exact, so it is small.** Density matrices cap noisy runs at 10 qubits. Trajectory sampling would go further, at the cost
  of statistical error; it is not built.
- **Two-qubit depolarizing is applied per qubit** (independent one-qubit channels on each qubit a gate touches), a simplification of
  a correlated two-qubit channel. A Toffoli in the lab counts as one three-qubit gate; on the mock device it is decomposed first.
- **Deferred measurement.** Teleportation uses controlled corrections instead of mid-circuit measurement and classical feed-forward.
- **One API process** instead of nine services; the domain package is the seam they would split along.

## Not built, and why

- Real quantum hardware or a real provider SDK: the adapter interface is the seam; there is nothing to call without an account, and a
  fake "real" result would be misleading.
- Tensor-network backend, trajectory noise, mid-circuit measurement and classical control, more than 8 qubits in the visual editor
  (the simulators go to 24, the stabilizer to hundreds).
- Real-time collaboration (the collaboration service), lessons and the education service, experiments UI (the `experiments` table
  exists, nothing writes to it), billing and plans, single sign-on.
- Kafka, Redis, MinIO/object storage for large state artifacts, Kubernetes, Terraform, GPU workers: nothing in this slice needs them.
  The public deployment is the static export on GitHub Pages; `.github/workflows/ci.yml` runs audit, type-check, a Rust build of the
  kernel, unit + coverage and Playwright.
- Screen-reader testing with a real screen reader (VoiceOver/NVDA); the e2e tests check names, roles, live regions and keyboard paths.

## Layout

```
apps/web            Next.js lab (intro + lab), scene, worker, UI
apps/api            Fastify API, migrations, seed, hardware queue
kernels/statevector Rust kernel (built to packages/domain/wasm/statevector.wasm)
packages/domain     circuits, simulators, noise, hardware adapter + tests
packages/motion     state machines, tweens + tests      packages/telemetry  frontend telemetry
packages/sdk        typed API client                    data/simulators     fixture generator; data/fixtures the fixtures
tests/e2e           Playwright                          tests/performance   load test
infra               Dockerfiles, nginx (CSP), OTel       docs                OpenAPI, benchmark, load, video
```
