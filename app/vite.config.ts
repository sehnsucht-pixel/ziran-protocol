// The Ziran site (89A). It reads the chain directly through the client library
// (../client, 89B); for play the chain is the tower's local play chain (89E).
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { previewTags } from "./previewtags";

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    // The link preview's tags, with the public site's address when the build has one (111H).
    { name: "ziran-preview", transformIndexHtml: (html: string) => html.replace("<!-- preview -->", previewTags(loadEnv(mode, process.cwd(), "VITE_").VITE_ZIRAN_SITE_URL || process.env.VITE_ZIRAN_SITE_URL)) },
  ],
  // The client library and the text live outside app/.
  server: { host: true, fs: { allow: [".."] } },
  preview: { host: true },
  define: { "process.env": {} },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
}));
