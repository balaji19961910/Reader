import { defineConfig, type Plugin } from "vite";
// @ts-expect-error node modules without @types/node
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
// @ts-expect-error node modules without @types/node
import { join } from "node:path";
// @ts-expect-error node modules without @types/node
import { execSync } from "node:child_process";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// A name for this build: the commit (Cloudflare Pages gives it, else git) and the time. Shown in Settings → About on
// the web app, and it makes every deploy a new service worker (public/sw.js), so browsers find the update.
// @ts-expect-error process is a nodejs global
const env = process.env as Record<string, string | undefined>;
let commit = (env.CF_PAGES_COMMIT_SHA || "").slice(0, 7);
if (!commit) {
  try {
    commit = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    commit = "local";
  }
}
const BUILD_ID = `${commit}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}`;

/** dist/sw.js: the build name and the list of files saved for offline use (the core of the app). */
function serviceWorker(): Plugin {
  let out = "dist";
  return {
    name: "reader-sw",
    apply: "build",
    configResolved(c) {
      out = c.build.outDir;
    },
    closeBundle() {
      const sw = join(out, "sw.js");
      if (!existsSync(sw)) return;
      const files: string[] = [];
      const walk = (d: string) => {
        for (const f of readdirSync(join(out, d))) {
          const rel = d ? `${d}/${f}` : f;
          if (statSync(join(out, rel)).isDirectory()) walk(rel);
          else files.push(rel);
        }
      };
      walk("");
      const core = ["/", ...files.filter((f) => !f.endsWith(".map") && !/^(pyodide|pdfjs)\//.test(f) && f !== "sw.js").map((f) => "/" + f)];
      writeFileSync(sw, readFileSync(sw, "utf8").replace("__BUILD__", BUILD_ID).replace("__CORE__", JSON.stringify(core)));
    },
  };
}

// https://vite.dev/config/
export default defineConfig(async () => ({
  // foliate-js (pdf.js) uses top-level await + modern syntax; target modern webviews
  build: { target: "esnext" },
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  plugins: [serviceWorker()],
  esbuild: { target: "esnext" },
  optimizeDeps: { esbuildOptions: { target: "esnext" } },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
