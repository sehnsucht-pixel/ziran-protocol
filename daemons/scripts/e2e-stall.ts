// End-to-end check of the stall alarm (decision JJJJJJJJ), replaying what happened on
// the tower's stress run (2026-09-30): the keepers ran out of SOL, window 5 sat
// "closing" for nine hours, and every watcher still said "all clear".
//
//   1. local setup; 7 keeper daemons; windows run normally for 2 settled windows - no
//      stall alert;
//   2. every keeper's signing key is drained of SOL (as the record deposits did);
//   3. the open window must pass its closing time and stay open, and every keeper must
//      send a high-priority "protocol stalled" phone alert naming that window - while
//      nobody signals a pause (a stall is not a safety breach);
//   4. the keepers are refilled (as the dev did on the tower), and windows must close
//      and settle again.
//   Writes $ZIRAN_HOME/e2e-stall-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-stall.sh

import { LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import * as fs from "fs";
import * as http from "http";
import * as os from "os";
import * as path from "path";
import { chainClock, connect, errorCode, homeDir, keyFile, keysDir, loadKeypair, pdas } from "../src/chain";
import { launchKeepers, stopAll } from "./launch-keepers";
import { keeperNames, setup } from "./localnet-setup";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-stall] ${s}`);

async function main() {
  // A stand-in for the ntfy phone-alert service (5e): records every alert the keepers send.
  const alerts: { at: number; title: string; priority: string; body: string }[] = [];
  const receiver = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      alerts.push({ at: Date.now(), title: String(req.headers["title"]), priority: String(req.headers["priority"]), body });
      res.end("ok");
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  process.env.ZIRAN_ALERT_URL = `http://127.0.0.1:${(receiver.address() as any).port}/e2e`; // inherited by the keepers
  await setup((s) => log(`setup: ${s}`));
  // (No indexer daemon runs in this scenario, so none records an address: keepers read nothing.)
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const cfg = () => p.mining.account.protocolConfig.fetch(a.config) as Promise<any>;
  const names = keeperNames();
  const keys = names.map((n) => keyFile(keysDir(), n));
  const failures: string[] = [];
  const started = Date.now();
  const stallAlerts = () => alerts.filter((x) => x.title === "Ziran Protocol: protocol stalled");

  const children = launchKeepers(names, true);
  try {
    // 1. Normal running: two windows settle, no stall alert.
    let c = await cfg();
    const t1 = Date.now();
    while (Number((c = await cfg()).windowsSettled) < 2 && Date.now() - t1 < 6 * 60_000) await sleep(2000);
    if (Number(c.windowsSettled) < 2) throw new Error(`only ${c.windowsSettled} windows settled while running normally`);
    log(`running normally: ${c.windowsSettled} windows settled, ${stallAlerts().length} stall alerts`);
    if (stallAlerts().length > 0) failures.push(`stall alert while running normally: ${stallAlerts()[0].body}`);

    // 2. Drain every keeper. A keeper spending at the same moment makes a transfer of
    //    "all but the fee" fail, so keep going until every one is empty (or give up).
    const drain = async () => {
      for (const k of keys) {
        const bal = await conn.getBalance(k.publicKey, "confirmed");
        if (bal <= 10_000) continue;
        try {
          await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: k.publicKey, toPubkey: payer.publicKey, lamports: bal - 5_000 })), [k], { commitment: "confirmed" });
        } catch {
          /* raced the keeper's own transaction - the next pass gets it */
        }
      }
    };
    let left: number[] = [];
    for (let pass = 0; pass < 10; pass++) {
      await drain();
      await sleep(1500);
      left = await Promise.all(keys.map((k) => conn.getBalance(k.publicKey, "confirmed")));
      if (left.every((x) => x <= 10_000)) break;
    }
    log(`drained the keepers: ${left.map((x) => x / LAMPORTS_PER_SOL).join(", ")} SOL left`);
    if (!left.every((x) => x <= 10_000)) throw new Error(`couldn't drain every keeper: ${left.join(", ")} lamports left`);
    const closedBefore = (c = await cfg()).windowOpen ? Number(c.nextWindowIndex) - 1 : Number(c.nextWindowIndex);
    const pauseSignalsBefore = Number(c.pauseSignals);

    // 3. The clock stops; every keeper alerts; nobody signals a pause.
    const t3 = Date.now();
    const alertedKeepers = () => new Set(stallAlerts().filter((x) => x.at >= t3).map((x) => x.body.match(/^\[([^\]]+)\]/)?.[1]));
    while (alertedKeepers().size < names.length && Date.now() - t3 < 4 * 60_000) await sleep(2000);
    c = await cfg();
    const closedNow = c.windowOpen ? Number(c.nextWindowIndex) - 1 : Number(c.nextWindowIndex);
    if (closedNow > closedBefore + 1) failures.push(`windows kept closing with the keepers drained (${closedBefore} -> ${closedNow})`);
    const who = alertedKeepers();
    if (who.size < names.length) failures.push(`only ${who.size} of ${names.length} keepers sent a stall alert (${[...who].join(", ")})`);
    const first = stallAlerts().find((x) => x.at >= t3);
    if (first && first.priority !== "high") failures.push(`stall alert priority ${first.priority}, expected high`);
    if (first) log(`stall alert (${(first.at - t3) / 1000} s after draining): ${first.body}`);
    if (Number(c.pauseSignals) !== pauseSignalsBefore || c.paused) failures.push(`a stall made keepers signal a pause (signals ${pauseSignalsBefore} -> ${c.pauseSignals}, paused ${c.paused})`);
    if (alerts.some((x) => x.title === "Ziran Protocol: PAUSE signalled")) failures.push("a keeper sent a PAUSE alert for a stall");

    // 4. Refill (as on the tower): the clock runs again.
    for (const k of keys) await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
    const settledAtRefill = Number(c.windowsSettled);
    log(`refilled every keeper with 5 SOL; waiting for the clock to run again (${settledAtRefill} settled)`);
    const t4 = Date.now();
    while (Number((c = await cfg()).windowsSettled) < settledAtRefill + 2 && Date.now() - t4 < 5 * 60_000) await sleep(2000);
    if (Number(c.windowsSettled) < settledAtRefill + 2) failures.push(`after the refill only ${Number(c.windowsSettled) - settledAtRefill} more window(s) settled in 5 minutes`);
    else log(`recovered: ${Number(c.windowsSettled) - settledAtRefill} more windows settled ${(Date.now() - t4) / 1000} s after the refill`);
    children.forEach((ch, k) => {
      if (ch.exitCode !== null) failures.push(`${names[k]} exited`);
    });

    const report = {
      result: failures.length === 0 ? "PASS" : "FAIL", failures, minutes: Math.round((Date.now() - started) / 6000) / 10,
      alerts: alerts.map((x) => `${x.priority} ${x.title}: ${x.body}`),
    };
    fs.writeFileSync(path.join(homeDir(), "e2e-stall-report.json"), JSON.stringify(report, null, 2));
    log(`${report.result}${failures.length ? ": " + failures.join("; ") : ""}`);
    return failures.length === 0;
  } catch (e) {
    log(`FAIL: ${errorCode(e)}`);
    return false;
  } finally {
    await stopAll(children);
    receiver.close();
  }
}

main().then((ok) => process.exit(ok ? 0 : 1));
