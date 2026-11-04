// The site left working in a hidden tab (92B-92D): a check for a machine with a play chain
// and its site already running (deploy/play.sh start, best with ZIRAN_PLAY_BUILD=test-timing).
// Chrome opens the site with a funded practice wallet, starts ticket making and mining, then
// puts another tab in front so the site's tab is hidden - with Chrome's "intensive" timer
// throttling set to begin after 10 seconds instead of 5 minutes, so the hidden page's own
// timers run about once a minute, as on a laptop after a while in the background. It then
// counts, from the chain, the NFTs minted and the ZIRAN paid while hidden, and how often the
// page's own once-a-second timer actually ran.
//
//   node deploy/play-check.mjs [minutes-hidden]          (default 6)
//   xvfb-run -a node deploy/play-check.mjs 6              (on a machine without a screen)
//
// Chrome runs with a window and is driven through its own debugging port, not a test
// framework: those keep every tab "visible", which would hide nothing. Needs Chrome
// (ZIRAN_CHROME, or /usr/bin/google-chrome). Exits 0 if both NFTs and ZIRAN came in while
// hidden, 1 if not, 2 if the tab couldn't be hidden.
import { spawn } from "child_process";
import { mkdtempSync, rmSync } from "fs";
import { createRequire } from "module";
import { tmpdir } from "os";
import { join } from "path";
const require = createRequire(import.meta.url);
const { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } = require("@solana/web3.js");

const SITE = process.env.ZIRAN_SITE ?? "http://127.0.0.1:5173";
const RPC = process.env.ZIRAN_RPC ?? "http://127.0.0.1:8899";
const MINUTES = Number(process.argv[2] ?? 6);
const PORT = 9339;
const CORE = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const conn = new Connection(RPC, "confirmed");
const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const me = Keypair.generate();
const owned = async () => {
  const nfts = await conn.getProgramAccounts(CORE, { filters: [{ memcmp: { offset: 0, bytes: "2" } }, { memcmp: { offset: 1, bytes: me.publicKey.toBase58() } }] });
  const tokens = await conn.getParsedTokenAccountsByOwner(me.publicKey, { programId: TOKEN });
  const ziran = tokens.value.reduce((a, t) => a + Number(t.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
  return { nfts: nfts.length, ziran };
};

// --- Chrome, through its debugging port -----------------------------------------------
const profile = mkdtempSync(join(tmpdir(), "ziran-check-"));
const chrome = spawn(process.env.ZIRAN_CHROME ?? "/usr/bin/google-chrome", [
  `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "--no-first-run", "--no-default-browser-check",
  "--no-sandbox", "--enable-features=IntensiveWakeUpThrottling:grace_period_seconds/10", "about:blank",
], { stdio: "ignore" });
const done = (code) => { chrome.kill(); try { rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(code); };
const http = async (path, method = "GET") => {
  for (let i = 0; i < 40; i++) {
    try { return await (await fetch(`http://127.0.0.1:${PORT}${path}`, { method })).text(); } catch { await sleep(250); }
  }
  throw new Error("Chrome's debugging port didn't answer");
};
/** A tab to drive: evaluate an expression in it (awaiting promises). */
async function tab(url) {
  const t = JSON.parse(await http(`/json/new?${url}`, "PUT"));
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
  return { id: t.id, send, run };
}
const clickButton = (text) => `(async () => {
  for (let i = 0; i < 120; i++) {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim().endsWith(${JSON.stringify(text)}));
    if (b) { b.click(); return true; }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
})()`;

try {
  const sig = await conn.requestAirdrop(me.publicKey, 50 * LAMPORTS_PER_SOL);
  await conn.confirmTransaction(sig, "confirmed");
  log(`practice wallet ${me.publicKey.toBase58()} funded`);

  await http("/json/version");
  const site = await tab(SITE);
  await sleep(3000);
  await site.run(`localStorage.setItem("ziran.practice.key", ${JSON.stringify(JSON.stringify(Array.from(me.secretKey)))}); true`);
  await site.send("Page.navigate", { url: `${SITE}/?_=1#/mint` });
  await sleep(4000);
  if (!(await site.run(clickButton("Start making tickets")))) throw new Error("no Start making tickets button");
  await site.run(`location.hash = "#/mine"; true`);
  if (!(await site.run(clickButton("Start mining")))) throw new Error("no Start mining button");
  log("ticket making and mining started; giving them a minute in front");
  await sleep(60_000);
  const before = await owned();
  log(`in front: ${before.nfts} NFTs, ${before.ziran.toFixed(2)} ZIRAN`);

  // Hide it: another tab in front. The page's own once-a-second timer shows how much a
  // hidden tab is slowed.
  await site.run(`window.__ticks = 0; setInterval(() => { window.__ticks++; }, 1000); true`);
  const front = await tab("about:blank");
  await http(`/json/activate/${front.id}`);
  await sleep(1500);
  const state = await site.run("document.visibilityState");
  log(`the site's tab is now: ${state}`);
  if (state !== "hidden") { console.log("The tab didn't go hidden - this browser can't run the check."); done(2); }

  const samples = [];
  for (let m = 1; m <= MINUTES; m++) {
    await sleep(60_000);
    const o = await owned();
    samples.push(o);
    log(`hidden ${m} min: ${o.nfts} NFTs, ${o.ziran.toFixed(2)} ZIRAN`);
  }
  const ticks = await site.run("window.__ticks");
  await http(`/json/activate/${site.id}`);
  await site.run(`location.hash = "#/"; true`);
  await sleep(2000);
  const lines = await site.run(`[...document.querySelectorAll(".rows .row span.small:first-child")].map((e) => e.textContent)`);
  const after = samples[samples.length - 1];
  console.log("\n--- summary");
  console.log(`the page's own once-a-second timer ran ${ticks} times in ${MINUTES * 60} s (${ticks >= MINUTES * 50 ? "not slowed" : "slowed, as on a laptop with the tab in the background"})`);
  console.log(`NFTs minted while hidden: ${after.nfts - before.nfts}`);
  console.log(`ZIRAN paid while hidden: ${(after.ziran - before.ziran).toFixed(2)}`);
  console.log(`the site's latest steps:\n  ${lines.join("\n  ")}`);
  done(after.nfts > before.nfts && after.ziran > before.ziran ? 0 : 1);
} catch (e) {
  console.log(`check failed: ${e.message ?? e}`);
  done(1);
}
