// The Ziran site (89A). It reads the chain directly through the client library
// (../client, 89B); for play the chain is the tower's local play chain (89E).
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The client library and the text live outside app/.
  server: { host: true, fs: { allow: [".."] } },
  preview: { host: true },
  define: { "process.env": {} },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
