// End-to-end check of the simulator (step 5f-ii-a) on test timing (60-second windows):
// a fresh local chain, the 7 keepers and the indexer, and the simulator running the
// "quick" scenario with a fixed seed (every user type present from the start). After
// 8 settled windows it checks, against the chain:
//   - every user type arrived and did its thing: blessings, mining attempts,
//     accelerations, swaps, the whale's liquidity, a proposal and votes;
//   - for every settled window: the users the simulator saw paid, and the users who
//     transacted in it (by landing slot, the protocol's rule), are exactly the window's
//     participants; and the confirmed facts are exactly the users' transactions in it
//     (only simulated users bless on this chain) - nothing missed, nothing extra;
//   - the simulator's own user-level checks found nothing, no keeper's watcher raised
//     an alarm, and the protocol isn't paused.
// Writes $TAO_HOME/e2e-sim-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-sim.sh

import { ChildProcess, spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import { chainClock, connect, homeDir, keyFile, keysDir, loadKeypair, pdas } from "../src/chain";
import { daemonLogProblems, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";
import { timingFor } from "../src/timing";

const SEED = 2026; // with this seed the first 30 users include all 8 types
const WINDOWS = 8;
const TIMEOUT_MS = 25 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-sim] ${s}`);

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.TAO_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const failures: string[] = [];
  const started = Date.now();

  const indexer = launchIndexer(INDEXER_NAME, 8765, true);
  const keepers = launchKeepers(keeperNames(), true);
  const simLog = fs.openSync(path.join(homeDir(), "sim.log"), "w");
  const sim: ChildProcess = spawn(
    process.execPath,
    ["-r", "ts-node/register/transpile-only", path.join(__dirname, "..", "..", "sim", "src", "sim.ts"), "--scenario", "quick", "--seed", String(SEED)],
    { env: { ...process.env, NODE_OPTIONS: "--no-deprecation" }, stdio: ["ignore", simLog, simLog] }
  );
  log(`simulator started (scenario "quick", seed ${SEED}); waiting for ${WINDOWS} settled windows`);
  try {
    for (;;) {
      const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
      if (Number(cfg.windowsSettled) >= WINDOWS) break;
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out");
      if (sim.exitCode !== null) throw new Error(`the simulator exited (code ${sim.exitCode}) - see ${path.join(homeDir(), "sim.log")}`);
      await sleep(5000);
    }
    await sleep(8000); // let the simulator see the last payouts

    const st = JSON.parse(fs.readFileSync(path.join(homeDir(), "sim", "status.json"), "utf8"));
    const db = new Database(path.join(homeDir(), "sim", "sim.sqlite"), { readonly: true });
    const q = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as any[];

    // Every type arrived and acted.
    const types = Object.keys(st.byType);
    if (types.length !== 8) failures.push(`only ${types.length} user types arrived: ${types.join(", ")}`);
    const c = st.counts;
    for (const [k, min] of [["blessings", 20], ["attemptsOk", 100], ["accelerations", 1], ["swaps", 3], ["liquidity", 1], ["proposals", 1], ["votes", 1]] as const) {
      if (c[k] < min) failures.push(`only ${c[k]} ${k} (expected at least ${min})`);
    }
    if (st.violations !== 0) failures.push(`the simulator's user-level checks found ${st.violations} problem(s): ${JSON.stringify(q("SELECT rule, detail FROM violations"))}`);
    if (c.late > c.attemptsSent * 0.05) failures.push(`${c.late} attempts were too late for their window (over 5%)`);

    // Window by window: the users paid are exactly the participants; facts cover the attempts.
    const rows: any[] = [];
    for (let i = 0; i < WINDOWS; i++) {
      const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
      const paid = q("SELECT COUNT(DISTINCT user) n FROM income WHERE window = ?", i)[0].n;
      // By the protocol's own rule, counted from each transaction's landing slot.
      const counted = q("SELECT COALESCE(SUM(counted), 0) n, COUNT(*) users FROM window_tx WHERE window = ?", i)[0];
      rows.push({ window: i, participants: w.participants, activeUsers: counted.users, paidUsers: paid, facts: w.factsConfirmed, usersTxs: counted.n, hashWinners: w.hashWinners });
      if (paid !== w.participants) failures.push(`window ${i}: ${w.participants} participants on-chain, the simulator saw ${paid} users paid`);
      if (counted.users !== w.participants) failures.push(`window ${i}: ${w.participants} participants on-chain, ${counted.users} users transacted in it`);
      // Only simulated users bless on this chain, so every fact is one of theirs - and every one of theirs a fact.
      if (w.factsConfirmed !== counted.n) failures.push(`window ${i}: ${counted.n} user transactions landed in it, ${w.factsConfirmed} facts confirmed`);
    }
    console.table(rows);
    if (!rows.some((r) => r.participants > 0)) failures.push("no window had participants");

    // The keepers saw nothing wrong; nothing paused.
    for (const n of keeperNames()) {
      const f = path.join(homeDir(), "status", `${n}.json`);
      if (fs.existsSync(f) && !JSON.parse(fs.readFileSync(f, "utf8")).ok) failures.push(`${n}'s watcher raised an alarm`);
    }
    // Every keeper and the indexer still heartbeating at the end, after more than 54
    // periods (5f-ii-a hotfix: the daemons' check once stopped after 54 in a row).
    const cfgEnd: any = await p.mining.account.protocolConfig.fetch(a.config);
    const periodSecs = timingFor(cfgEnd.windowDurationSecs.toNumber()).heartbeatPeriodSecs;
    const current = Math.floor((await chainClock(conn)).now / periodSecs);
    const heartbeats: any[] = [];
    for (const n of keeperNames()) {
      const op: any = await p.keeper.account.keeperOperator.fetch(a.keeperOperator(keyFile(keysDir(), n).publicKey));
      heartbeats.push({ name: n, registered: current - op.registeredPeriod.toNumber(), lastAgo: current - op.lastHeartbeatPeriod.toNumber() });
    }
    const idx: any = await p.indexer.account.indexerOperator.fetch(a.indexerOperator(keyFile(keysDir(), INDEXER_NAME).publicKey));
    heartbeats.push({ name: INDEXER_NAME, registered: current - idx.registeredPeriod.toNumber(), lastAgo: current - idx.lastHeartbeatPeriod.toNumber() });
    for (const h of heartbeats) {
      if (h.lastAgo > 1) failures.push(`${h.name}'s last heartbeat was ${h.lastAgo} periods ago`);
    }
    const periodsRun = Math.min(...heartbeats.map((h) => h.registered));
    if (periodsRun <= 54) failures.push(`the run lasted only ${periodsRun} heartbeat periods - it must pass 54 to check heartbeats keep going`);
    log(`heartbeats: every operator's latest is at most ${Math.max(...heartbeats.map((h) => h.lastAgo))} period(s) old, after ${periodsRun} periods`);
    failures.push(...daemonLogProblems([...keeperNames(), INDEXER_NAME]));
    if ((await p.mining.account.protocolConfig.fetch(a.config)).paused) failures.push("the protocol is paused");
    [...keepers, indexer].forEach((ch, k) => {
      if (ch.exitCode !== null) failures.push(`daemon ${k} exited`);
    });

    const report = {
      result: failures.length === 0 ? "PASS" : "FAIL", failures, minutes: Math.round((Date.now() - started) / 6000) / 10,
      seed: SEED, users: st.users, byType: st.byType, counts: c, windows: rows,
    };
    fs.writeFileSync(path.join(homeDir(), "e2e-sim-report.json"), JSON.stringify(report, null, 2));
    log(`users ${st.users}; ${c.blessings} blessings, ${c.attemptsOk}/${c.attemptsSent} attempts ok (${c.late} too late, skipped), ${c.accelerations} accelerations, ${c.swaps} swaps, ${c.liquidity} liquidity, ${c.proposals} proposals, ${c.votes} votes, ${c.refused} refused`);
    log(`${report.result}${failures.length ? ": " + failures.slice(0, 8).join("; ") : ""}`);
    db.close();
    return failures.length === 0;
  } catch (e: any) {
    log(`FAIL: ${e?.message ?? e}`);
    return false;
  } finally {
    sim.kill("SIGTERM");
    await stopAll([...keepers, indexer]);
  }
}

main().then((ok) => process.exit(ok ? 0 : 1));
