// Copies the Pyodide runtime (Python in WebAssembly) from node_modules into public/pyodide/, so the app serves it
// itself and Python runs offline. Runs before `npm run dev` and `npm run build`. The copy is git-ignored.
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "pyodide");
const dst = join(root, "public", "pyodide");
const FILES = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json", "package.json"];
if (!existsSync(src)) {
  console.error("pyodide is not installed: run npm install");
  process.exit(1);
}
mkdirSync(dst, { recursive: true });
let n = 0;
for (const f of FILES) {
  const a = join(src, f), b = join(dst, f);
  if (existsSync(b) && statSync(b).size === statSync(a).size && statSync(b).mtimeMs >= statSync(a).mtimeMs) continue;
  copyFileSync(a, b);
  n++;
}
console.log(`pyodide: ${n ? `copied ${n} file(s)` : "up to date"} in public/pyodide`);

// pdf.js character maps and standard fonts: folders, so they are served as static files (/pdfjs/…), not bundled
import { cpSync } from "node:fs";
const pdfSrc = join(root, "src", "foliate-js", "vendor", "pdfjs");
for (const dir of ["cmaps", "standard_fonts"]) {
  const to = join(root, "public", "pdfjs", dir);
  if (!existsSync(to)) cpSync(join(pdfSrc, dir), to, { recursive: true });
}
console.log("pdfjs: cmaps and standard_fonts in public/pdfjs");

