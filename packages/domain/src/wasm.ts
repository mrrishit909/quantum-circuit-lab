// Loads the Rust kernels (kernels/statevector, built to packages/domain/wasm/statevector.wasm) behind the same Kernel interface as
// tsKernel. States made with `zero` live in WASM memory, so kernels run on them in place; any other State is copied in and out.
import type { Kernel, Mat2, State } from "./statevector.ts";

interface Exports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  apply1(re: number, im: number, n: number, target: number, controls: number, m: number): void;
  apply_pair(re: number, im: number, n: number, a: number, b: number, m: number): void;
}

export interface WasmSim { kernel: Kernel; zero(n: number): State; free(s: State): void }

export async function loadWasm(bytes: BufferSource): Promise<WasmSim> {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const x = instance.exports as unknown as Exports;
  const mPtr = x.alloc(8);
  let scratch = { n: -1, re: 0, im: 0 };
  const own = new Map<Float64Array, number>(); // re view -> pointers of wasm-resident states
  const f64 = () => new Float64Array(x.memory.buffer);
  const setM = (m: Mat2) => f64().set(m as ArrayLike<number>, mPtr / 8);
  // views go stale when memory grows; re-create them for resident states
  const fresh = (s: State) => {
    if (s.re.buffer === x.memory.buffer) return true;
    return false;
  };
  const withPtrs = (s: State, f: (re: number, im: number) => void) => {
    if (fresh(s) && own.has(s.re)) return f(s.re.byteOffset, s.im.byteOffset);
    const len = 1 << s.n;
    if (scratch.n !== s.n) {
      if (scratch.n >= 0) { x.dealloc(scratch.re, 1 << scratch.n); x.dealloc(scratch.im, 1 << scratch.n); }
      scratch = { n: s.n, re: x.alloc(len), im: x.alloc(len) };
    }
    const mem = f64();
    mem.set(s.re, scratch.re / 8); mem.set(s.im, scratch.im / 8);
    f(scratch.re, scratch.im);
    const after = f64();
    s.re.set(after.subarray(scratch.re / 8, scratch.re / 8 + len)); s.im.set(after.subarray(scratch.im / 8, scratch.im / 8 + len));
  };
  const kernel: Kernel = {
    apply1(s, t, c, m) { setM(m); withPtrs(s, (re, im) => x.apply1(re, im, s.n, t, c, mPtr)); },
    applyPair(s, a, b, m) { setM(m); withPtrs(s, (re, im) => x.apply_pair(re, im, s.n, a, b, mPtr)); },
  };
  return {
    kernel,
    zero(n) {
      const len = 1 << n, re = x.alloc(len), im = x.alloc(len);
      const mem = f64();
      const s: State = { n, re: mem.subarray(re / 8, re / 8 + len), im: mem.subarray(im / 8, im / 8 + len) };
      s.re.fill(0); s.im.fill(0); s.re[0] = 1;
      own.set(s.re, re);
      return s;
    },
    free(s) { const p = own.get(s.re); if (p !== undefined) { x.dealloc(p, 1 << s.n); x.dealloc(s.im.byteOffset, 1 << s.n); own.delete(s.re); } },
  };
}
