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
//   - piece 2 (12G-12S): cover-my-costs sellers sell no more than they've spent; miners
//     who also buy do, and only they; small providers pair ZIRAN with SOL once and some take
//     it out; a leaving user sells out; and the summary of ZIRAN mined against ZIRAN sold adds
//     up to the rewards and trades recorded;
//   - piece 3 (12T-12V): a splitter - one person on several wallets - blesses them all,
//     spreads its transactions evenly over them, never trades, and is set beside the heavy
//     users in the summary;
//   - 12A: newcomers come in only while the line of users waiting to bless is short
//     enough (the "quick" scenario: a quarter of a window's slots), and all arrive.
//
// With ZIRAN_E2E_TALLIES=1 (daemons/scripts/e2e-sim-tallies.sh; 70H) the chain switches to one
// vote per wallet per window from window 1, and the same checks run on the simulator's own
// check 5 wallet by wallet (70F) - a tally window keeps no attempt total of its own (70A);
// the site runs too, and its history must agree, every window's books complete; and the
// report (70G) is written at the end, to be read.
// Writes $ZIRAN_HOME/e2e-sim-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-sim.sh
//   daemons/scripts/e2e-sim-tallies.sh

import * as anchor from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { ChildProcess, execFileSync, spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, chainClock, connect, homeDir, keyFile, keysDir, loadKeypair, pdas } from "../src/chain";
import { daemonLogProblems, floatBooks, keeperSends, launchDashboard, launchIndexer, launchKeepers, stopAll, tallySends } from "./launch-keepers";

import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";
import { timingFor } from "../src/timing";
import { USER_TYPES } from "../../sim/src/scenario";
import { Attempt, expectedHexAt, tallyOf, winningEntry } from "../src/tally";

// With this seed the first 30 arrivals include every type in the mix - one splitter among the
// first 40, one bot (69 transactions a day: 8 or 9 a window, over the quick check's ceiling of 8
// about half the time) - and every habit (the arbitrageur comes on top). 46A: adding bots to the
// mix changed every draw, so 2173 no longer had a whale; 18451 was found by planning arrivals
// alone (sim/src/plan.ts) for the same features 2173 had. 47: the outside provider and two
// outside traders now arrive right after the arbitrageur (ids 1-3); 18451 still has every
// type, habit, one splitter and the same bot with the scenario's users starting at id 4.
const SEED = 18451;
const WINDOWS = 8;
const TIMEOUT_MS = 25 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-sim] ${s}`);

const FEE_START = 30; // ziran-amm's DEFAULT_FEE_BPS
/** Batch voting: the most keeper transactions per confirmed fact (7 one at a time). */
const SENDS_PER_FACT_LIMIT = 3;
const TALLIES = process.env.ZIRAN_E2E_TALLIES === "1";
const SITE = 8783;
/** With an arbitrageur, the two pools' dollar prices typically (the middle reading of the
 *  whole run) stay within this of each other. On test timing a window's rewards are sold
 *  into pools holding about 1 SOL, so single sales move a price 10% and more until the
 *  arbitrageur's next look; "typically" is what holds. */
const GAP_LIMIT = 0.03;

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const failures: string[] = [];
  const started = Date.now();

  // 70H: one vote per wallet per window from window 1 (the upgrade key is the payer here).
  if (TALLIES) {
    const m: any = p.mining;
    const programData = PublicKey.findProgramAddressSync([m.programId.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"))[0];
    await m.methods.startTallies(new anchor.BN(1)).accounts({ authority: payer.publicKey, config: a.config, program: m.programId, programData }).rpc();
    log("tallies: windows from 1 on are counted one wallet at a time");
  }
  const indexer = launchIndexer(INDEXER_NAME, 8765, true);
  const keepers = launchKeepers(keeperNames(), true);
  const site = TALLIES ? launchDashboard(SITE) : null;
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
  const out = { funded: false, blessedSlot: null as number | null, accelerated: false, txs: [] as number[], sigs: [] as { sig: string; slot: number }[], lastAt: 0 };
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
      const send = async (ix: any) => {
        const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [outsider], { commitment: "confirmed" });
        const slot = await landedSlot(sig);
        out.sigs.push({ sig, slot });
        return slot;
      };
      if (out.blessedSlot === null) {
        out.blessedSlot = await send(await p.mining.methods.blessWallet().accounts({
          wallet: outsider.publicKey, config: a.config, window: a.window(i), blessingRecord: a.blessing(outsider.publicKey),
          pendingSol: a.pendingSol, ziranMint: a.ziranMint, walletZiran: a.ziranAccountOf(outsider.publicKey),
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
    if (types.length !== USER_TYPES.length) failures.push(`only ${types.length} of ${USER_TYPES.length} user types arrived: ${types.join(", ")}`);
    // 46A/46H: the bot kept its steady pace, held to the scenario's ceiling all together, and
    // sent no more than was planned; the summary says so.
    {
      const scen = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "sim", "scenarios", "quick.json"), "utf8"));
      const ceiling: number = scen.bots.ceilingPerWindow;
      const bots = q("SELECT id, per_day FROM users WHERE type = 'bot'");
      const rowsB = q("SELECT * FROM bot_windows ORDER BY window");
      if (!bots.length) failures.push("no bot arrived");
      else if (bots.some((b) => !(b.per_day >= scen.types.bot.perDay[0] && b.per_day <= scen.types.bot.perDay[1]))) failures.push(`a bot's rate is outside ${scen.types.bot.perDay.join("-")}: ${JSON.stringify(bots)}`);
      if (rowsB.length < 4) failures.push(`the bots were planned in only ${rowsB.length} window(s)`);
      for (const r of rowsB) {
        if (r.planned > ceiling || r.planned !== Math.min(r.wanted, ceiling) || !!r.held !== r.wanted > ceiling) failures.push(`window ${r.window}: bots wanted ${r.wanted}, ${r.planned} planned (ceiling ${ceiling}, held ${r.held})`);
        const sentB = bots.reduce((x, b) => x + (q("SELECT sent FROM attempts WHERE user = ? AND window = ?", b.id, r.window)[0]?.sent ?? 0), 0);
        if (sentB > r.planned) failures.push(`window ${r.window}: the bots sent ${sentB} transactions, ${r.planned} were planned`);
      }
      const heldW = rowsB.filter((r) => r.held).length;
      if (!heldW) failures.push("no window was held to the bots' ceiling (the quick check's bot asks for more than it about half the time)");
      const plannedB = rowsB.reduce((x, r) => x + r.planned, 0);
      const sentAll = bots.reduce((x, b) => x + Number(q("SELECT COALESCE(SUM(sent), 0) n FROM attempts WHERE user = ?", b.id)[0].n), 0);
      if (sentAll < plannedB * 0.9) failures.push(`the bots sent ${sentAll} of the ${plannedB} transactions planned for them`);
      const sb = st.bots;
      if (!sb || sb.arrived !== bots.length || sb.windowsHeld !== heldW || sb.planned !== plannedB || sb.ceilingPerWindow !== ceiling) failures.push(`the summary's bots: ${JSON.stringify(sb)}`);
      // 49A: the bot here stays under the cap (daemons/scripts/e2e-cap.ts checks the cap itself).
      if (st.bots?.cap !== 50) failures.push(`the summary's cap: ${JSON.stringify(st.bots?.cap)}`);
      log(`bots: ${bots.length} at ${bots.map((b) => b.per_day).join(", ")} a day; ${plannedB} transactions planned over ${rowsB.length} windows, ${heldW} held to the ceiling of ${ceiling}; ${sentAll} sent`);
    }
    // 47A-47F: the outside pool. A provider bought its ZIRAN in the protocol's ZIRAN/SOL and made
    // the outside pool with it; outside traders traded only there; arbitrage went through it;
    // and the fees its trades imply are, to the base unit, what the program kept for its providers.
    {
      const lpUsers = q("SELECT id FROM users WHERE type = 'outsideLp'").map((r) => r.id);
      const traderUsers = q("SELECT id FROM users WHERE type = 'outsideTrader'").map((r) => r.id);
      const deps = q("SELECT * FROM outside_lp ORDER BY at");
      if (lpUsers.length !== 1 || deps.length !== 1 || deps[0].first !== 1) failures.push(`outside providers: ${lpUsers.length} arrived, deposits ${JSON.stringify(deps)}`);
      else {
        const buy = q("SELECT * FROM trades WHERE user = ? AND pool = 'sol' AND sell = 0", lpUsers[0]);
        if (buy.length !== 1 || buy[0].at > deps[0].at) failures.push(`the outside provider's ZIRAN wasn't bought in the protocol's ZIRAN/SOL first: ${JSON.stringify(buy)}`);
        if (!(BigInt(deps[0].ziran ?? "0") > BigInt(0) && BigInt(deps[0].sol ?? "0") > BigInt(0) && BigInt(deps[0].lp ?? "0") > BigInt(0))) failures.push(`the outside deposit moved nothing: ${JSON.stringify(deps[0])}`);
      }
      const ids = [...lpUsers, ...traderUsers];
      if (ids.length && q(`SELECT COUNT(*) n FROM txs WHERE kind IN ('bless', 'attempt') AND user IN (${ids.join(",")})`)[0].n > 0) failures.push("an outside user blessed or mined");
      const oTrades = q(`SELECT * FROM trades WHERE pool = 'out'`);
      const byTraders = oTrades.filter((t) => traderUsers.includes(t.user));
      if (byTraders.length < 3 || !byTraders.some((t) => !t.sell)) failures.push(`outside traders made ${byTraders.length} trades (${byTraders.filter((t) => !t.sell).length} buys) in the outside pool`);
      if (q(`SELECT COUNT(*) n FROM trades WHERE pool != 'out' AND user IN (${traderUsers.join(",") || "-1"})`)[0].n > 0) failures.push("an outside trader traded in the protocol's pools");
      const withOut = q("SELECT COUNT(*) n FROM arbs WHERE buy_pool = 'out' OR sell_pool = 'out'")[0].n;
      if (withOut < 1) failures.push("no arbitrage went through the outside pool");
      const ziranMint = a.ziranMint as anchor.web3.PublicKey;
      const [x, y] = Buffer.compare(ziranMint.toBuffer(), NATIVE_MINT.toBuffer()) < 0 ? [ziranMint, NATIVE_MINT] : [NATIVE_MINT, ziranMint];
      const pool: any = await (p as any).outside.account.pool.fetchNullable((a as any).outsidePool(x, y));
      if (!pool) failures.push("the outside pool doesn't exist");
      else {
        const oFee = (v: bigint) => (v * BigInt(25) + BigInt(9_999)) / BigInt(10_000);
        const ziranIsX = x.equals(ziranMint);
        const solIn = oTrades.filter((t) => !t.sell && t.sol !== null).map((t) => BigInt(t.sol));
        const ziranIn = oTrades.filter((t) => t.sell && t.ziran !== null).map((t) => BigInt(t.ziran));
        const sum = (xs: bigint[]) => xs.reduce((u, v) => u + v, BigInt(0));
        const [volZiran, volSol, feeZiran, feeSol] = [sum(ziranIn), sum(solIn), sum(ziranIn.map(oFee)), sum(solIn.map(oFee))];
        const chain = ziranIsX ? [pool.volumeX, pool.volumeY, pool.feesX, pool.feesY] : [pool.volumeY, pool.volumeX, pool.feesY, pool.feesX];
        const want = [volZiran, volSol, feeZiran, feeSol];
        if (chain.some((v: any, k: number) => BigInt(v.toString()) !== want[k])) failures.push(`the outside pool's totals (ZIRAN in, SOL in, ZIRAN fees, SOL fees) are ${chain.map(String).join("/")}; its recorded trades give ${want.join("/")}`);
        if (Number(pool.swaps) !== oTrades.length) failures.push(`the outside pool counts ${pool.swaps} swaps; ${oTrades.length} were recorded`);
      }
      const so = st.market?.outside;
      if (!so || !so.open || so.providers !== 1 || so.traderSwaps !== byTraders.length || (st.market?.arbitrage?.withOutside ?? 0) !== withOut) failures.push(`the summary's outside pool: ${JSON.stringify(so)}, arbitrage ${JSON.stringify(st.market?.arbitrage)}`);
      if (!(st.market?.arbitrage?.feesUsd > 0)) failures.push(`the summary has no fees from arbitrage: ${JSON.stringify(st.market?.arbitrage)}`);
      log(`outside pool: 1 provider, ${traderUsers.length} outside traders with ${byTraders.length} trades there, ${withOut} arbitrage round trips through it; arbitrage paid the protocol's pools $${(st.market?.arbitrage?.feesUsd ?? 0).toFixed(4)} in fees`);
    }
    const c = st.counts;
    for (const [k, min] of [["blessings", 20], ["attemptsOk", 100], ["accelerations", 1], ["swaps", 3], ["liquidity", 1], ["proposals", 1], ["votes", 1]] as const) {
      if (c[k] < min) failures.push(`only ${c[k]} ${k} (expected at least ${min})`);
    }
    if (st.violations !== 0) failures.push(`the simulator's user-level checks found ${st.violations} problem(s): ${JSON.stringify(q("SELECT rule, detail FROM violations"))}`);
    if (c.late > c.attemptsSent * 0.05) failures.push(`${c.late} attempts were too late for their window (over 5%)`);

    // Trades by type (HHHHHHHH): every swap that landed is recorded with what moved, and the
    // summary by type adds up. Only the simulated users trade on this chain, so when the fee
    // didn't change during the run, the fees their recorded trades imply must equal the
    // ZIRAN/SOL pool's fee totals on-chain, to the base unit.
    const trades = q("SELECT t.*, u.type type FROM trades t JOIN users u ON u.id = t.user");
    // A swap is one trade; an arbitrage round trip is one transaction and two trades.
    const swapTxs = q("SELECT COUNT(*) n FROM txs WHERE kind = 'swap'")[0].n;
    const arbTxs = q("SELECT COUNT(*) n FROM txs WHERE kind = 'arb'")[0].n;
    if (trades.length !== swapTxs + 2 * arbTxs) failures.push(`${swapTxs} swaps and ${arbTxs} arbitrage round trips landed but ${trades.length} trades were recorded`);
    const unknown = trades.filter((t) => t.sol === null || t.ziran === null).length;
    if (unknown > 0) failures.push(`${unknown} trade(s) were recorded without their amounts (the swap's record couldn't be read in time)`);
    if (trades.some((t) => t.sol !== null && t.ziran !== null && (!(BigInt(t.sol) > BigInt(0)) || !(BigInt(t.ziran) > BigInt(0))))) failures.push("a trade was recorded with nothing moving");
    const byTypeSwaps = Object.values(st.trades ?? {}).reduce((x: number, b: any) => x + b.swaps, 0);
    if (byTypeSwaps !== trades.length) failures.push(`status.json lists ${byTypeSwaps} swaps by type, the database ${trades.length}`);
    const usdcMint = ((await p.treasury.account.treasury.fetch(a.treasury)) as any).usdcMint;
    const feeEnd = (await p.amm.account.ammConfig.fetch(a.ammConfig)).feeBps as number;
    if (feeEnd === FEE_START) {
      const feeOf = (x: bigint) => (x * BigInt(feeEnd) + BigInt(9_999)) / BigInt(10_000); // rounded up, as the AMM does
      for (const [name, key, mint] of [["ZIRAN/SOL", "sol", NATIVE_MINT], ["ZIRAN/USDC", "usdc", usdcMint]] as const) {
        const pool: any = await p.amm.account.pool.fetch(a.pool(mint));
        const mine = trades.filter((t) => t.pool === key);
        const quoteFees = mine.filter((t) => !t.sell && t.sol !== null).reduce((x, t) => x + feeOf(BigInt(t.sol)), BigInt(0));
        const ziranFees = mine.filter((t) => t.sell && t.ziran !== null).reduce((x, t) => x + feeOf(BigInt(t.ziran)), BigInt(0));
        if (quoteFees !== BigInt(pool.quoteFeesTotal.toString()) || ziranFees !== BigInt(pool.ziranFeesTotal.toString()))
          failures.push(`${name}: the recorded trades imply fees ${quoteFees} quote units + ${ziranFees} ZIRAN units; the pool charged ${pool.quoteFeesTotal} + ${pool.ziranFeesTotal}`);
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
        if (!trades.some((t) => t.pool === key && t.sell === sell)) failures.push(`nobody ${sell ? "sold" : "bought"} in ZIRAN/${key.toUpperCase()}`);
      }
    }
    // - miners sell rewards by their habit: the sellers sold, and nobody who holds did;
    const sold = new Set(trades.filter((t) => t.sell).map((t) => t.user));
    const miners = q("SELECT id, type, sell_share, covers_costs, buy_every, pairs, withdraw_after, sells_out, quit_day, spent, recovered, lp_window, lp_out FROM users WHERE type IN ('casual','regular','heavy','accelerator','voter','hopingToLose')");
    const sellers = miners.filter((u) => u.sell_share > 0);
    if (sellers.length === 0 || sellers.length === miners.length) failures.push(`${sellers.length} of ${miners.length} miners have a selling habit (expected a mix)`);
    if (!sellers.some((u) => sold.has(u.id))) failures.push("no miner with a selling habit sold a reward");
    // (A miner who holds still sells if it covers its costs, or sells out on leaving.)
    const wrong = miners.filter((u) => !(u.sell_share > 0) && !u.covers_costs && !u.sells_out && sold.has(u.id));
    if (wrong.length) failures.push(`${wrong.length} miner(s) who hold sold ZIRAN (user ${wrong[0].id}, ${wrong[0].type})`);

    // The market (piece 2, 12G-12S):
    // - "cover my costs" sellers sold, and never beyond what they had spent (the gift,
    //   accelerations and fees) by more than the price moving in their favour allows;
    const coverers = miners.filter((u) => u.covers_costs);
    const covering = q("SELECT COUNT(*) n FROM sim_actions WHERE ok = 1 AND detail LIKE '%(covering its costs)%'")[0].n;
    if (!coverers.length) failures.push("no miner covers its costs (expected some)");
    if (covering < 1) failures.push("no cover-my-costs seller sold");
    for (const u of coverers) {
      // (A sale is sized at the price when it's planned; in these tiny pools the price can move a
      // good deal in the seller's favour before it lands, so "no more than it spent" is held to
      // within half again. Selling everything it set aside, the fault this guards against, ran
      // to 3-4 times what it had spent when tried.)
      if (BigInt(u.recovered) > (BigInt(u.spent) * BigInt(3)) / BigInt(2)) failures.push(`user ${u.id} covers its costs: it spent ${u.spent} lamports and sold for ${u.recovered}`);
      if (BigInt(u.spent) < BigInt(100_000_000) && sold.has(u.id) && !u.sells_out) failures.push(`user ${u.id} sold to cover costs before it had blessed`);
    }
    // - miners who also buy bought, and no other miner did;
    const bought = new Set(trades.filter((t) => !t.sell).map((t) => t.user));
    const minerBuyers = miners.filter((u) => u.buy_every > 0);
    if (!minerBuyers.some((u) => bought.has(u.id))) failures.push(`none of the ${minerBuyers.length} miners who also buy bought`);
    const wrongBuy = miners.filter((u) => !(u.buy_every > 0) && bought.has(u.id));
    if (wrongBuy.length) failures.push(`${wrongBuy.length} miner(s) who don't buy bought ZIRAN (user ${wrongBuy[0].id}, ${wrongBuy[0].type})`);
    // - small providers paired ZIRAN with SOL, only those meant to, once each; and some took it out again;
    const lpMoves = q("SELECT m.*, u.type type, u.pairs pairs, u.withdraw_after withdraw_after, u.sells_out sells_out FROM lp_moves m JOIN users u ON u.id = m.user");
    const added = lpMoves.filter((m) => !m.out);
    const taken = lpMoves.filter((m) => m.out);
    if (added.length < 1) failures.push("no miner paired ZIRAN with SOL");
    if (added.some((m) => !m.pairs)) failures.push("a user who doesn't pair added liquidity as a small provider");
    if (new Set(added.map((m) => m.user)).size !== added.length) failures.push("a small provider added its liquidity twice");
    if (added.some((m) => m.ziran === null || !(BigInt(m.ziran) > BigInt(0)))) failures.push("a pairing was recorded with no ZIRAN going in");
    if (taken.length < 1) failures.push("nobody took liquidity out");
    if (taken.some((m) => m.withdraw_after === null && !m.sells_out)) failures.push("a user took its liquidity out who wasn't due to (not a withdrawer, not leaving)");
    // - a user leaving sold out;
    const sellOuts = q("SELECT COUNT(*) n, COUNT(DISTINCT user) users FROM sim_actions WHERE ok = 1 AND detail LIKE '%(selling out before leaving)%'")[0];
    if (sellOuts.n < 1) failures.push("no leaving user sold out");
    const notLeaving = q("SELECT COUNT(*) n FROM sim_actions a JOIN users u ON u.id = a.user WHERE a.detail LIKE '%(selling out before leaving)%' AND (u.sells_out = 0 OR u.quit_day IS NULL)")[0].n;
    if (notLeaving) failures.push(`${notLeaving} sell-out sale(s) by users who aren't leaving`);
    // - 12M: the summary of ZIRAN mined against sold adds up to the rewards and trades recorded.
    const mined = st.mined;
    const total = (group: any, k: string) => Object.values(group ?? {}).reduce((x: number, b: any) => x + b[k], 0);
    const incomeZiran = q("SELECT COALESCE(SUM(CAST(ziran AS REAL)), 0) n FROM income")[0].n / 1e9;
    const soldZiran = q("SELECT COALESCE(SUM(CAST(t.ziran AS REAL)), 0) n FROM trades t JOIN users u ON u.id = t.user WHERE t.sell = 1 AND u.type != 'arbitrageur'")[0].n / 1e9;
    const near = (x: number, y: number) => Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(y));
    if (!mined?.byType || !mined?.byHabit) failures.push("the summary has no 'mined against sold'");
    else {
      if (!near(total(mined.byType, "mined"), incomeZiran)) failures.push(`mined by type adds up to ${total(mined.byType, "mined")} ZIRAN; the rewards recorded, ${incomeZiran}`);
      if (!near(total(mined.byType, "sold"), soldZiran)) failures.push(`sold by type adds up to ${total(mined.byType, "sold")} ZIRAN; the sales recorded, ${soldZiran}`);
      if (total(mined.byHabit, "users") !== miners.filter((u) => u.type !== "hopingToLose").length) failures.push(`the habits cover ${total(mined.byHabit, "users")} users; ${miners.filter((u) => u.type !== "hopingToLose").length} mining users have one`);
      if (!(mined.byHabit.hold?.users > 0) || !(mined.byHabit.cover?.users > 0)) failures.push(`the habits in the summary: ${Object.keys(mined.byHabit).join(", ")} (expected hold and cover among them)`);
      log(`mined against sold, by habit: ${Object.entries(mined.byHabit).map(([h, b]: any) => `${h}: ${b.users} users mined ${Math.round(b.mined)} sold ${Math.round(b.sold)} bought ${Math.round(b.bought)} paired ${Math.round(b.paired)}`).join("; ")}`);
    }
    log(`the market: ${covering} cover-my-costs sale(s) by ${coverers.length} such users; ${minerBuyers.filter((u) => bought.has(u.id)).length} of ${minerBuyers.length} buying miners bought; ${added.length} pairing(s), ${taken.length} withdrawal(s); ${sellOuts.n} sell-out sale(s) by ${sellOuts.users} leaving user(s)`);
    if (!["casual", "regular", "heavy", "accelerator", "voter"].some((t) => (st.trades?.[t]?.sells ?? 0) > 0)) failures.push("the trades report by type shows no miner's sale");
    // - a holder bought, and never sold;
    if (!((st.trades?.holder?.buys ?? 0) > 0)) failures.push("no holder bought");
    // (A holder sells only if it sells out on leaving.)
    const holderSold = q("SELECT COUNT(*) n FROM trades t JOIN users u ON u.id = t.user WHERE u.type = 'holder' AND t.sell = 1 AND u.sells_out = 0")[0].n;
    if (holderSold > 0) failures.push("a holder who isn't leaving sold");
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
    // (A splitter comes in whole: its last wallets can stand past the end of the line.)
    const lineMost = lineLimit + scenario.types.splitter.wallets - 1;
    if (most > lineMost) failures.push(`a window saw ${most} simulated users bless; the line of newcomers holds ${lineLimit} (${lineMost} with a splitter's wallets)`);
    if (blessedBy.length < 2) failures.push(`every blessing came in ${blessedBy.length} window(s): the line never held anyone back (expected ${scenario.arrivals.startUsers} users through a line of ${lineLimit})`);
    const arrived = q("SELECT COUNT(*) n FROM users WHERE type NOT IN ('arbitrageur', 'outsideLp', 'outsideTrader') AND (grp IS NULL OR grp = id)")[0].n; // people: a splitter is one
    if (arrived < scenario.arrivals.startUsers) failures.push(`only ${arrived} of the ${scenario.arrivals.startUsers} day-one users arrived`);
    if (st.arrivals?.held !== false) failures.push(`new users are on hold (or the summary doesn't say): ${JSON.stringify(st.arrivals)}`);
    log(`arrivals: ${arrived} users came in through a line of at most ${lineLimit}; blessings by window: ${blessedBy.map((r) => `${r.w}: ${r.n}`).join(", ")}; summary ${JSON.stringify(st.arrivals)}`);

    // 12T-12V: the splitter is one person on several wallets, all blessed; each window its
    // transactions are spread evenly over them; it never trades; and the summary sets it
    // beside the heavy users.
    const sw = q("SELECT id, grp, grp_index, blessed_window FROM users WHERE type = 'splitter' ORDER BY id");
    const nWallets = scenario.types.splitter.wallets;
    if (sw.length !== nWallets || new Set(sw.map((u) => u.grp)).size !== 1 || sw[0]?.grp !== sw[0]?.id) failures.push(`the splitter: ${sw.length} wallet(s) in ${new Set(sw.map((u) => u.grp)).size} group(s) (expected one person with ${nWallets})`);
    else {
      if (sw.some((u) => u.blessed_window === null)) failures.push("a splitter's wallet never blessed");
      if (st.arrivals?.arrived !== arrived) failures.push(`the summary counts ${st.arrivals?.arrived} arrivals; ${arrived} people arrived (a splitter is one)`);
      const ids = sw.map((u) => u.id);
      const from = Math.max(...sw.map((u) => u.blessed_window ?? 0)) + 1;
      let fullWindows = 0;
      for (let i = from; i < WINDOWS; i++) {
        const sent = ids.map((id) => q("SELECT sent FROM attempts WHERE user = ? AND window = ?", id, i)[0]?.sent ?? 0);
        const sum = sent.reduce((x: number, y: number) => x + y, 0);
        const [lo, hi] = scenario.types.splitter.attempts;
        if (sum > hi) failures.push(`window ${i}: the splitter's wallets sent ${sum} transactions (at most ${hi})`);
        // (A transaction too late for its window is skipped, so a wallet can be one short.)
        if (Math.max(...sent) - Math.min(...sent) > 2) failures.push(`window ${i}: the splitter's transactions weren't spread evenly: ${sent.join(", ")}`);
        if (sum >= lo) fullWindows++;
      }
      if (fullWindows < 2) failures.push(`the splitter made its full number of transactions in only ${fullWindows} window(s)`);
      if (trades.some((t) => ids.includes(t.user))) failures.push("the splitter traded (it only mines and holds)");
      const sp = st.mined?.splitting;
      if (!sp || sp.splitter.people !== 1 || sp.splitter.wallets !== nWallets || !(sp.splitter.transactions > 0) || !(sp.splitter.mined > 0) || !(sp.splitter.spentSol >= 0.1 * nWallets)) failures.push(`the summary's splitter: ${JSON.stringify(sp?.splitter)}`);
      else if (!(sp.heavy.people >= 2) || sp.heavy.wallets !== sp.heavy.people || !(sp.heavy.mined > 0)) failures.push(`the summary's heavy users: ${JSON.stringify(sp.heavy)}`);
      else {
        const minedBy = q(`SELECT COALESCE(SUM(CAST(ziran AS REAL)), 0) n FROM income WHERE user IN (${ids.join(",")})`)[0].n / 1e9;
        if (!near(sp.splitter.mined, minedBy)) failures.push(`the summary gives the splitter ${sp.splitter.mined} ZIRAN; its wallets' rewards add up to ${minedBy}`);
        const line = (b: any) => `${b.people} person(s) on ${b.wallets} wallet(s): ${b.transactions} transactions, ${Math.round(b.mined)} ZIRAN, ${b.spentSol.toFixed(3)} SOL spent = ${b.minedPerTransaction.toFixed(1)} ZIRAN a transaction, ${Math.round(b.minedPerSolSpent)} ZIRAN per SOL spent`;
        log(`splitting - heavy: ${line(sp.heavy)}; splitter: ${line(sp.splitter)}`);
      }
    }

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
      // 70A: a tally window keeps no attempt total; the simulator read its wallets' tallies
      // while they existed (its check 5, wallet by wallet - 70F), and kept the total.
      const confirmedHere = w.tallies ? Number(q("SELECT confirmed FROM window_stats WHERE window = ?", i)[0]?.confirmed ?? -1) : Number(w.factsConfirmed);
      rows.push({ window: i, tallies: !!w.tallies, participants: w.participants, activeUsers: counted.users, paidUsers: paid, facts: confirmedHere, usersTxs: counted.n, outsideTxs: outside, hashWinners: w.hashWinners });
      if (TALLIES && i >= 1 && !w.tallies) failures.push(`window ${i} isn't counted one wallet at a time`);
      if (paid + outsideUser !== w.participants) failures.push(`window ${i}: ${w.participants} participants on-chain, the simulator saw ${paid} users paid (and the outside wallet ${outsideUser ? "took part" : "didn't"})`);
      if (counted.users + outsideUser !== w.participants) failures.push(`window ${i}: ${w.participants} participants on-chain, ${counted.users} users transacted in it (and the outside wallet ${outsideUser ? "did" : "didn't"})`);
      // Every fact is a simulated user's transaction or the outside wallet's - and every one of those a fact.
      if (confirmedHere !== counted.n + outside) failures.push(`window ${i}: ${counted.n} user transactions and ${outside} of the outside wallet's landed in it, ${confirmedHere} ${w.tallies ? "attempts confirmed in its tallies" : "facts confirmed"}`);
      // The simulator left exactly the outside wallet's facts out of its own count.
      const stat = q("SELECT COALESCE(outside, 0) outside FROM window_stats WHERE window = ?", i)[0];
      if (!stat) failures.push(`window ${i}: the simulator never checked it`);
      else if (stat.outside !== outside) failures.push(`window ${i}: the simulator left out ${stat.outside} fact(s) as an outside wallet's; that wallet made ${outside}`);
    }
    if (outsideFacts < 5) failures.push(`the outside wallet had only ${outsideFacts} transaction(s) mined in the ${WINDOWS} windows (expected several)`);
    else log(`the outside wallet: blessed, accelerated, ${outsideFacts} of its transactions mined in windows 0-${WINDOWS - 1}; the simulator's checks left them out and found nothing wrong`);
    console.table(rows);
    if (!rows.some((r) => r.participants > 0)) failures.push("no window had participants");

    // Pairing keeps up (LLLLLLLL): the simulated traders push ZIRAN/SOL's price around, and
    // the old guard ("since the last pairing") could refuse pairing for good in a trend.
    // Every settlement but the latest must be paired, and the keepers keep price readings.
    const tr: any = await p.treasury.account.treasury.fetch(a.treasury);
    const [recorded, paired] = [Number(tr.settlementsRecorded), Number(tr.settlementsPaired)];
    if (paired < recorded - 1) failures.push(`pairing fell behind: ${paired} of ${recorded} settlements paired`);
    const solLog: any = await p.treasury.account.priceLog.fetchNullable(a.priceLog(a.pool(NATIVE_MINT)));
    if (!solLog || solLog.count < 2) failures.push(`the keepers kept ${solLog?.count ?? 0} ZIRAN/SOL price readings (expected several)`);
    log(`pairing: ${paired} of ${recorded} settlements paired; ${solLog?.count ?? 0} ZIRAN/SOL price readings kept`);

    // Batches count every fact: in each window not yet paid out, the wallets' confirmed
    // attempts add up to the window's confirmed facts (several of a wallet's facts confirmed
    // in one transaction share its payout record - each must be counted).
    const cfgNow: any = await p.mining.account.protocolConfig.fetch(a.config);
    for (let i = Number(cfgNow.windowsSettled); i < cfgNow.nextWindowIndex.toNumber(); i++) {
      const w: any = await p.mining.account.miningWindow.fetchNullable(a.window(i));
      if (!w || !("open" in w.status || "closed" in w.status) || w.tallies) continue;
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
    if (!TALLIES) {
      if (!(perFact <= SENDS_PER_FACT_LIMIT)) failures.push(`the keepers sent ${perFact.toFixed(2)} transactions per confirmed fact (limit ${SENDS_PER_FACT_LIMIT}; 7 one at a time)`);
      if (sends.biggestVote < 2) failures.push("no vote carried more than one fact");
    } else {
      // In tally windows: no per-transaction votes at all, and the tallies voted in batches.
      let tv = 0, fv = 0, biggest = 0;
      for (let i = 1; i < WINDOWS; i++) { const t = tallySends(keeperNames(), i); tv += t.tallyVotes; fv += t.factVotes + t.factTries; biggest = Math.max(biggest, t.biggestTallyVote); }
      log(`tallies: windows 1-${WINDOWS - 1}: ${tv} tally votes (the biggest carried ${biggest} wallets), ${fv} per-transaction votes sent or tried`);
      if (fv !== 0) failures.push(`${fv} per-transaction vote(s) sent or tried in tally windows`);
      // 71F: the keepers' own look once each deadline passed.
      const alarms = keeperNames().flatMap((n) => { const f = path.join(homeDir(), "logs", `${n}.log`); return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n") : []; })
        .filter((l) => /ALERT: window \d+: .*listed wallets' tallies confirmed/.test(l));
      const missedAlarms = alarms.filter((l) => /earn nothing/.test(l));
      log(`71F: ${alarms.length} keeper warning(s) about tally voting (${missedAlarms.length} about wallets left uncounted)`);
      if (missedAlarms.length) failures.push(`keepers found wallets left uncounted: ${missedAlarms[0].slice(0, 220)}`);
      if (tv === 0) failures.push("no tally vote was sent");
      // 66D: every winner proven. Each wallet's first 50 in a window (the simulator's records
      // and the outside wallet's), set against the window's roll by the rule: the wallets with
      // a matching entry must be exactly the window's hash winners - a winner nobody proved in
      // time would be missing.
      for (let i = 1; i < WINDOWS; i++) {
        const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
        const hex = expectedHexAt(Number(w.targetCharacterIndex));
        if (hex === null || !w.rollCaptured) continue;
        const roll = Buffer.from(w.roll);
        const [lo, hi] = [w.openedAtSlot.toNumber(), w.closedAtSlot.toNumber()];
        const byWallet = new Map<string, Attempt[]>();
        for (const t of q(`SELECT u.pubkey, t.sig, t.slot FROM txs t JOIN users u ON u.id = t.user
          WHERE t.kind != 'bless' AND u.blessed_slot IS NOT NULL AND t.slot > u.blessed_slot AND t.slot > ? AND t.slot < ?`, lo, hi))
          byWallet.set(t.pubkey, [...(byWallet.get(t.pubkey) ?? []), { signature: Buffer.from(anchor.utils.bytes.bs58.decode(t.sig)), slot: Number(t.slot) }]);
        const mine = out.blessedSlot === null ? [] : out.sigs.filter((x) => x.slot > out.blessedSlot! && x.slot > lo && x.slot < hi);
        if (mine.length) byWallet.set(outsider.publicKey.toBase58(), mine.map((x) => ({ signature: Buffer.from(anchor.utils.bytes.bs58.decode(x.sig)), slot: x.slot })));
        const expected = [...byWallet.values()].filter((xs) => winningEntry(tallyOf(xs), roll, hex) !== null).length;
        if (w.hashWinners !== expected) failures.push(`window ${i}: ${w.hashWinners} hash winner(s) proven, the rule gives ${expected} - a winner nobody proved in time isn't counted (66D)`);
        else log(`window ${i}: ${expected} hash winner(s), every one proven`);
      }
      // 70A-70D: the site's history agrees window by window, and every window's books are complete.
      const h: any = await fetch(`http://127.0.0.1:${SITE}/api/history`).then((r) => r.json()).catch(() => null);
      const ap: any = await fetch(`http://127.0.0.1:${SITE}/api/app`).then((r) => r.json()).catch(() => null);
      for (const r of rows) {
        const row = (h?.windows ?? []).find((x: any) => x.idx === r.window);
        if (!row) { failures.push(`the site has no row for window ${r.window}`); continue; }
        if (row.missed) failures.push(`the site counts ${row.missed} wallet(s) left uncounted in window ${r.window}`);
        if (row.facts !== r.facts || !!row.tallies !== r.tallies) failures.push(`the site's window ${r.window}: ${row.facts} attempts, ${row.tallies ? "each wallet" : "each transaction"}; the chain: ${r.facts}, ${r.tallies ? "each wallet" : "each transaction"}`);
      }
      if (ap?.community?.incompleteWindows !== 0) failures.push(`the site marks ${ap?.community?.incompleteWindows ?? "?"} window(s) incomplete (its books didn't add up)`);
      else log(`the site: ${rows.length} windows in its history agree with the chain; no window's books incomplete`);
      // 70G: the report, written for reading (it reads the simulator's and the keepers' records).
      try {
        const out = execFileSync(process.execPath, ["-r", "ts-node/register/transpile-only", path.join(__dirname, "report.ts"), "--site", `http://127.0.0.1:${SITE}`],
          { env: { ...process.env, NODE_OPTIONS: "--no-deprecation" }, encoding: "utf8", timeout: 180_000, maxBuffer: 64 * 1024 * 1024 });
        fs.writeFileSync(path.join(homeDir(), "e2e-sim-tallies-report.txt"), out);
        if (!/tallies voted/.test(out)) failures.push("the report's keeper table has no tally work");
        log(`the report: ${out.split("\n").length} lines, in ${path.join(homeDir(), "e2e-sim-tallies-report.txt")}`);
      } catch (e: any) {
        failures.push(`the report didn't run: ${String(e?.message ?? e).slice(0, 200)}`);
      }
    }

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
    await stopAll([...keepers, indexer, ...(site ? [site] : [])]);
  }
}

main().then((ok) => process.exit(ok ? 0 : 1));
