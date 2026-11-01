// The attempt cap end to end (49A; dev 2026-10-16) on test timing: a fresh local chain, the
// 7 keepers and the indexer, and the simulator running "cap-quick" - one bot sending about
// 60 transactions a window. After 5 settled windows it checks, against the chain:
//   - in every window where the bot landed more than 50, exactly 50 counted, and the
//     window's confirmed facts are exactly the counted transactions - nothing missed;
//   - the simulator's own checks found nothing; the summary gives the transactions past the cap;
//   - normally the daemons stop at 50 themselves (the indexer reports no more than 50 of the
//     bot's a window); with ZIRAN_TEST_IGNORE_CAP=1 they report and vote past it - the indexer
//     reports more than 50 - and the chain alone holds the count to 50.
// 74B (dev 2026-11-01): the chain counts one wallet at a time from its first window (74A), so
// "confirmed" is each window's confirmed tallies as the simulator read them (its check 5),
// and "the indexer stops at 50" is its signed list for the bot holding 50 (it may still
// list a few past 50 as candidates, to settle a tie at the 50th's slot).
// Writes $ZIRAN_HOME/e2e-cap-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-cap.sh
//   ZIRAN_TEST_IGNORE_CAP=1 daemons/scripts/e2e-cap.sh

import { ChildProcess, spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import { MAX_ATTEMPTS_PER_WINDOW, TEST_IGNORE_CAP, connect, dataDir, homeDir, loadKeypair, pdas } from "../src/chain";
import { daemonLogProblems, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const WINDOWS = 5;
const TIMEOUT_MS = 20 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-cap] ${s}`);

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { programs: p } = connect(payer);
  const a = pdas(p);
  const failures: string[] = [];
  const started = Date.now();
  const indexer = launchIndexer(INDEXER_NAME, 8765, true);
  const keepers = launchKeepers(keeperNames(), true);
  const simLog = fs.openSync(path.join(homeDir(), "sim.log"), "w");
  const sim: ChildProcess = spawn(
    process.execPath,
    ["-r", "ts-node/register/transpile-only", path.join(__dirname, "..", "..", "sim", "src", "sim.ts"), "--scenario", "cap-quick", "--seed", "1"],
    { env: { ...process.env, NODE_OPTIONS: "--no-deprecation" }, stdio: ["ignore", simLog, simLog] }
  );
  log(`simulator started (scenario "cap-quick")${TEST_IGNORE_CAP ? " - the daemons are told to ignore the cap (ZIRAN_TEST_IGNORE_CAP=1)" : ""}; waiting for ${WINDOWS} settled windows`);
  try {
    for (;;) {
      const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
      if (Number(cfg.windowsSettled) >= WINDOWS) break;
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out");
      if (sim.exitCode !== null) throw new Error(`the simulator exited (code ${sim.exitCode}) - see ${path.join(homeDir(), "sim.log")}`);
      await sleep(5000);
    }
    await sleep(8000);
    sim.kill("SIGTERM");
    for (let k = 0; k < 120 && sim.exitCode === null; k++) await sleep(500);

    const st = JSON.parse(fs.readFileSync(path.join(homeDir(), "sim", "status.json"), "utf8"));
    const db = new Database(path.join(homeDir(), "sim", "sim.sqlite"), { readonly: true });
    const q = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as any[];
    const bot = q("SELECT id, pubkey FROM users WHERE type = 'bot'")[0];
    if (!bot) throw new Error("no bot arrived");
    const ix = new Database(path.join(dataDir(), `${INDEXER_NAME}.sqlite`), { readonly: true });
    let over = 0;
    const lines: string[] = [];
    for (let i = 0; i < WINDOWS; i++) {
      const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
      const counted = q("SELECT COALESCE(SUM(counted), 0) n FROM window_tx WHERE window = ?", i)[0].n;
      const confirmed = w.tallies ? Number(q("SELECT confirmed FROM window_stats WHERE window = ?", i)[0]?.confirmed ?? -1) : Number(w.factsConfirmed);
      if (confirmed !== counted) failures.push(`window ${i}: ${counted} transactions count, ${confirmed} ${w.tallies ? "attempts confirmed in its tallies" : "facts confirmed"}`);
      const mine = q("SELECT counted, over_cap FROM window_tx WHERE window = ? AND user = ?", i, bot.id)[0];
      const candidates = (ix.prepare("SELECT COUNT(*) n FROM candidates WHERE wallet = ? AND window = ?").get(bot.pubkey, i) as any).n;
      const listed = (ix.prepare("SELECT attempts FROM tallies WHERE wallet = ? AND window = ?").get(bot.pubkey, i) as any)?.attempts ?? 0;
      // Per transaction, what it reported; per wallet, its signed list (unless told to ignore the cap).
      const reported = w.tallies && !TEST_IGNORE_CAP ? listed : candidates;
      if (!mine) continue;
      lines.push(`window ${i}: landed ${mine.counted + mine.over_cap}, counted ${mine.counted}, indexer ${w.tallies ? `listed ${listed} (${candidates} seen)` : `reported ${reported}`}, confirmed ${confirmed}`);
      if (mine.over_cap > 0) {
        over++;
        if (mine.counted !== MAX_ATTEMPTS_PER_WINDOW) failures.push(`window ${i}: the bot landed ${mine.counted + mine.over_cap}; ${mine.counted} counted (expected 50)`);
        if (!TEST_IGNORE_CAP && reported > MAX_ATTEMPTS_PER_WINDOW) failures.push(`window ${i}: the indexer reported ${reported} of the bot's (it stops at 50)`);
        if (TEST_IGNORE_CAP && !(reported > MAX_ATTEMPTS_PER_WINDOW)) failures.push(`window ${i}: told to ignore the cap, the indexer reported only ${reported} - the chain's own rule wasn't put to the test`);
      }
    }
    if (over < 3) failures.push(`the bot went past the cap in only ${over} window(s)`);
    if (st.violations !== 0) failures.push(`the simulator's checks found ${st.violations} problem(s): ${JSON.stringify(q("SELECT rule, substr(detail, 1, 300) d FROM violations"))}`);
    if (!(st.bots?.overCap > 0) || st.bots?.cap !== 50) failures.push(`the summary's cap: ${JSON.stringify({ cap: st.bots?.cap, overCap: st.bots?.overCap })}`);
    failures.push(...daemonLogProblems([...keeperNames(), INDEXER_NAME]));
    for (const l of lines) log(l);
    const report = { result: failures.length === 0 ? "PASS" : "FAIL", ignoreCap: TEST_IGNORE_CAP, failures, windows: lines, minutes: Math.round((Date.now() - started) / 6000) / 10 };
    fs.writeFileSync(path.join(homeDir(), "e2e-cap-report.json"), JSON.stringify(report, null, 2));
    log(`the cap (49A${TEST_IGNORE_CAP ? ", held by the chain alone" : ", the daemons stopping at 50"}): ${over} window(s) where the bot went past 50, exactly 50 counted and confirmed in each; ${st.bots?.overCap} past the cap in all`);
    log(`${report.result}${failures.length ? ": " + failures.slice(0, 8).join("; ") : ""}`);
    db.close();
    ix.close();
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
