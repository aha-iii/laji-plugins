import react from "@vitejs/plugin-react";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

import { agentUi, clientCore, nerveClientAliases, nerveRoot } from "../../scripts/lib/client-vite-aliases.mjs";

const here = dirname(fileURLToPath(import.meta.url));

function norm(p: string): string {
  return p.replace(/\\/g, "/");
}

const watchRoots = [resolve(here, "src"), agentUi, clientCore].map(norm);

export default defineConfig({
  root: resolve(here, "src/renderer"),
  base: "./",
  plugins: [react()],
  resolve: {
    alias: nerveClientAliases(),
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: process.platform === "win32" ? "127.0.0.1" : true,
    port: 5176,
    strictPort: true,
    fs: {
      allow: [resolve(here, ".."), nerveRoot, resolve(here, "../../node_modules"), resolve(here, "node_modules")],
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
