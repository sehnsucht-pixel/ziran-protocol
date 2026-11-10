// The Ziran site (89A). It reads the chain directly through the client library
// (../client, 89B); for play the chain is the tower's local play chain (89E).
import react from "@vitejs/plugin-react";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { buildRefusal, idlFile, type BuildSettings } from "./src/build";
import { previewTags } from "./previewtags";

const settings = (mode: string): BuildSettings => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return { play: env.VITE_ZIRAN_PLAY, rpc: env.VITE_ZIRAN_RPC, siteUrl: env.VITE_ZIRAN_SITE_URL, chain: env.VITE_ZIRAN_CHAIN };
};

/** The build's guard (120F, O-06): a play build never for a public address; any other names
 *  its chain and carries that chain's committed program interface. */
function guard(mode: string) {
  const s = settings(mode);
  const idlPath = resolve("..", idlFile(s));
  const idl = existsSync(idlPath) ? (JSON.parse(readFileSync(idlPath, "utf8")).address as string) : null;
  const committed = JSON.parse(readFileSync("../deploy/program-addresses.json", "utf8"));
  const why = buildRefusal(s, idl, committed);
  if (why) throw new Error(`Not building the site: ${why}`);
}

/** A build for a real chain reads the interface committed for it (121B) wherever the site
 *  imports `./generated/ziran.json`. */
function chainIdl(mode: string): Plugin {
  const file = idlFile(settings(mode));
  return {
    name: "ziran-idl",
    enforce: "pre",
    resolveId(source) {
      if (source.endsWith("/generated/ziran.json") && !file.startsWith("app/")) return resolve("..", file);
      return null;
    },
  };
}

export default defineConfig(({ mode, command, isPreview }) => {
  if (command === "build" && !isPreview) guard(mode);
  return {
  plugins: [
    chainIdl(mode),
    react(),
    // The link preview's tags, with the public site's address when the build has one (111H).
    { name: "ziran-preview", transformIndexHtml: (html: string) => html.replace("<!-- preview -->", previewTags(loadEnv(mode, process.cwd(), "VITE_").VITE_ZIRAN_SITE_URL || process.env.VITE_ZIRAN_SITE_URL)) },
  ],
  // The client library and the text live outside app/.
  server: { host: true, fs: { allow: [".."] } },
  preview: { host: true },
  define: { "process.env": {} },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  };
});
