// End-to-end check of the stress run's mechanics (step 5f-ii-b) on test timing: a fresh
// local chain, the 7 keepers and the indexer, and a small stress run ("stress-quick":
// 20 new users a window up to 60, the load x1.5 each window, at most 4 mining windows).
// It waits for the run to stop itself, then checks:
//   - it stopped by its own rule and wrote its summary;
//   - users arrived by the window (20 at a time) and the load stepped up;
//   - every window's row matches the chain: the users' counted transactions and the
//     facts the chain confirmed (in windows counted one wallet at a time - every window
//     since 74A - the attempts confirmed in tallies, never more than were sent);
//   - the measurements are there: the indexer's lag, the keepers' fee spend, the machine;
//   - after stopping, the users stay stopped;
//   - no check other than the fact check (5) failed, no daemon logged a failed check,
//     nothing paused.
// On test timing the keepers have only ~6 s after a close to vote, so misses here say
// nothing about capacity - the real stress run is at 10x on the tower.
// Writes $ZIRAN_HOME/e2e-stress-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-stress.sh

import { ChildProcess, spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import { connect, homeDir, loadKeypair, pdas } from "../src/chain";
import { daemonLogProblems, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const SEED = 77;
const TIMEOUT_MS = 30 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-stress] ${s}`);

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { programs: p } = connect(payer);
  const a = pdas(p);
  const failures: string[] = [];
  const started = Date.now();
  const dir = path.join(homeDir(), "sim");

  const indexer = launchIndexer(INDEXER_NAME, 8765, true);
  const keepers = launchKeepers(keeperNames(), true);
  const simLog = fs.openSync(path.join(homeDir(), "sim.log"), "w");
  const sim: ChildProcess = spawn(
    process.execPath,
    ["-r", "ts-node/register/transpile-only", path.join(__dirname, "..", "..", "sim", "src", "sim.ts"), "--scenario", "stress-quick", "--seed", String(SEED)],
    { env: { ...process.env, NODE_OPTIONS: "--no-deprecation" }, stdio: ["ignore", simLog, simLog] }
  );
  log(`stress-quick started (seed ${SEED}); waiting for it to stop itself`);
  const summaryFile = path.join(dir, "stress-summary.json");
  try {
    while (!fs.existsSync(summaryFile)) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out - the run never stopped itself");
      if (sim.exitCode !== null) throw new Error(`the simulator exited (code ${sim.exitCode}) - see ${path.join(homeDir(), "sim.log")}`);
      await sleep(5000);
    }
    const summary = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
    const db = new Database(path.join(dir, "sim.sqlite"), { readonly: true });
    const q = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as any[];
    const txCount = () => q("SELECT COUNT(*) n FROM txs")[0].n;
    const txsAtStop = txCount();

    // It stopped by its own rule, with a summary.
    if (!/windows/.test(summary.stoppedBecause ?? "")) failures.push(`unexpected stop reason: ${summary.stoppedBecause}`);
    const rows: any[] = summary.windows;
    const mined = rows.filter((r) => r.counted > 0);
    if (mined.length < 2) failures.push(`only ${mined.length} windows with mining`);

    // Arrivals by the window and the stepping load.
    const plans = q("SELECT window, users, load FROM window_plan ORDER BY window");
    plans.forEach((pl, k) => {
      const expected = Math.min(60, 20 * (k + 1));
      if (pl.users !== expected) failures.push(`window ${pl.window}: ${pl.users} users around, expected ${expected}`);
      if (k > 0 && plans[k - 1].load > 1 && Math.abs(pl.load / plans[k - 1].load - 1.5) > 1e-6) failures.push(`window ${pl.window}: load x${pl.load} didn't step up by 1.5`);
    });
    if (!plans.some((pl) => pl.load > 1)) failures.push("the load never stepped up");

    // Every row matches the chain, and the measurements are there.
    for (const r of rows) {
      const w: any = await p.mining.account.miningWindow.fetch(a.window(r.window));
      const counted = q("SELECT COALESCE(SUM(counted), 0) n FROM window_tx WHERE window = ?", r.window)[0].n;
      // 74B: a window counted one wallet at a time keeps no attempt total of its own (70A) - the
      // row's figure is the simulator's reading of the confirmed tallies while they stood, so it
      // can only be held to what the users sent (misses are allowed here; e2e-sim checks every
      // wallet exactly).
      if (w.tallies) {
        if (r.confirmed > r.counted || (r.counted > 0 && !(r.confirmed > 0))) failures.push(`window ${r.window}: row says ${r.confirmed} confirmed in tallies, of ${r.counted} counted`);
      } else if (r.confirmed !== w.factsConfirmed) failures.push(`window ${r.window}: row says ${r.confirmed} confirmed, the chain ${w.factsConfirmed}`);
      if (r.counted !== counted) failures.push(`window ${r.window}: row says ${r.counted} counted, the users' records ${counted}`);
      if (r.counted > 0 && (r.lag_p50 === null || r.lag_max === null)) failures.push(`window ${r.window}: no indexer lag measured`);
      if (r.load1 === null || r.mem_mb === null) failures.push(`window ${r.window}: no machine measurements`);
    }
    if (!rows.slice(1).some((r) => r.keeper_sol !== null && r.keeper_sol > 0)) failures.push("the keepers' fee spend was never measured");

    // After stopping, the users stay stopped.
    await sleep(60_000);
    if (txCount() !== txsAtStop) failures.push(`the users kept going after the run stopped (${txCount() - txsAtStop} more transactions)`);

    // Nothing else broke.
    const other = q("SELECT rule, detail FROM violations WHERE rule != 5");
    if (other.length) failures.push(`the simulator's other checks found problems: ${JSON.stringify(other)}`);
    failures.push(...daemonLogProblems([...keeperNames(), INDEXER_NAME]));
    if ((await p.mining.account.protocolConfig.fetch(a.config)).paused) failures.push("the protocol is paused");
    [...keepers, indexer].forEach((ch, k) => {
      if (ch.exitCode !== null) failures.push(`daemon ${k} exited`);
    });

    console.table(rows.map((r) => ({ window: r.window, users: r.users, planned: r.planned, counted: r.counted, confirmed: r.confirmed, lagP50: r.lag_p50?.toFixed(1), lagMax: r.lag_max?.toFixed(1), marginS: r.margin_secs?.toFixed(0), keeperSol: r.keeper_sol?.toFixed(4), load1: r.load1?.toFixed(1) })));
    const report = { result: failures.length === 0 ? "PASS" : "FAIL", failures, minutes: Math.round((Date.now() - started) / 6000) / 10, seed: SEED, stoppedBecause: summary.stoppedBecause, ceiling: summary.ceiling, windows: rows };
    fs.writeFileSync(path.join(homeDir(), "e2e-stress-report.json"), JSON.stringify(report, null, 2));
    log(`stopped because: ${summary.stoppedBecause}; busiest clean window ${summary.ceiling} transactions`);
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
