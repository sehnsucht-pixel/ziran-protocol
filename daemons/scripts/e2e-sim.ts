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
//     an alarm, and the protocol isn't paused;
//   - 12L: a wallet the simulator doesn't run blesses, accelerates and keeps transacting
//     through the run (as the dev's practice wallets do on the tower). The protocol mines
//     it like anyone, and the simulator's checks 4 and 5 leave it out: no failed check;
//   - 12A: newcomers come in only while the line of users waiting to bless is short
//     enough (the "quick" scenario: a quarter of a window's slots), and all arrive.
// Writes $TAO_HOME/e2e-sim-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-sim.sh

import * as anchor from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { ChildProcess, spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, chainClock, connect, homeDir, keyFile, keysDir, loadKeypair, pdas } from "../src/chain";
import { daemonLogProblems, floatBooks, keeperSends, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";
import { timingFor } from "../src/timing";

const SEED = 2033; // with this seed the first 30 users include every type in the mix (the arbitrageur comes on top)
const WINDOWS = 8;
const TIMEOUT_MS = 25 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-sim] ${s}`);

const FEE_START = 30; // tao-amm's DEFAULT_FEE_BPS
/** Batch voting: the most keeper transactions per confirmed fact (7 one at a time). */
const SENDS_PER_FACT_LIMIT = 3;
/** With an arbitrageur, the two pools' dollar prices typically (the middle reading of the
 *  whole run) stay within this of each other. On test timing a window's rewards are sold
 *  into pools holding about 1 SOL, so single sales move a price 10% and more until the
 *  arbitrageur's next look; "typically" is what holds. */
const GAP_LIMIT = 0.03;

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

  // 12L: a wallet the simulator doesn't run. It blesses in the first window it sees open,
  // accelerates once, and sends a small transfer about every ten seconds while a window is open
  // (clear of the window's last 25 seconds, so a late one can't be a missed fact).
  const outsider = Keypair.generate();
  const out = { funded: false, blessedSlot: null as number | null, accelerated: false, txs: [] as number[], lastAt: 0 };
  const landedSlot = async (sig: string) => (await conn.getSignatureStatuses([sig])).value[0]?.slot ?? -1;
  const outsiderStep = async () => {
    try {
      const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
      if (!cfg.windowOpen) return;
      const i = cfg.nextWindowIndex.toNumber() - 1;
      const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
      if ((await chainClock(conn)).now > w.closesAt.toNumber() - 25) return;
      if (!out.funded) {
        await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: outsider.publicKey, lamports: 2 * LAMPORTS_PER_SOL })), [payer], { commitment: "confirmed" });
        out.funded = true;
      }
      const send = async (ix: any) => landedSlot(await sendAndConfirmTransaction(conn, new Transaction().add(ix), [outsider], { commitment: "confirmed" }));
      if (out.blessedSlot === null) {
        out.blessedSlot = await send(await p.mining.methods.blessWallet().accounts({
          wallet: outsider.publicKey, config: a.config, window: a.window(i), blessingRecord: a.blessing(outsider.publicKey),
          pendingSol: a.pendingSol, taoMint: a.taoMint, walletTao: a.taoAccountOf(outsider.publicKey),
          tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID, systemProgram: SystemProgram.programId,
        }).instruction());
        log(`a wallet the simulator doesn't run (${outsider.publicKey.toBase58()}) blessed in window ${i}`);
        return;
      }
      if (!out.accelerated) {
        out.txs.push(await send(await p.mining.methods.accelerate().accounts({
          wallet: outsider.publicKey, config: a.config, blessingRecord: a.blessing(outsider.publicKey), pendingSol: a.pendingSol, systemProgram: SystemProgram.programId,
        }).instruction()));
        out.accelerated = true;
        return;
      }
      // One every ten seconds or so: enough to be mined in every window without adding much load.
      if (Date.now() - out.lastAt < 10_000) return;
      out.lastAt = Date.now();
      out.txs.push(await send(SystemProgram.transfer({ fromPubkey: outsider.publicKey, toPubkey: payer.publicKey, lamports: 1000 })));
    } catch (e: any) {
      log(`the outside wallet's step failed (it tries again): ${e?.message ?? e}`);
    }
  };

  try {
    for (;;) {
      const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
      if (Number(cfg.windowsSettled) >= WINDOWS) break;
      await outsiderStep();
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out");
      if (sim.exitCode !== null) throw new Error(`the simulator exited (code ${sim.exitCode}) - see ${path.join(homeDir(), "sim.log")}`);
      await sleep(5000);
    }
    await sleep(8000); // let the simulator see the last payouts
    // Stop the simulator before reading its results: it finishes what's in flight and writes
    // a last summary, so the summary and the database are read at the same point. (With an
    // arbitrageur trading every few seconds, a summary read mid-run was two trades behind.)
    sim.kill("SIGTERM");
    for (let k = 0; k < 120 && sim.exitCode === null; k++) await sleep(500);
    if (sim.exitCode === null) failures.push("the simulator didn't stop within a minute");

    const st = JSON.parse(fs.readFileSync(path.join(homeDir(), "sim", "status.json"), "utf8"));
    const db = new Database(path.join(homeDir(), "sim", "sim.sqlite"), { readonly: true });
    const q = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as any[];

    // Every type arrived and acted.
    const types = Object.keys(st.byType);
    if (types.length !== 10) failures.push(`only ${types.length} user types arrived: ${types.join(", ")}`);
    const c = st.counts;
    for (const [k, min] of [["blessings", 20], ["attemptsOk", 100], ["accelerations", 1], ["swaps", 3], ["liquidity", 1], ["proposals", 1], ["votes", 1]] as const) {
      if (c[k] < min) failures.push(`only ${c[k]} ${k} (expected at least ${min})`);
    }
    if (st.violations !== 0) failures.push(`the simulator's user-level checks found ${st.violations} problem(s): ${JSON.stringify(q("SELECT rule, detail FROM violations"))}`);
    if (c.late > c.attemptsSent * 0.05) failures.push(`${c.late} attempts were too late for their window (over 5%)`);

    // Trades by type (HHHHHHHH): every swap that landed is recorded with what moved, and the
    // summary by type adds up. Only the simulated users trade on this chain, so when the fee
    // didn't change during the run, the fees their recorded trades imply must equal the
    // TAO/SOL pool's fee totals on-chain, to the base unit.
    const trades = q("SELECT t.*, u.type type FROM trades t JOIN users u ON u.id = t.user");
    // A swap is one trade; an arbitrage round trip is one transaction and two trades.
    const swapTxs = q("SELECT COUNT(*) n FROM txs WHERE kind = 'swap'")[0].n;
    const arbTxs = q("SELECT COUNT(*) n FROM txs WHERE kind = 'arb'")[0].n;
    if (trades.length !== swapTxs + 2 * arbTxs) failures.push(`${swapTxs} swaps and ${arbTxs} arbitrage round trips landed but ${trades.length} trades were recorded`);
    const unknown = trades.filter((t) => t.sol === null || t.tao === null).length;
    if (unknown > 0) failures.push(`${unknown} trade(s) were recorded without their amounts (the swap's record couldn't be read in time)`);
    if (trades.some((t) => t.sol !== null && t.tao !== null && (!(BigInt(t.sol) > BigInt(0)) || !(BigInt(t.tao) > BigInt(0))))) failures.push("a trade was recorded with nothing moving");
    const byTypeSwaps = Object.values(st.trades ?? {}).reduce((x: number, b: any) => x + b.swaps, 0);
    if (byTypeSwaps !== trades.length) failures.push(`status.json lists ${byTypeSwaps} swaps by type, the database ${trades.length}`);
    const usdcMint = ((await p.treasury.account.treasury.fetch(a.treasury)) as any).usdcMint;
    const feeEnd = (await p.amm.account.ammConfig.fetch(a.ammConfig)).feeBps as number;
    if (feeEnd === FEE_START) {
      const feeOf = (x: bigint) => (x * BigInt(feeEnd) + BigInt(9_999)) / BigInt(10_000); // rounded up, as the AMM does
      for (const [name, key, mint] of [["TAO/SOL", "sol", NATIVE_MINT], ["TAO/USDC", "usdc", usdcMint]] as const) {
        const pool: any = await p.amm.account.pool.fetch(a.pool(mint));
        const mine = trades.filter((t) => t.pool === key);
        const quoteFees = mine.filter((t) => !t.sell && t.sol !== null).reduce((x, t) => x + feeOf(BigInt(t.sol)), BigInt(0));
        const taoFees = mine.filter((t) => t.sell && t.tao !== null).reduce((x, t) => x + feeOf(BigInt(t.tao)), BigInt(0));
        if (quoteFees !== BigInt(pool.quoteFeesTotal.toString()) || taoFees !== BigInt(pool.taoFeesTotal.toString()))
          failures.push(`${name}: the recorded trades imply fees ${quoteFees} quote units + ${taoFees} TAO units; the pool charged ${pool.quoteFeesTotal} + ${pool.taoFeesTotal}`);
        else log(`${name}: ${mine.length} trades recorded; their fees match the pool's on-chain totals exactly`);
      }
      log(`trades by type: ${JSON.stringify(st.trades)}`);
    } else {
      log(`trades: ${trades.length} recorded; the fee changed during the run (${FEE_START} -> ${feeEnd} bps), so the exact fee match is skipped (the main check covers a fee change)`);
    }

    // Realistic users (piece 3, WWWWWWWW):
    // - both pools see buys and sells;
    for (const key of ["sol", "usdc"]) {
      for (const sell of [0, 1]) {
        if (!trades.some((t) => t.pool === key && t.sell === sell)) failures.push(`nobody ${sell ? "sold" : "bought"} in TAO/${key.toUpperCase()}`);
      }
    }
    // - miners sell rewards by their habit: the sellers sold, and nobody who holds did;
    const sold = new Set(trades.filter((t) => t.sell).map((t) => t.user));
    const miners = q("SELECT id, type, sell_share FROM users WHERE type IN ('casual','regular','heavy','accelerator','voter','hopingToLose')");
    const sellers = miners.filter((u) => u.sell_share > 0);
    if (sellers.length === 0 || sellers.length === miners.length) failures.push(`${sellers.length} of ${miners.length} miners have a selling habit (expected a mix)`);
    if (!sellers.some((u) => sold.has(u.id))) failures.push("no miner with a selling habit sold a reward");
    const wrong = miners.filter((u) => !(u.sell_share > 0) && sold.has(u.id));
    if (wrong.length) failures.push(`${wrong.length} miner(s) who hold sold TAO (user ${wrong[0].id}, ${wrong[0].type})`);
    if (!["casual", "regular", "heavy", "accelerator", "voter"].some((t) => (st.trades?.[t]?.sells ?? 0) > 0)) failures.push("the trades report by type shows no miner's sale");
    // - a holder bought, and never sold;
    if (!((st.trades?.holder?.buys ?? 0) > 0)) failures.push("no holder bought");
    if ((st.trades?.holder?.sells ?? 0) > 0) failures.push("a holder sold");
    // - the arbitrageur traded, never at a loss, and with it the two pools' dollar
    //   prices stay close: typically within a few percent.
    const arbs = q("SELECT * FROM arbs");
    const mk = st.market;
    if (arbs.length === 0) failures.push("the arbitrageur never traded");
    if (arbs.some((x) => x.usd_out < x.usd_in)) failures.push("an arbitrage round trip lost money");
    if (!mk || mk.gapSamples < 20) failures.push(`only ${mk?.gapSamples ?? 0} readings of the gap between the pools`);
    else if (!(mk.gapMedian <= GAP_LIMIT)) failures.push(`the pools' prices were typically ${(mk.gapMedian * 100).toFixed(1)}% apart over the run (limit ${GAP_LIMIT * 100}%)`);
    log(`market: ${arbs.length} arbitrage round trip(s) took $${(mk?.arbitrage?.profitUsd ?? 0).toFixed(2)} from the pools; prices typically ${((mk?.gapMedian ?? 0) * 100).toFixed(1)}% apart over the run, ${((mk?.gapRecent ?? 0) * 100).toFixed(1)}% at the end, ${((mk?.gapNow ?? 0) * 100).toFixed(1)}% now`);

    // 12A: newcomers came in only while the line of users waiting to bless was short
    // enough, so no window saw more simulated users bless than the line holds; and
    // everyone the curve owed did arrive.
    const scenario = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "sim", "scenarios", "quick.json"), "utf8"));
    const w0: any = await p.mining.account.miningWindow.fetch(a.window(0));
    const lineLimit = Math.floor(Number(w0.blessingSlots) * scenario.arrivals.waitingWindows);
    const blessedBy = q("SELECT blessed_window w, COUNT(*) n FROM users WHERE blessed_window IS NOT NULL GROUP BY blessed_window ORDER BY blessed_window");
    const most = Math.max(0, ...blessedBy.map((r) => r.n));
    if (most > lineLimit) failures.push(`a window saw ${most} simulated users bless; the line of newcomers holds ${lineLimit}`);
    if (blessedBy.length < 2) failures.push(`every blessing came in ${blessedBy.length} window(s): the line never held anyone back (expected ${scenario.arrivals.startUsers} users through a line of ${lineLimit})`);
    const arrived = q("SELECT COUNT(*) n FROM users WHERE type != 'arbitrageur'")[0].n;
    if (arrived < scenario.arrivals.startUsers) failures.push(`only ${arrived} of the ${scenario.arrivals.startUsers} day-one users arrived`);
    if (st.arrivals?.held !== false) failures.push(`new users are on hold (or the summary doesn't say): ${JSON.stringify(st.arrivals)}`);
    log(`arrivals: ${arrived} users came in through a line of at most ${lineLimit}; blessings by window: ${blessedBy.map((r) => `${r.w}: ${r.n}`).join(", ")}; summary ${JSON.stringify(st.arrivals)}`);

    // 12L: the outside wallet was mined like anyone - and none of it set off a check.
    if (out.blessedSlot === null || !out.accelerated) failures.push("the outside wallet didn't get to bless and accelerate");
    if (st.arrivals?.othersBlessed !== 1) failures.push(`the simulator counts ${st.arrivals?.othersBlessed} blessed wallet(s) it doesn't run (expected 1)`);
    let outsideFacts = 0;

    // Window by window: the users paid are exactly the participants; facts cover the attempts.
    const rows: any[] = [];
    for (let i = 0; i < WINDOWS; i++) {
      const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
      const paid = q("SELECT COUNT(DISTINCT user) n FROM income WHERE window = ?", i)[0].n;
      // By the protocol's own rule, counted from each transaction's landing slot.
      const counted = q("SELECT COALESCE(SUM(counted), 0) n, COUNT(*) users FROM window_tx WHERE window = ?", i)[0];
      // The outside wallet's transactions in it, by the same rule: after its blessing, strictly inside the window.
      const [lo, hi] = [w.openedAtSlot.toNumber(), w.closedAtSlot.toNumber()];
      const outside = out.blessedSlot === null ? 0 : out.txs.filter((slot) => slot > out.blessedSlot! && slot > lo && slot < hi).length;
      const outsideUser = outside > 0 ? 1 : 0;
      outsideFacts += outside;
      rows.push({ window: i, participants: w.participants, activeUsers: counted.users, paidUsers: paid, facts: w.factsConfirmed, usersTxs: counted.n, outsideTxs: outside, hashWinners: w.hashWinners });
      if (paid + outsideUser !== w.participants) failures.push(`window ${i}: ${w.participants} participants on-chain, the simulator saw ${paid} users paid (and the outside wallet ${outsideUser ? "took part" : "didn't"})`);
      if (counted.users + outsideUser !== w.participants) failures.push(`window ${i}: ${w.participants} participants on-chain, ${counted.users} users transacted in it (and the outside wallet ${outsideUser ? "did" : "didn't"})`);
      // Every fact is a simulated user's transaction or the outside wallet's - and every one of those a fact.
      if (w.factsConfirmed !== counted.n + outside) failures.push(`window ${i}: ${counted.n} user transactions and ${outside} of the outside wallet's landed in it, ${w.factsConfirmed} facts confirmed`);
      // The simulator left exactly the outside wallet's facts out of its own count.
      const stat = q("SELECT COALESCE(outside, 0) outside FROM window_stats WHERE window = ?", i)[0];
      if (!stat) failures.push(`window ${i}: the simulator never checked it`);
      else if (stat.outside !== outside) failures.push(`window ${i}: the simulator left out ${stat.outside} fact(s) as an outside wallet's; that wallet made ${outside}`);
    }
    if (outsideFacts < 5) failures.push(`the outside wallet had only ${outsideFacts} transaction(s) mined in the ${WINDOWS} windows (expected several)`);
    else log(`the outside wallet: blessed, accelerated, ${outsideFacts} of its transactions mined in windows 0-${WINDOWS - 1}; the simulator's checks left them out and found nothing wrong`);
    console.table(rows);
    if (!rows.some((r) => r.participants > 0)) failures.push("no window had participants");

    // Pairing keeps up (LLLLLLLL): the simulated traders push TAO/SOL's price around, and
    // the old guard ("since the last pairing") could refuse pairing for good in a trend.
    // Every settlement but the latest must be paired, and the keepers keep price readings.
    const tr: any = await p.treasury.account.treasury.fetch(a.treasury);
    const [recorded, paired] = [Number(tr.settlementsRecorded), Number(tr.settlementsPaired)];
    if (paired < recorded - 1) failures.push(`pairing fell behind: ${paired} of ${recorded} settlements paired`);
    const solLog: any = await p.treasury.account.priceLog.fetchNullable(a.priceLog(a.pool(NATIVE_MINT)));
    if (!solLog || solLog.count < 2) failures.push(`the keepers kept ${solLog?.count ?? 0} TAO/SOL price readings (expected several)`);
    log(`pairing: ${paired} of ${recorded} settlements paired; ${solLog?.count ?? 0} TAO/SOL price readings kept`);

    // Batches count every fact: in each window not yet paid out, the wallets' confirmed
    // attempts add up to the window's confirmed facts (several of a wallet's facts confirmed
    // in one transaction share its payout record - each must be counted).
    const cfgNow: any = await p.mining.account.protocolConfig.fetch(a.config);
    for (let i = Number(cfgNow.windowsSettled); i < cfgNow.nextWindowIndex.toNumber(); i++) {
      const w: any = await p.mining.account.miningWindow.fetchNullable(a.window(i));
      if (!w || !("open" in w.status || "closed" in w.status)) continue;
      const idx = Buffer.alloc(8);
      idx.writeBigUInt64LE(BigInt(i));
      const parts = await p.mining.account.participation.all([{ memcmp: { offset: 40, bytes: anchor.utils.bytes.bs58.encode(idx) } }]);
      const attempts = parts.reduce((x: number, r: any) => x + r.account.attempts, 0);
      const now: any = await p.mining.account.miningWindow.fetch(a.window(i));
      // (Read twice around the records: keepers keep confirming while this looks.)
      if (attempts < w.factsConfirmed || attempts > now.factsConfirmed) failures.push(`window ${i}: its wallets' confirmed attempts add up to ${attempts}, the window counts ${w.factsConfirmed}-${now.factsConfirmed} confirmed facts`);
      else log(`window ${i} (${Object.keys(w.status)[0]}): ${attempts} confirmed attempts across ${parts.length} wallets = its confirmed facts`);
    }

    // Batch voting (XXXXXXXX-ZZZZZZZZ): the keepers' transactions per confirmed fact. One
    // at a time it was 7 (5 votes, an outcome, a closing); in batches it must be well under.
    // (Every window so far, not only the 8 settled ones: the keepers' logs cover them all.)
    let confirmed = 0;
    for (let i = 0; i < cfgNow.nextWindowIndex.toNumber(); i++) confirmed += Number(((await p.mining.account.miningWindow.fetch(a.window(i))) as any).factsConfirmed);
    const sends = keeperSends(keeperNames());
    const perFact = sends.total / Math.max(1, confirmed);
    log(`batch voting: ${sends.total} keeper transactions (${sends.votes} votes, ${sends.outcomes} outcomes, ${sends.closings} closings) for ${confirmed} confirmed facts = ${perFact.toFixed(2)} per fact (7 one at a time: 5 votes, an outcome, a closing); the biggest vote carried ${sends.biggestVote} facts`);
    if (!(perFact <= SENDS_PER_FACT_LIMIT)) failures.push(`the keepers sent ${perFact.toFixed(2)} transactions per confirmed fact (limit ${SENDS_PER_FACT_LIMIT}; 7 one at a time)`);
    if (sends.biggestVote < 2) failures.push("no vote carried more than one fact");

    // The deposit float (MMMMMMMM): funded by pairing, paying for the keepers' records,
    // and its books balance to the lamport - nothing taken out any other way.
    const fb = await floatBooks(conn, p, a);
    if (fb.toppedUp === BigInt(0)) failures.push("the deposit float was never funded");
    if (fb.reimbursed === BigInt(0)) failures.push("the deposit float never paid for a record");
    if (!fb.balanced) failures.push(`the deposit float's books don't balance: ${fb.detail}`);
    log(`deposit float: ${fb.detail}`);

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
