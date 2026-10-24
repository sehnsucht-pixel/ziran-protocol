// The site with a real wallet, end to end (51A-51I; dev 2026-10-18), on test timing: a fresh
// local chain, the 7 keepers and the indexer, and the results server told to treat the
// chain as devnet (ZIRAN_TEST_AS_DEVNET=1) - so the page signs with the browser's own wallet,
// not the practice wallet. A headless browser opens the page with a STAND-IN WALLET: it
// announces itself to the page exactly as Phantom, Solflare and Backpack do (the Wallet
// Standard), and signs with a key this script holds. Through the page's own buttons:
//   1. the server says devnet: real wallets sign; no practice wallet, no practice SOL;
//   2. the wallet sheet lists the stand-in wallet; connecting shows its address and SOL;
//   3. receive the blessing (the wallet is asked, approves; the chain has the record);
//   4. send SOL - declined in the wallet first (nothing sent, the page says so), then approved;
//   5. buy ZIRAN once the ZIRAN/SOL pool opens;
//   6. create a proposal, and vote for it;
//   7. then, with one page left open on Home for a few minutes, what the server's own
//      reading costs (its lookups, in a node provider's credits) - 51F's number.
// Writes $ZIRAN_HOME/e2e-wallet-report.json. Exit 0 = pass.
// Needs a Chromium (the sandbox's /opt/pw-browsers/chromium, or ZIRAN_CHROMIUM) and
// playwright-core; e2e-wallet.sh installs playwright-core without saving it.
//
//   daemons/scripts/e2e-wallet.sh

process.env.ZIRAN_TEST_AS_DEVNET = "1"; // the results server (started below) inherits it

import { ChildProcess } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction } from "@solana/web3.js";
import { connect, homeDir, loadKeypair, pdas } from "../src/chain";
import { daemonLogProblems, launchDashboard, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const PORT = 8792;
const BASE = `http://127.0.0.1:${PORT}`;
const QUIET_MINUTES = Number(process.env.ZIRAN_WALLET_QUIET_MINUTES ?? 5);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-wallet] ${s}`);

/** The stand-in wallet, as the page sees it: registered by the Wallet Standard's own events. */
const WALLET_SCRIPT = (address: string, publicKey: number[]) => `
(() => {
  const icon = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="14" fill="#888"/></svg>');
  const account = { address: ${JSON.stringify(address)}, publicKey: new Uint8Array(${JSON.stringify(publicKey)}), chains: ["solana:devnet"], features: ["solana:signTransaction"] };
  let connected = false;
  const listeners = new Set();
  const b64 = (u) => { let t = ""; for (const x of u) t += String.fromCharCode(x); return btoa(t); };
  const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const wallet = {
    version: "1.0.0", name: "Stand-in Wallet", icon, chains: ["solana:devnet"],
    get accounts() { return connected ? [account] : []; },
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => { connected = true; for (const f of listeners) f({ accounts: wallet.accounts }); return { accounts: wallet.accounts }; } },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => { connected = false; for (const f of listeners) f({ accounts: [] }); } },
      "standard:events": { version: "1.0.0", on: (ev, f) => { if (ev !== "change") return () => {}; listeners.add(f); return () => listeners.delete(f); } },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy"], signTransaction: async (...inputs) => {
        const out = [];
        for (const i of inputs) {
          if (i.account.address !== account.address) throw new Error("not this wallet's account");
          const signed = await window.__standInSign(b64(i.transaction), i.chain || "");
          if (signed === "DECLINED") throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          out.push({ signedTransaction: bytes(signed) });
        }
        return out;
      } },
    },
  };
  const register = ({ register }) => register(wallet);
  try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register })); } catch {}
  try { window.addEventListener("wallet-standard:app-ready", (e) => register(e.detail)); } catch {}
})();`;

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const failures: string[] = [];
  const done: string[] = [];
  const ok = (s: string) => { done.push(s); log(`ok: ${s}`); };
  const fail = (s: string) => { failures.push(s); log(`FAIL: ${s}`); };
  const started = Date.now();
  const kids: ChildProcess[] = [launchIndexer(INDEXER_NAME, 8765, true), ...launchKeepers(keeperNames(), true), launchDashboard(PORT)];

  const me = Keypair.generate();
  const asked: { chain: string; declined: boolean }[] = [];
  let decline = false;
  let browser: any = null;
  let shown: any = null; // the page, for a look at what it showed if something fails
  try {
    // ---- 1. the server says devnet
    let info: any = null;
    for (let i = 0; i < 60 && !info?.network; i++) { try { info = await (await fetch(`${BASE}/api/practice`)).json(); } catch { /* starting */ } await sleep(1000); }
    if (info?.network === "devnet" && info.signing === "wallet" && info.practice === false && info.faucetUrl && info.actions.includes("bless") && info.blockhash) ok("the server says devnet: real wallets sign, Solana's faucet for SOL, a blockhash to build with");
    else fail(`the server's view: ${JSON.stringify(info)}`);
    const faucet = await fetch(`${BASE}/api/practice-sol`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: me.publicKey.toBase58() }) });
    if (faucet.status === 403) ok("no practice SOL on devnet (403)"); else fail(`practice SOL answered ${faucet.status} on devnet`);

    // The stand-in wallet's SOL: from the local chain's faucet (on devnet: Solana's).
    await conn.confirmTransaction(await conn.requestAirdrop(me.publicKey, 10 * LAMPORTS_PER_SOL), "confirmed");

    // ---- 2. the browser, the wallet sheet, connecting
    const { chromium } = require("playwright-core");
    browser = await chromium.launch({ executablePath: process.env.ZIRAN_CHROMIUM ?? "/opt/pw-browsers/chromium", headless: true });
    const page = await (await browser.newContext()).newPage();
    shown = page;
    const pageErrors: string[] = [];
    page.on("pageerror", (e: Error) => pageErrors.push(e.message));
    await page.exposeFunction("__standInSign", (b64: string, chain: string) => {
      asked.push({ chain, declined: decline });
      if (decline) return "DECLINED";
      const tx = Transaction.from(Buffer.from(b64, "base64"));
      tx.partialSign(me);
      return tx.serialize({ requireAllSignatures: true, verifySignatures: true }).toString("base64");
    });
    await page.addInitScript(WALLET_SCRIPT(me.publicKey.toBase58(), Array.from(me.publicKey.toBytes())));
    await page.goto(`${BASE}/#/mining/blessing`);
    const navButton = page.locator("button.wbtn");
    await navButton.filter({ hasText: "Connect a wallet" }).waitFor({ timeout: 60_000 });
    await navButton.click();
    await page.getByRole("button", { name: /Stand-in Wallet/ }).click();
    await page.locator(".pwa").filter({ hasText: me.publicKey.toBase58() }).waitFor({ timeout: 20_000 });
    await page.getByText(/10 SOL/).first().waitFor({ timeout: 30_000 });
    ok("the wallet sheet listed the stand-in wallet; connected, it shows the address and its 10 SOL");
    await page.getByRole("button", { name: "Close" }).click();
    if (await navButton.filter({ hasText: "Devnet" }).count()) ok("the top bar shows the wallet, tagged Devnet"); else fail("the top bar doesn't show the connected wallet");

    const confirmAndWait = async (what: string) => {
      await page.getByRole("button", { name: "Sign and send" }).click();
      const doneBtn = page.getByRole("button", { name: "Done" });
      const notDone = page.locator(".note[role=alert]").filter({ hasText: "Not done." });
      await Promise.race([doneBtn.waitFor({ timeout: 90_000 }), notDone.waitFor({ timeout: 90_000 })]);
      if (await notDone.count()) throw new Error(`${what}: ${await notDone.innerText()}`);
      await doneBtn.click();
    };

    // ---- 3. the blessing
    await page.getByRole("button", { name: "Receive your blessing" }).waitFor({ timeout: 180_000 });
    await page.getByRole("button", { name: "Receive your blessing" }).click();
    await confirmAndWait("the blessing");
    const record = await conn.getAccountInfo(PublicKey.findProgramAddressSync([Buffer.from("blessing"), me.publicKey.toBuffer()], p.mining.programId)[0]);
    if (record && asked.length === 1 && asked[0].chain === "solana:devnet") ok("blessed through the page: the wallet was asked once (for devnet) and the chain has the blessing record");
    else fail(`the blessing: record ${!!record}, the wallet asked ${JSON.stringify(asked)}`);

    // ---- 4. send SOL: declined in the wallet, then approved
    const to = Keypair.generate().publicKey;
    await navButton.click();
    await page.getByRole("button", { name: "Send SOL" }).click();
    await page.getByLabel("Address to send SOL to").fill(to.toBase58());
    await page.getByLabel("SOL to send").fill("0.25");
    await page.getByRole("button", { name: "Review the send" }).click();
    decline = true;
    await page.getByRole("button", { name: "Sign and send" }).click();
    await page.locator(".note[role=alert]").filter({ hasText: "You declined it in your wallet" }).waitFor({ timeout: 20_000 });
    if ((await conn.getBalance(to)) === 0) ok("declined in the wallet: the page says so, and nothing was sent");
    else fail("declined in the wallet, but SOL arrived");
    decline = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("button", { name: "Done" }).waitFor({ timeout: 90_000 });
    await page.getByRole("button", { name: "Done" }).click();
    if ((await conn.getBalance(to, "confirmed")) === 0.25 * LAMPORTS_PER_SOL) ok("then approved: 0.25 SOL arrived"); else fail(`the send: ${await conn.getBalance(to)} lamports arrived`);
    await page.keyboard.press("Escape");

    // ---- 5. buy ZIRAN once the pool opens
    await page.goto(`${BASE}/#/swap`);
    for (let i = 0; i < 120; i++) {
      const pool: any = await p.amm.account.pool.fetchNullable(a.pool(new PublicKey("So11111111111111111111111111111111111111112"))).catch(() => null);
      if (pool?.open) break;
      await sleep(3000);
    }
    await page.locator("#pay").fill("0.05");
    await page.getByRole("button", { name: "Buy ZIRAN" }).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Buy ZIRAN" }).click();
    await confirmAndWait("the swap");
    const ziran = await conn.getTokenAccountBalance(PublicKey.findProgramAddressSync([me.publicKey.toBuffer(), new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").toBuffer(), a.ziranMint.toBuffer()], new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"))[0], "confirmed").catch(() => null);
    if (ziran && Number(ziran.value.amount) > 0) ok(`bought ZIRAN through the page: the wallet holds ${ziran.value.uiAmountString}`); else fail("the swap: no ZIRAN arrived");

    // ---- 6. a proposal, and a vote
    await page.goto(`${BASE}/#/governance`);
    await page.getByRole("tab", { name: /^Proposals/ }).click();
    await page.getByRole("button", { name: "Create a proposal" }).first().click();
    await page.locator("#pval").fill("0.35");
    await page.getByRole("button", { name: "Continue" }).click();
    await confirmAndWait("the proposal");
    await page.getByRole("button", { name: "Vote for" }).first().waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Vote for" }).first().click();
    await confirmAndWait("the vote");
    const proposals: any[] = await p.governance.account.proposal.all();
    const mine = proposals.find((x) => x.account.proposer?.toBase58?.() === me.publicKey.toBase58());
    const votes = mine ? Number(mine.account.votesFor ?? mine.account.forWeight ?? 0) : 0;
    if (mine && votes > 0) ok(`proposed (swap fee to 0.35%) and voted for it through the page: ${votes} weight for`);
    else fail(`the proposal and vote: ${mine ? JSON.stringify(mine.account) : "no proposal by this wallet"}`);
    if (asked.every((x) => x.chain === "solana:devnet")) ok(`every request to the wallet named devnet (${asked.length} in all)`); else fail(`the wallet was asked for ${JSON.stringify(asked.map((x) => x.chain))}`);
    if (pageErrors.length) fail(`the page had errors: ${pageErrors.slice(0, 3).join("; ")}`);

    // ---- 7. what the site's own reading costs, with one page open on Home
    await page.goto(`${BASE}/#/`);
    const before: any = await (await fetch(`${BASE}/api/site`)).json();
    log(`measuring the site's own reading for ${QUIET_MINUTES} minutes with one page open`);
    await sleep(QUIET_MINUTES * 60_000);
    const after: any = await (await fetch(`${BASE}/api/site`)).json();
    const perHour = ((after.credits - before.credits) / QUIET_MINUTES) * 60;
    const searchesPerHour = ((after.searches - before.searches) / QUIET_MINUTES) * 60;
    const byMethod: Record<string, number> = {};
    for (const [m, n] of Object.entries(after.byMethod as Record<string, number>)) byMethod[m] = n - (before.byMethod[m] ?? 0);
    const byPart: Record<string, number> = {};
    for (const [m, n] of Object.entries(after.byPart as Record<string, number>)) byPart[m] = Math.round((((n as number) - (before.byPart[m] ?? 0)) / QUIET_MINUTES) * 60);
    const cost = { byPartPerHour: byPart, minutes: QUIET_MINUTES, creditsPerHour: Math.round(perHour), creditsPerMonth: Math.round(perHour * 24 * 30), searchesPerHour: Math.round(searchesPerHour), byMethod };
    if (after.slow) ok(`the site reads slowly on devnet: ${cost.creditsPerHour} credits an hour with one page open (about ${cost.creditsPerMonth.toLocaleString("en-US")} a month)`);
    else fail("the site isn't in its slow (public network) mode");

    failures.push(...daemonLogProblems([...keeperNames(), INDEXER_NAME]));
    const report = { result: failures.length === 0 ? "PASS" : "FAIL", failures, done, siteCost: cost, minutes: Math.round((Date.now() - started) / 6000) / 10 };
    fs.writeFileSync(path.join(homeDir(), "e2e-wallet-report.json"), JSON.stringify(report, null, 2));
    log(`${report.result}${failures.length ? ": " + failures.join("; ") : ""}`);
    return failures.length === 0;
  } catch (e: any) {
    log(`FAIL: ${e?.message ?? e}`);
    if (shown) {
      try {
        await shown.screenshot({ path: path.join(homeDir(), "e2e-wallet-failed.png"), fullPage: true });
        log(`the page showed (${shown.url()}): ${(await shown.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 1500)}`);
      } catch { /* the page is gone */ }
    }
    return false;
  } finally {
    try { await browser?.close(); } catch { /* gone */ }
    await stopAll(kids);
  }
}

main().then((good) => process.exit(good ? 0 : 1));
