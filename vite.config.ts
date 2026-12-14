import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

// The auto-build search runs in Web Workers whose script is embedded
// in the page as a string (see src/searchPool.ts for why): bundle
// src/searchWorkerEntry.ts on its own and expose the result as the
// virtual module "virtual:search-worker-code", so the worker code
// always matches the search code in the same build. The worker
// bundle includes searchPool.ts, which imports that module; stub it
// to an empty string there so the worker does not embed a copy of
// itself (workers never start sub-workers). If bundling fails, embed
// an empty string instead: the pool then falls back to sequential
// execution and the page still loads.
function searchWorkerCode(): Plugin {
  const virtualId = "virtual:search-worker-code";
  const resolvedId = `\0${virtualId}`;
  return {
    name: "search-worker-code",
    resolveId(id) {
      return id === virtualId ? resolvedId : null;
    },
    async load(id) {
      if (id !== resolvedId) return null;
      let code = "";
      try {
        const result = await build({
          entryPoints: [
            fileURLToPath(new URL("./src/searchWorkerEntry.ts", import.meta.url)),
          ],
          bundle: true,
          target: "es2022",
          format: "iife",
          minify: true,
          write: false,
          plugins: [
            {
              name: "stub-worker-code",
              setup(build) {
                build.onResolve({ filter: /^virtual:search-worker-code$/ }, () => ({
                  path: "stub",
                  namespace: "stub-worker-code",
                }));
                build.onLoad({ filter: /.*/, namespace: "stub-worker-code" }, () => ({
                  contents: 'export const SEARCH_WORKER_CODE = "";',
                  loader: "js",
                }));
              },
            },
          ],
        });
        code = result.outputFiles[0]?.text ?? "";
      } catch (err) {
        console.warn(
          `search worker bundle failed, parallel search disabled: ${err}`,
        );
      }
      return `export const SEARCH_WORKER_CODE = ${JSON.stringify(code)};`;
    },
  };
}

export default defineConfig({
  // Relative asset paths: the same dist/ is deployed under both
  // macro/ and macro-dev/ on one domain, so nothing may assume it
  // sits at the origin root.
  base: "./",
  // No public/ assets; disabling also keeps a stale placeholder
  // public/index.html in the repo from shadowing the built page.
  publicDir: false,
  plugins: [react(), tailwindcss(), searchWorkerCode()],
});
