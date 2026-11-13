// How many calls the site and the chore runner make to the chain (114F). A small counting
// relay sits between them and the chain; Chrome opens the site through it, scenario by
// scenario, and each scenario's calls a minute are printed by kind.
//
//   xvfb-run -a node deploy/rpc-meter.mjs [minutes-per-scenario]      (default 3)
//
// Needs a running play chain and site (deploy/play.sh start), and Chrome (ZIRAN_CHROME, or
// /usr/bin/google-chrome) with a window, so a tab can really be hidden (xvfb-run gives one
// on a machine without a screen). The chore runner is started here, through its own relay,
// so its calls are counted apart from the site's: stop the play chain's own runner first
// (deploy/play.sh chores-off), or both run.
//
// Environment: ZIRAN_SITE (http://127.0.0.1:5173), ZIRAN_RPC (http://127.0.0.1:8899, the
// chain the relays pass to; its websocket is the next port up) - on the tower the site listens
// on its Tailscale address only (120M), so set ZIRAN_SITE to it; ZIRAN_WALLET (the key that pays the chores,
// the play chain's own chore key by default, 120M); ZIRAN_SCENARIOS (a comma list from:
// visitor, hidden, helper, miner, wallet).
//
// "wallet" (135D) mines and makes tickets as a real wallet does: the site built as for devnet
// (no practice wallet) and served here on 127.0.0.1:5174, talking to the chain through the
// relay, with the stand-in wallet (deploy/standin-wallet.mjs) - so tickets go in batches of 8
// for one approval, as they do for devnet's testers. "miner" signs with a key in the page and
// sends each ticket the moment it's solved.
import { spawn, spawnSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { createRequire } from "module";
import net from "net";
import http from "http";
import { tmpdir } from "os";
import { join } from "path";
import { walletScript } from "./standin-wallet.mjs";
const require = createRequire(import.meta.url);
const { Connection, Keypair, LAMPORTS_PER_SOL } = require("@solana/web3.js");

const SITE = process.env.ZIRAN_SITE ?? "http://127.0.0.1:5173";
const RPC = new URL(process.env.ZIRAN_RPC ?? "http://127.0.0.1:8899");
const WALLET = process.env.ZIRAN_WALLET ?? `${process.env.HOME}/.ziran-play/chores.json`;
const PROGRAM_ID = "71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW";
const MINUTES = Number(process.argv[2] ?? 3);
const SCENARIOS = (process.env.ZIRAN_SCENARIOS ?? "visitor,hidden,helper,miner,wallet").split(",");
const WALLET_SITE = "http://127.0.0.1:5174";
const DEBUG_PORT = 9341;
const SITE_RELAY = 8897; // and its websocket, 8898
const CHORES_RELAY = 8895; // and 8896
const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const conn = new Connection(RPC.href, "confirmed");

// --- The relays ---------------------------------------------------------------------------
/** Counts each JSON-RPC call (a batch counts each call in it) by method. */
function relay(port) {
  const counts = new Map();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      try {
        const j = JSON.parse(body.toString() || "null");
        for (const call of Array.isArray(j) ? j : j ? [j] : []) counts.set(call.method, (counts.get(call.method) ?? 0) + 1);
      } catch { /* not JSON: passed on uncounted */ }
      const up = http.request({ host: RPC.hostname, port: RPC.port, path: req.url, method: req.method, headers: { ...req.headers, host: RPC.host } }, (r) => {
        res.writeHead(r.statusCode ?? 502, { ...r.headers, "access-control-allow-origin": "*" });
        r.pipe(res);
      });
      up.on("error", () => { res.writeHead(502); res.end(); });
      up.end(body);
    });
    if (req.method === "OPTIONS") return; // answered by the chain through the relay
  });
  server.listen(port, "127.0.0.1");
  // The websocket (subscriptions for confirming sends): passed straight through.
  const ws = net.createServer((s) => {
    const u = net.connect(Number(RPC.port) + 1, RPC.hostname);
    s.pipe(u); u.pipe(s);
    s.on("error", () => u.destroy()); u.on("error", () => s.destroy());
  });
  ws.listen(port + 1, "127.0.0.1");
  return {
    counts,
    reset() { counts.clear(); },
    close() { server.close(); ws.close(); },
  };
}

function report(name, counts, secs) {
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const perMin = (n) => (n * 60 / secs).toFixed(1);
  console.log(`\n${name}: ${perMin(total)} calls a minute (${total} in ${Math.round(secs)} s)`);
  for (const [m, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${m.padEnd(28)} ${perMin(n).padStart(7)} /min`);
  // Per transaction sent (135D): the cost of sending, whatever the play chain's pace.
  const sends = counts.get("sendTransaction") ?? 0;
  const confirming = ["sendTransaction", "getSignatureStatuses", "getBlockHeight", "getLatestBlockhash"].reduce((a, m) => a + (counts.get(m) ?? 0), 0);
  if (sends) console.log(`  sending and confirming: ${(confirming / sends).toFixed(1)} calls a transaction sent`);
  return Number(perMin(total));
}

// --- Chrome, through its debugging port (as deploy/play-check.mjs) -------------------------
const profile = mkdtempSync(join(tmpdir(), "ziran-meter-"));
const chrome = spawn(process.env.ZIRAN_CHROME ?? "/usr/bin/google-chrome", [
  `--user-data-dir=${profile}`, `--remote-debugging-port=${DEBUG_PORT}`, "--no-first-run", "--no-default-browser-check",
  "--no-sandbox", "about:blank",
], { stdio: "ignore" });
const devtools = async (path, method = "GET") => {
  for (let i = 0; i < 40; i++) {
    try { return await (await fetch(`http://127.0.0.1:${DEBUG_PORT}${path}`, { method })).text(); } catch { await sleep(250); }
  }
  throw new Error("Chrome's debugging port didn't answer");
};
async function tab(url) {
  const t = JSON.parse(await devtools(`/json/new?${url}`, "PUT"));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const run = async (expression) => {
    const d = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (d.result?.exceptionDetails) throw new Error(d.result.exceptionDetails.exception?.description ?? "page error");
    return d.result?.result?.value;
  };
  return { id: t.id, send, run, close: () => devtools(`/json/close/${t.id}`) };
}
const clickButton = (text) => `(async () => {
  for (let i = 0; i < 120; i++) {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim().endsWith(${JSON.stringify(text)}));
    if (b) { b.click(); return true; }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
})()`;
const keyText = (k) => JSON.stringify(JSON.stringify(Array.from(k.secretKey)));
// A fresh query each time: changing only the part after # wouldn't reload the page, and the
// keys put in its storage are read at load.
let loads = 0;
const siteUrl = (hash = "") => `${SITE}/?rpc=http://127.0.0.1:${SITE_RELAY}&_=${++loads}${hash}`;

const site = relay(SITE_RELAY);
const choresRelay = relay(CHORES_RELAY);
let runner = null;
let walletSite = null;
const results = {};
const finish = (code) => {
  // The whole group: npx leaves its child running if only npx is stopped.
  try { if (runner?.pid) process.kill(-runner.pid, "SIGTERM"); } catch { /* already gone */ }
  try { if (walletSite?.pid) process.kill(-walletSite.pid, "SIGTERM"); } catch { /* already gone */ }
  chrome.kill();
  site.close(); choresRelay.close();
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
};

/** Ticket making and mining with the stand-in wallet (135D): connect it as a person would, start
 *  both, and count the site's calls. */
async function walletScenario() {
  const me = Keypair.generate();
  await conn.confirmTransaction(await conn.requestAirdrop(me.publicKey, 50 * LAMPORTS_PER_SOL), "confirmed");
  const t = await tab("about:blank");
  await t.send("Page.enable");
  await t.send("Page.addScriptToEvaluateOnNewDocument", { source: walletScript(me) });
  await t.send("Page.navigate", { url: `${WALLET_SITE}/?_=${++loads}#/` });
  await sleep(5000);
  if (!(await t.run(clickButton("Wallet")))) throw new Error("wallet scenario: no wallet button");
  if (!(await t.run(clickButton("Connect Test Wallet")))) throw new Error("wallet scenario: the stand-in wallet isn't offered");
  await sleep(2000);
  await t.run(`document.querySelector('[aria-label="Close"]')?.click(); true`);
  await t.run(`location.hash = "#/mint"; true`);
  if (!(await t.run(clickButton("Start making tickets")))) throw new Error("wallet scenario: no Start making tickets button");
  await t.run(`location.hash = "#/mine"; true`);
  if (!(await t.run(clickButton("Start mining")))) throw new Error("wallet scenario: no Start mining button");
  log(`wallet: measuring for ${MINUTES} min`);
  site.reset();
  const from = Date.now();
  await sleep(MINUTES * 60_000);
  const w = JSON.parse(await t.run("JSON.stringify(window.__testWallet)"));
  const perMin = report("Site, wallet (batches, as devnet's testers)", site.counts, (Date.now() - from) / 1000);
  console.log(`  approvals ${w.asked}, transactions signed ${w.txs}`);
  await t.close();
  await sleep(2000);
  return perMin;
}

try {
  JSON.parse(readFileSync(WALLET, "utf8"));
  // The chore runner, through its own relay, for the whole run.
  // ZIRAN_CHORES_DIR: run another copy's chore runner (an older commit, to compare).
  runner = spawn("npx", ["ts-node", "-P", "client/tsconfig.json", "client/bin/chores.ts", `http://127.0.0.1:${CHORES_RELAY}`, WALLET, PROGRAM_ID], { stdio: "ignore", cwd: process.env.ZIRAN_CHORES_DIR ?? process.cwd(), detached: true });
  const started = Date.now();
  await devtools("/json/version");
  // The devnet-style site for "wallet" (135D), built once, its chain the site relay - allowed,
  // as the chain is on this same computer (120F).
  if (SCENARIOS.includes("wallet")) {
    log("building the site as for devnet, for the wallet scenario");
    const built = spawnSync("npx", ["vite", "build", "--outDir", "dist-meter"], { cwd: "app", env: { ...process.env, VITE_ZIRAN_PLAY: "", VITE_ZIRAN_RPC: `http://127.0.0.1:${SITE_RELAY}` }, stdio: "ignore" });
    if (built.status !== 0) throw new Error("the devnet-style site didn't build");
    walletSite = spawn("npx", ["vite", "preview", "--outDir", "dist-meter", "--port", "5174", "--strictPort", "--host", "127.0.0.1"], { cwd: "app", stdio: "ignore", detached: true });
    for (let i = 0; i < 40; i++) { try { await fetch(WALLET_SITE); break; } catch { await sleep(500); } }
  }
  await sleep(5000);

  for (const name of SCENARIOS) {
    if (name === "wallet") {
      results.wallet = await walletScenario();
      continue;
    }
    // A fresh profile state for each: no keys left from the scenario before.
    const t = await tab(siteUrl());
    await sleep(4000);
    await t.run(`localStorage.clear(); true`);
    if (name === "helper" || name === "miner") {
      const k = Keypair.generate();
      await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, (name === "miner" ? 50 : 1) * LAMPORTS_PER_SOL), "confirmed");
      if (name === "helper") {
        await t.run(`localStorage.setItem("ziran.helper.key", ${keyText(k)}); localStorage.setItem("ziran.helper.on", "1"); true`);
      } else {
        await t.run(`localStorage.setItem("ziran.practice.key", ${keyText(k)}); true`);
      }
    }
    await t.send("Page.navigate", { url: siteUrl(name === "miner" ? "#/mint" : "#/") });
    await sleep(4000);
    if (name === "helper" && !(await t.run(`(async () => { for (let i = 0; i < 60; i++) { if (document.body.innerText.includes("· helping")) return true; await new Promise((r) => setTimeout(r, 500)); } return false; })()`))) throw new Error("the helper didn't come on");
    if (name === "miner") {
      if (!(await t.run(clickButton("Start making tickets")))) throw new Error("no Start making tickets button");
      await t.run(`location.hash = "#/mine"; true`);
      if (!(await t.run(clickButton("Start mining")))) throw new Error("no Start mining button");
    }
    let front = null;
    if (name === "hidden") {
      front = await tab("about:blank");
      await devtools(`/json/activate/${front.id}`);
      await sleep(1500);
      const state = await t.run("document.visibilityState");
      if (state !== "hidden") { console.log("The tab didn't go hidden - this browser can't measure that scenario."); }
    }
    log(`${name}: measuring for ${MINUTES} min`);
    site.reset();
    const from = Date.now();
    await sleep(MINUTES * 60_000);
    results[name] = report(`Site, ${name}`, site.counts, (Date.now() - from) / 1000);
    if (front) await front.close();
    await t.close();
    await sleep(2000);
  }
  results.chores = report("Chore runner (the meter's own)", choresRelay.counts, (Date.now() - started) / 1000);
  console.log("\n--- summary (calls a minute)");
  for (const [k, v] of Object.entries(results)) console.log(`  ${k.padEnd(10)} ${String(v).padStart(8)}`);
  finish(0);
} catch (e) {
  console.log(`meter failed: ${e.message ?? e}`);
  finish(1);
}
