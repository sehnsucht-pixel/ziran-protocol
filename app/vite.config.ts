// The ZIRAN app (step 6: 6a the results view; 6b the wallet side later).
// `npm run dev` proxies /api to a results server on this machine (daemons/src/dashboard.ts).
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://127.0.0.1:8780" } },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 800 },
});
