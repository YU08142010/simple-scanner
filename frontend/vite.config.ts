import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 画面の版。サーバーの版(backend/VERSION)と違えば、古い画面が残っているとわかる
const appVersion = readFileSync(resolve(__dirname, "../backend/VERSION"), "utf8").trim();

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  server: {
    proxy: { "/api": "http://localhost:8000" },
  },
});
