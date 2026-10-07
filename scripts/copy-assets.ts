// Copies the Rust/WASM kernel into the web app's public folder (the worker fetches /statevector.wasm).
import { cpSync, mkdirSync } from "node:fs";
mkdirSync(new URL("../apps/web/public/", import.meta.url), { recursive: true });
cpSync(new URL("../packages/domain/wasm/statevector.wasm", import.meta.url), new URL("../apps/web/public/statevector.wasm", import.meta.url));
console.log("statevector.wasm copied to apps/web/public");
