import react from "@vitejs/plugin-react";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = dirname(fileURLToPath(import.meta.url));

const clientCore = resolve(here, "vendor/laji-client-core/src");
const ui = resolve(here, "vendor/laji-ui/src");

function norm(p: string): string {
  return p.replace(/\\/g, "/");
}

const watchRoots = [resolve(here, "src"), clientCore, ui].map(norm);

export default defineConfig({
  root: resolve(here, "src/renderer"),
  base: "./",
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@laji\/client-core\/(.*)$/, replacement: `${clientCore}/$1` },
      { find: /^@laji\/ui\/(.*)$/, replacement: `${ui}/$1` },
      { find: /^@nerve-ext\/webview\/(.*)$/, replacement: `${ui}/$1` },
    ],
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: process.platform === "win32" ? "127.0.0.1" : true,
    port: 5176,
    strictPort: true,
    fs: {
      allow: [resolve(here, ".."), resolve(here, "node_modules")],
    },
    watch: {
      ignored: (path: string) => {
        const p = norm(path);
        if (p.includes("/node_modules/") || p.includes("/dist/") || p.includes("/target/")) return true;
        return !watchRoots.some((root) => p === root || p.startsWith(`${root}/`));
      },
    },
  },
  build: {
    outDir: resolve(here, "dist/renderer"),
    emptyOutDir: true,
    sourcemap: false,
    target: "chrome130",
    chunkSizeWarningLimit: 4_000,
  },
});
