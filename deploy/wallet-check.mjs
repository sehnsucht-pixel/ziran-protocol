// The site with a real wallet (114B-114E, 114N), checked without Phantom: a stand-in wallet
// that follows the Wallet Standard, as Phantom, Solflare and Backpack do, is put into the page
// before it loads. It signs with a test key, "approves" after a pause as a person would, and
// counts every approval it's asked for and the transactions in each. Chrome opens a site
// built as for devnet (no practice wallet) pointed at the play chain, connects the wallet,
// starts ticket making and mining, and after a while prints the approvals per window and
// what came of them: NFTs minted, ZIRAN paid.
//
//   xvfb-run -a node deploy/wallet-check.mjs [minutes]          (default 13: two play windows)
//
// Needs a running play chain (deploy/play.sh start) and Chrome with a window. It builds the
// devnet-style site itself (app/dist-wallet) and serves it on port 5174.
// ZIRAN_DECLINE=1: the wallet declines the first approval it's asked for, then approves.
// ZIRAN_NATIVE=1: the native miner runs beside the page and makes the tickets.
import { spawn, spawnSync } from "child_process";
import { mkdtempSync, rmSync } from "fs";
import { createRequire } from "module";
import { tmpdir } from "os";
import { join } from "path";
const require = createRequire(import.meta.url);
const { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } = require("@solana/web3.js");

const RPC = process.env.ZIRAN_RPC ?? "http://127.0.0.1:8899";
const SITE = "http://127.0.0.1:5174";
const MINUTES = Number(process.argv[2] ?? 13);
const DEBUG_PORT = 9343;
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

// --- The stand-in wallet, as a script put into the page before it loads -------------------
const b64url = (b) => Buffer.from(b).toString("base64url");
const walletScript = `(() => {
  const seed = "${b64url(me.secretKey.slice(0, 32))}", pub = "${b64url(me.publicKey.toBytes())}";
  const address = "${me.publicKey.toBase58()}";
  const pubBytes = Uint8Array.from(atob(pub.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const decline = ${process.env.ZIRAN_DECLINE === "1" ? "1" : "0"};
  const stats = window.__testWallet = { asked: 0, txs: 0, declined: 0, sizes: [] };
  let key = null;
  const sign = async (msg) => {
    key = key || await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", d: seed, x: pub }, { name: "Ed25519" }, false, ["sign"]);
    return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, msg));
  };
  const shortvec = (b, o) => { let n = 0, s = 0, i = o; for (;;) { const x = b[i++]; n |= (x & 0x7f) << s; if (!(x & 0x80)) break; s += 7; } return [n, i]; };
  const signTx = async (bytes) => {
    const [nsig, at] = shortvec(bytes, 0);
    const msgStart = at + nsig * 64;
    const msg = bytes.slice(msgStart);
    // A legacy message: 3 header bytes, then the account keys; signers come first.
    const [nkeys, keysAt] = shortvec(msg, 3);
    let idx = -1;
    for (let i = 0; i < Math.min(nkeys, nsig); i++) {
      const k = msg.slice(keysAt + i * 32, keysAt + (i + 1) * 32);
      if (k.every((x, j) => x === pubBytes[j])) { idx = i; break; }
    }
    if (idx < 0) throw new Error("not this wallet's transaction");
    const out = bytes.slice();
    out.set(await sign(msg), at + idx * 64);
    return out;
  };
  const account = { address, publicKey: pubBytes, chains: ["solana:devnet", "solana:localnet"], features: ["solana:signTransaction"] };
  const wallet = {
    version: "1.0.0",
    name: "Test Wallet",
    icon: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#4a7"/></svg>'),
    chains: ["solana:devnet", "solana:localnet"],
    accounts: [account],
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => {} },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      "solana:signTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0],
        signTransaction: async (...inputs) => {
          stats.asked++;
          stats.sizes.push(inputs.length);
          // A person reading the request and pressing Approve.
          await new Promise((r) => setTimeout(r, 2500));
          if (decline && stats.declined === 0) { stats.declined++; const e = new Error("User rejected the request."); e.code = 4001; throw e; }
          stats.txs += inputs.length;
          return Promise.all(inputs.map(async (i) => ({ signedTransaction: await signTx(i.transaction) })));
        },
      },
    },
  };
  const callback = ({ register }) => register(wallet);
  try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: callback })); } catch {}
  try { window.addEventListener("wallet-standard:app-ready", ({ detail: api }) => callback(api)); } catch {}
})();`;

// --- The devnet-style site, built and served here ---------------------------------------------
log("building the site as for devnet (no practice wallet), pointed at the play chain");
const built = spawnSync("npx", ["vite", "build", "--outDir", "dist-wallet"], { cwd: "app", env: { ...process.env, VITE_ZIRAN_PLAY: "", VITE_ZIRAN_RPC: RPC }, stdio: "ignore" });
if (built.status !== 0) { console.log("the site didn't build"); process.exit(1); }
const preview = spawn("npx", ["vite", "preview", "--outDir", "dist-wallet", "--port", "5174", "--strictPort", "--host", "127.0.0.1"], { cwd: "app", stdio: "ignore", detached: true });
// ZIRAN_NATIVE=1: the native miner beside the page, as on a laptop (tools/ziran-miner, built).
const native = process.env.ZIRAN_NATIVE === "1"
  ? spawn("tools/ziran-miner/target/release/ziran-miner", ["--allow-origin", SITE, "--quiet"], { stdio: "ignore", detached: true })
  : null;

// --- Chrome, through its debugging port (as deploy/play-check.mjs) -------------------------
const profile = mkdtempSync(join(tmpdir(), "ziran-wallet-"));
const chrome = spawn(process.env.ZIRAN_CHROME ?? "/usr/bin/google-chrome", [
  `--user-data-dir=${profile}`, `--remote-debugging-port=${DEBUG_PORT}`, "--no-first-run", "--no-default-browser-check", "--no-sandbox", "about:blank",
], { stdio: "ignore" });
const done = (code) => {
  chrome.kill();
  try { process.kill(-preview.pid, "SIGTERM"); } catch {}
  try { if (native) process.kill(-native.pid, "SIGTERM"); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
};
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
  return { id: t.id, send, run };
}
const clickButton = (text) => `(async () => {
  for (let i = 0; i < 120; i++) {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim().endsWith(${JSON.stringify(text)}));
    if (b && !b.disabled) { b.click(); return true; }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
})()`;
const stats = (t) => t.run("JSON.stringify(window.__testWallet)").then((s) => JSON.parse(s));

try {
  await conn.confirmTransaction(await conn.requestAirdrop(me.publicKey, 50 * LAMPORTS_PER_SOL), "confirmed");
  log(`the test wallet ${me.publicKey.toBase58()} funded`);
  await devtools("/json/version");
  for (let i = 0; i < 40; i++) { try { await fetch(SITE); break; } catch { await sleep(500); } }
  const t = await tab("about:blank");
  await t.send("Page.enable");
  await t.send("Page.addScriptToEvaluateOnNewDocument", { source: walletScript });
  // The native miner is used only once Mint's "Use my native miner" is on (120G): on, as a
  // laptop owner would leave it.
  if (native) await t.send("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("ziran.native.on", "1"); } catch {}` });
  await t.send("Page.navigate", { url: `${SITE}/#/` });
  await sleep(5000);
  // Connect through the wallet sheet, as a person would.
  if (!(await t.run(clickButton("Wallet")))) throw new Error("no wallet button");
  if (!(await t.run(clickButton("Connect Test Wallet")))) throw new Error("the test wallet isn't offered");
  await sleep(2000);
  const shown = await t.run(`document.body.innerText.includes("Disconnect")`);
  if (!shown) throw new Error("the wallet didn't connect");
  log("connected");
  await t.run(`document.querySelector('[aria-label="Close"]')?.click(); true`);
  await t.run(`location.hash = "#/mint"; true`);
  if (!(await t.run(clickButton("Start making tickets")))) throw new Error("no Start making tickets button");
  await t.run(`location.hash = "#/mine"; true`);
  if (!(await t.run(clickButton("Start mining")))) throw new Error("no Start mining button");
  log("ticket making and mining started");

  let last = await stats(t);
  for (let m = 1; m <= MINUTES; m++) {
    await sleep(60_000);
    const o = await owned();
    const s = await stats(t);
    log(`${m} min: ${o.nfts} NFTs, ${o.ziran.toFixed(2)} ZIRAN; approvals ${s.asked} (+${s.asked - last.asked}) for ${s.txs} transactions`);
    last = s;
  }
  const o = await owned();
  const s = await stats(t);
  const lines = await t.run(`[...document.querySelectorAll(".rows .row span.small:first-child")].map((e) => e.textContent).slice(0, 12)`).catch(() => []);
  const playWindowMin = 6;
  console.log("\n--- summary");
  console.log(`approvals asked: ${s.asked} in ${MINUTES} min (${(s.asked / (MINUTES / playWindowMin)).toFixed(1)} per play window), ${s.txs} transactions signed, ${s.declined} declined`);
  console.log(`transactions per approval: ${s.sizes.join(" ")}`);
  console.log(`NFTs: ${o.nfts}, ZIRAN: ${o.ziran.toFixed(2)}`);
  console.log(`the site's latest steps:\n  ${(lines ?? []).join("\n  ")}`);
  done(o.nfts > 0 && o.ziran > 0 ? 0 : 1);
} catch (e) {
  console.log(`check failed: ${e.message ?? e}`);
  done(1);
}
