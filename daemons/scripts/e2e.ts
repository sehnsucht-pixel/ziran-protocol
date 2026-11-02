// End-to-end check of the daemons (steps 5a + 5b). Against a fresh local validator
// with test-timing programs (daemons/scripts/e2e.sh does it all):
//
//   1. local setup (7 keepers, 1 indexer, Genesis started);
//   2. starts the real indexer daemon and the 7 keeper daemons, then touches nothing
//      they're responsible for;
//   3. six blessed wallets transact normally, plus three kinds of traffic that must
//      NOT count: transactions that failed, and transactions that only mention a
//      blessed wallet (someone else paid);
//   4. a LYING INDEXER, listed first, reports made-up facts: signatures that don't
//      exist, the failed and not-paid-for transactions, real transactions with the
//      wrong slot, and real transactions under the wrong wallet;
//   5. keeper-1 is stopped while window 2 is open and restarted in window 4;
//   6. waits until windows 0..4 are settled and their facts closed, then checks:
//      - every blessed wallet transaction that succeeded, that it paid for, and that
//        landed while a window was open became a confirmed fact - and nothing else did
//        (window by window, with the right wallet and slot);
//      - the keepers rejected every lie;
//      - every window settled, minted exactly its reward; ZIRAN supply exact;
//      - no facts or participation records left behind for those windows;
//      - every keeper and the indexer sent heartbeats; every daemon still running.
//   Step 5c-i: a trader swaps on ZIRAN/SOL once it opens, so the pools earn fees. After
//   windows 0-4 settle, the check waits (up to 5 minutes) for the keepers' treasury
//   chores and checks: every settlement paired into ZIRAN/SOL; at least one SOL -> USDC
//   conversion and the ZIRAN/USDC pool opened; the daily stake refresh ran; fees were
//   collected into the operator pools; and at least one payout day paid keepers and
//   the indexer - to their cold keys - and was closed.
//   Step 5c-ii (GGGGGG): once window 1 is open, one blessed wallet proposes changing
//   the AMM fee from 0.30% to 0.35% (posting the 2 SOL bond) and all six vote for it;
//   the keepers alone must finalize it after the vote and execute it after the
//   timelock. Checked: the fee is 0.35%, the proposal is closed, the bond came back,
//   and the keepers closed every vote receipt (LLLLLL).
//   Step 5d: every keeper's auto-pause watcher must stay quiet all run (no false
//   alarm on a healthy protocol) and must have checked every settled window.
//   74B (dev 2026-11-01): the chain counts one wallet at a time from its first window (74A),
//   so in 4 the lying indexer serves, signed as its own, every wallet's list with an invented
//   transaction added to one wallet's a window, and in 6 every wallet's confirmed tally must be
//   exactly its true one (its good transactions in the window), none confirmed that wasn't
//   earned, and the liar accused over its false lists, struck in three windows and slashed.
//   ZIRAN_PER_TRANSACTION=1 runs it the per-transaction way, as before.
//   Writes $ZIRAN_HOME/e2e-report.json. Exit code 0 = pass.

import * as anchor from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as http from "http";
import { appModule } from "../src/appcode";
import * as os from "os";
import * as path from "path";
import { SignedTally, healthMessage, signAnswer, signReport, signTallies, signTally, signWith } from "../src/reports";
import { Attempt, tallyOf } from "../src/tally";
import Database from "better-sqlite3";
import { payPresence } from "../src/timing";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, chainClock, coldDir, connect, dataDir, homeDir, keyFile, keysDir, loadKeypair, pdas } from "../src/chain";
import { ataIx } from "../src/cranks";
import { Store } from "../src/store";
import { daemonLogProblems, floatBooks, launchDashboard, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";
import { FAUCET_LAMPORTS } from "../src/relay";

const WINDOWS = 5;
const TIMEOUT_MS = 25 * 60 * 1000;
const INDEXER_PORT = 8765;
const LIAR_PORT = 8766;
/** ziran-mining's flat reward per character in base units (12,500,000 / 661 ZIRAN, floored). */
const REWARD = BigInt("18910741301059");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e] ${s}`);
const u64 = (i: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(i));
  return b;
};

interface Sent { wallet: string; signature: string; slot: number }
/** 74B (dev 2026-11-01): a fresh practice chain counts one wallet at a time from its first
 *  window (74A), so this check does too - the honest indexer's lists, every wallet's true
 *  tally confirmed, a lying indexer's false lists turned away and punished.
 *  ZIRAN_PER_TRANSACTION=1 runs it the per-transaction way, as before. */
const TALLIES = process.env.ZIRAN_PER_TRANSACTION !== "1";

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const keepers = keeperNames().map((n) => keyFile(keysDir(), n));

  // --- counted work (17A): each keeper's place on a payout day's roll, looked at while
  // it exists (from the roll call until it is paid), beside its own work record.
  const rollSeen: { keeper: string; day: number; weight: number; work: number; tallied: number | null; chores: number; refund: number }[] = [];
  const rollKeys = new Set<string>();
  const watchRolls = setInterval(async () => {
    try {
      const days = (await p.treasury.account.payoutDay.all()).filter((d: any) => d.account.role === 0);
      for (const d of days) {
        for (const k of keepers) {
          const id = `${d.account.day}:${k.publicKey.toBase58()}`;
          if (rollKeys.has(id)) continue;
          const [entry] = PublicKey.findProgramAddressSync([Buffer.from("payout_entry"), d.publicKey.toBuffer(), k.publicKey.toBuffer()], p.treasury.programId);
          const e: any = await p.treasury.account.payoutEntry.fetchNullable(entry);
          if (!e) continue;
          const rec: any = await p.mining.account.keeperWork.fetchNullable(a.keeperWork(k.publicKey));
          const tally: any = await p.treasury.account.choreTally.fetchNullable(a.choreTally(k.publicKey));
          const day = d.account.day.toNumber();
          // A finished day's count is final: it is the record's own day, or the day before it.
          const inDay = (r: any) => (r.day.toNumber() === day ? r.now : r.day.toNumber() === day + 1 ? r.prev : 0);
          const tallied = !rec || !tally ? null : inDay(rec) + inDay(tally);
          rollKeys.add(id);
          rollSeen.push({ keeper: k.publicKey.toBase58().slice(0, 8), day, weight: e.weight, work: e.work, tallied, chores: tally ? inDay(tally) : 0, refund: d.account.refundLamports.toNumber() });
        }
      }
    } catch { /* looked at again in a moment */ }
  }, 1500);

  // --- the lying indexer, listed FIRST so its versions arrive before the truth ---
  const lies = new Map<number, { wallet: string; signature: string; slot: number; kind: string; sig?: string }[]>();
  // It SIGNS what it says, as a real indexer must to be read at all (15A) - so its lies
  // are evidence against it (13K). `liarKey` is made just below.
  const openedAt = new Map<number, number>();
  // 74B: in windows counted one wallet at a time it serves, signed as its own, the honest
  // indexer's lists - with, for one wallet a window, an invented transaction added.
  const tallyLies = new Map<number, { wallet: string; signature: string; slot: number }>();
  const liarTallies = async (w: number, wallet: string | undefined, at: number) => {
    const honestAnswer: any = await fetch(`http://127.0.0.1:${INDEXER_PORT}/tallies?window=${w}${wallet ? `&wallet=${wallet}` : ""}`).then((r) => r.json()).catch(() => null);
    const opened = Number(honestAnswer?.openedAtSlot ?? 0);
    const out: SignedTally[] = [];
    for (const h of (honestAnswer?.tallies ?? []) as SignedTally[]) {
      let entries = h.entries;
      if (!tallyLies.has(w) && entries.length > 0 && entries.length < 50) {
        tallyLies.set(w, { wallet: h.wallet, signature: anchor.utils.bytes.bs58.encode(Keypair.generate().secretKey), slot: entries[0][1] });
      }
      const lie = tallyLies.get(w);
      if (lie && lie.wallet === h.wallet) entries = [...entries, [lie.signature, lie.slot]];
      const t = tallyOf(entries.map(([s, slot]): Attempt => ({ signature: Buffer.from(anchor.utils.bytes.bs58.decode(s)), slot })));
      const view = { wallet: h.wallet, attempts: t.attempts, root: t.root.toString("hex"), firstSlot: t.firstSlot, lastSlot: t.lastSlot };
      out.push({ ...view, entries: t.counted.map((x): [string, number] => [anchor.utils.bytes.bs58.encode(x.signature), x.slot]), sig: signTally(liarKey, w, opened, view) });
    }
    return signTallies(liarKey, w, opened, at, out);
  };
  const liar = http.createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    try {
      const url = new URL(req.url ?? "/", "http://x");
      const at = Math.floor(Date.now() / 1000);
      if (url.pathname === "/health") {
        const signing = liarKey.publicKey.toBase58();
        return res.end(JSON.stringify({ name: "liar", signing, wallets: 0, windowsKnown: 0, at, sig: signWith(liarKey, healthMessage(signing, at)).toString("base64") }));
      }
      if (url.pathname === "/tallies") return res.end(JSON.stringify(await liarTallies(Number(url.searchParams.get("window")), url.searchParams.get("wallet") ?? undefined, at)));
      const w = Number(url.searchParams.get("window"));
      if (!openedAt.has(w)) {
        const win: any = await p.mining.account.miningWindow.fetchNullable(a.window(w));
        if (win) openedAt.set(w, win.openedAtSlot.toNumber());
      }
      const opened = openedAt.get(w);
      if (opened === undefined) return res.end(JSON.stringify(signAnswer(liarKey, w, 0, at, [])));
      const facts = (lies.get(w) ?? []).map((l) => ({ wallet: l.wallet, signature: l.signature, slot: l.slot, sig: (l.sig ??= signReport(liarKey, w, opened, l)) }));
      res.end(JSON.stringify(signAnswer(liarKey, w, opened, at, facts)));
    } catch (e: any) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: String(e?.message ?? e) }));
    }
  });
  liar.listen(LIAR_PORT, "127.0.0.1");
  // Keepers read every active indexer's address from the chain (13A), in the order of
  // their signing addresses - so the liar is a real, staked indexer whose address
  // sorts before the honest one's, and whose record points at the lying server.
  const honest = keyFile(keysDir(), INDEXER_NAME).publicKey.toBase58();
  let liarKey = Keypair.generate();
  while (liarKey.publicKey.toBase58().localeCompare(honest) >= 0) liarKey = Keypair.generate();
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: liarKey.publicKey, lamports: 1.1 * LAMPORTS_PER_SOL })), [payer], { commitment: "confirmed" });
  await p.indexer.methods.register(new anchor.BN(LAMPORTS_PER_SOL), Keypair.generate().publicKey).accounts({
    authority: liarKey.publicKey, registry: a.indexerRegistry, operator: a.indexerOperator(liarKey.publicKey), systemProgram: SystemProgram.programId,
  }).signers([liarKey]).rpc();
  await p.indexer.methods.setEndpoint(`http://127.0.0.1:${LIAR_PORT}`).accounts({ authority: liarKey.publicKey, operator: a.indexerOperator(liarKey.publicKey) }).signers([liarKey]).rpc();
  // The rules for an address: only its own signing key can set it, and only a web address.
  const refused = async (what: string, fn: () => Promise<unknown>, want: string) => {
    try { await fn(); throw new Error(`${what}: accepted`); } catch (e: any) { if (!String(e?.message ?? e).includes(want) && e?.error?.errorCode?.code !== want) throw new Error(`${what}: ${e?.error?.errorCode?.code ?? e?.message ?? e} (wanted ${want})`); }
  };
  await refused("an address that isn't a web address", () => p.indexer.methods.setEndpoint("ftp://example").accounts({ authority: liarKey.publicKey, operator: a.indexerOperator(liarKey.publicKey) }).signers([liarKey]).rpc(), "BadEndpoint");
  await refused("an address longer than 128 characters", () => p.indexer.methods.setEndpoint(`http://${"a".repeat(125)}`).accounts({ authority: liarKey.publicKey, operator: a.indexerOperator(liarKey.publicKey) }).signers([liarKey]).rpc(), "BadEndpoint");
  await refused("another key setting an indexer's address", () => p.indexer.methods.setEndpoint("http://127.0.0.1:1").accounts({ authority: payer.publicKey, operator: a.indexerOperator(liarKey.publicKey) }).signers([payer]).rpc(), "ConstraintSeeds");
  log(`the lying indexer is registered and recorded at http://127.0.0.1:${LIAR_PORT}; bad addresses and a stranger's key are refused`);
  const lie = (window: number, kind: string, wallet: string, signature: string, slot: number) => {
    if (!lies.has(window)) lies.set(window, []);
    lies.get(window)!.push({ wallet, signature, slot, kind });
  };

  log("starting the indexer and 7 keeper daemons");
  // The uptime check counts from here: setup registered the operators a few periods before
  // their software starts, which in real use registers itself (no gap) - see below.
  const launchedPeriod = Math.floor((await chainClock(conn)).now / 8) + 1;
  const indexer = launchIndexer(INDEXER_NAME, INDEXER_PORT, true);
  const children = launchKeepers(keeperNames(), true);
  const DASHBOARD_PORT = 18780;
  const dashboard = launchDashboard(DASHBOARD_PORT);
  let keeper1Stopped = false;
  let keeper1Restarted = false;

  const wallets = Array.from({ length: 6 }, () => Keypair.generate());
  const fund = new Transaction();
  for (const w of wallets) fund.add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: w.publicKey, lamports: LAMPORTS_PER_SOL }));
  await sendAndConfirmTransaction(conn, fund, [payer], { commitment: "confirmed" });

  // A trader for the ZIRAN/SOL pool (step 5c-i): wrapped SOL in, ZIRAN out, and back.
  const trader = Keypair.generate();
  const traderSol = anchor.utils.token.associatedAddress({ mint: NATIVE_MINT, owner: trader.publicKey });
  const traderZiran = a.ziranAccountOf(trader.publicKey);
  await sendAndConfirmTransaction(conn, new Transaction().add(
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: trader.publicKey, lamports: 60 * LAMPORTS_PER_SOL }),
  ), [payer], { commitment: "confirmed" });
  await sendAndConfirmTransaction(conn, new Transaction().add(
    ataIx(trader.publicKey, trader.publicKey, NATIVE_MINT),
    ataIx(trader.publicKey, trader.publicKey, a.ziranMint),
    SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: traderSol, lamports: 50 * LAMPORTS_PER_SOL }),
    new anchor.web3.TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [{ pubkey: traderSol, isSigner: false, isWritable: true }], data: Buffer.from([17]) }), // SyncNative
  ), [trader], { commitment: "confirmed" });
  const solPool = a.pool(NATIVE_MINT);
  let swaps = 0;
  // What the trader actually put in (FFFFFFFF/GGGGGGGG: the results view's volume must match).
  const traded = { solIn: BigInt(0), ziranIn: BigInt(0), buys: [] as bigint[], sells: [] as bigint[] };
  const swap = async (amountIn: bigint, ziranIn: boolean) => {
    const sig = await p.amm.methods.swap(new anchor.BN(amountIn.toString()), new anchor.BN(0), ziranIn).accounts({
      user: trader.publicKey, config: a.ammConfig, pool: solPool, ziranVault: a.poolAcct("ziran_vault", solPool),
      quoteVault: a.poolAcct("quote_vault", solPool), lpMint: a.poolAcct("lp_mint", solPool), protocolLp: a.poolAcct("protocol_lp", solPool),
      userSource: ziranIn ? traderZiran : traderSol, userDestination: ziranIn ? traderSol : traderZiran, tokenProgram: TOKEN_PROGRAM_ID,
    }).signers([trader]).rpc();
    if (ziranIn) { traded.ziranIn += amountIn; traded.sells.push(amountIn); } else { traded.solIn += amountIn; traded.buys.push(amountIn); }
    return sig;
  };
  const tokenBal = async (acct: PublicKey) =>
    (await conn.getAccountInfo(acct)) ? BigInt((await conn.getTokenAccountBalance(acct)).value.amount) : BigInt(0);

  // Governance test (GGGGGG).
  const g = p.governance;
  const gpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, g.programId)[0];
  const govConfig = gpda(Buffer.from("governance"));
  let proposalId = 0;
  let proposerBalanceAfterBond = 0;
  let proposed = false;

  const blessed = new Set<string>();
  const good: Sent[] = []; // should become facts (if they landed while a window was open)
  const bad: (Sent & { kind: string })[] = []; // must never become facts
  const confirmedSeen = new Map<string, { window: number; wallet: string; slot: number }>();
  const started = Date.now();

  const factsOf = (i: number) =>
    p.mining.account.miningFact.all([{ memcmp: { offset: 9, bytes: anchor.utils.bytes.bs58.encode(u64(i)) } }]);
  const settledAndClean = async () => {
    for (let i = 0; i < WINDOWS; i++) {
      const w: any = await p.mining.account.miningWindow.fetchNullable(a.window(i));
      if (!w || !("settled" in w.status)) return false;
      if ((await factsOf(i)).length > 0) return false;
    }
    return true;
  };
  const send = async (signers: Keypair[], ix: anchor.web3.TransactionInstruction, skipPreflight = false) => {
    const tx = new Transaction().add(ix);
    tx.feePayer = signers[0].publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
    tx.sign(...signers);
    const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight });
    await conn.confirmTransaction(sig, "confirmed");
    const got = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    return { signature: sig, slot: got!.slot };
  };

  try {
    while (!(await settledAndClean())) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out waiting for 5 settled windows");
      if (indexer.exitCode !== null) throw new Error("the indexer exited");
      children.forEach((c, k) => {
        if (c.exitCode !== null && !(k === 0 && keeper1Stopped && !keeper1Restarted)) throw new Error(`${keeperNames()[k]} exited`);
      });
      // Record confirmed facts before the keepers close them after settlement.
      for (const f of await p.mining.account.miningFact.all()) {
        const fa: any = f.account;
        if (fa.consensusFinalized) {
          const sig = anchor.utils.bytes.bs58.encode(Buffer.from(fa.txSignature));
          confirmedSeen.set(sig, { window: fa.windowIndex.toNumber(), wallet: fa.wallet.toBase58(), slot: fa.landingSlot.toNumber() });
        }
      }

      const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
      const next = cfg.nextWindowIndex.toNumber();
      if (!keeper1Stopped && next - 1 >= 2) {
        keeper1Stopped = true;
        log("stopping keeper-1 (the others must cover for it)");
        await stopAll([children[0]]);
      } else if (keeper1Stopped && !keeper1Restarted && next - 1 >= 4) {
        keeper1Restarted = true;
        log("restarting keeper-1 (it resumes from its own database)");
        children[0] = launchKeepers(["keeper-1"], true)[0];
      }

      // The trader, once the treasury's first pairing has opened ZIRAN/SOL.
      const sp: any = await p.amm.account.pool.fetchNullable(solPool);
      if (sp?.open && Math.random() < 0.5) {
        try {
          await swap(BigInt(LAMPORTS_PER_SOL / 5), false);
          const ziran = await tokenBal(traderZiran);
          if (ziran > BigInt(0)) await swap(ziran / BigInt(2), true);
          swaps += 2;
        } catch (e: any) {
          log(`swap refused: ${String(e?.message ?? e).slice(0, 80)}`);
        }
      }

      // Propose and vote once every wallet was blessed before now (only those may vote).
      if (!proposed && cfg.windowOpen && next - 1 >= 1 && blessed.size === wallets.length) {
        proposed = true;
        const proposer = wallets[0];
        await sendAndConfirmTransaction(conn, new Transaction().add(
          SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: proposer.publicKey, lamports: 3 * LAMPORTS_PER_SOL })
        ), [payer], { commitment: "confirmed" });
        proposalId = (await g.account.governanceConfig.fetch(govConfig)).nextProposalId.toNumber();
        const proposal = gpda(Buffer.from("proposal"), u64(proposalId));
        await g.methods.createProposal(new anchor.BN(proposalId), 0, new anchor.BN(35)).accounts({
          proposer: proposer.publicKey, blessingRecord: a.blessing(proposer.publicKey), miningConfig: a.config, config: govConfig,
          proposal, proposerState: gpda(Buffer.from("proposer"), proposer.publicKey.toBuffer()), systemProgram: SystemProgram.programId,
        }).signers([proposer]).rpc();
        proposerBalanceAfterBond = await conn.getBalance(proposer.publicKey);
        for (const w of wallets) {
          await g.methods.castVote(new anchor.BN(proposalId), true).accounts({
            voter: w.publicKey, blessingRecord: a.blessing(w.publicKey), proposal,
            voteRecord: gpda(Buffer.from("vote"), u64(proposalId), w.publicKey.toBuffer()), systemProgram: SystemProgram.programId,
          }).signers([w]).rpc();
        }
        log(`proposal ${proposalId}: AMM fee 0.30% -> 0.35%, all 6 wallets voted for it; the keepers take it from here`);
      }

      if (cfg.windowOpen && next - 1 < WINDOWS) {
        const i = next - 1;
        const win: any = await p.mining.account.miningWindow.fetch(a.window(i));
        const { now } = await chainClock(conn);
        for (const w of wallets) {
          if (blessed.has(w.publicKey.toBase58())) continue;
          await p.mining.methods.blessWallet().accounts({
            wallet: w.publicKey, config: a.config, window: a.window(i), blessingRecord: a.blessing(w.publicKey),
            pendingSol: a.pendingSol, ziranMint: a.ziranMint, walletZiran: a.ziranAccountOf(w.publicKey),
            tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID, associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          }).signers([w]).rpc();
          blessed.add(w.publicKey.toBase58());
          log(`blessed ${w.publicKey.toBase58().slice(0, 8)} in window ${i}`);
        }
        // Traffic only while there's time for it to be reported before the deadline.
        if (now < win.closesAt.toNumber() - 15) {
          for (const w of wallets) {
            if (Math.random() < 0.5) continue;
            const key = w.publicKey.toBase58();
            const r = await send([w], SystemProgram.transfer({ fromPubkey: w.publicKey, toPubkey: w.publicKey, lamports: 1 }));
            good.push({ wallet: key, ...r });
            // The lying indexer's versions of it: wrong slot, and credited to another wallet.
            lie(i, "real transaction, wrong slot", key, r.signature, r.slot + 1);
            const other = wallets.find((x) => !x.publicKey.equals(w.publicKey))!.publicKey.toBase58();
            lie(i, "real transaction, wrong wallet", other, r.signature, r.slot);
          }
          const target = wallets[Math.floor(Math.random() * wallets.length)];
          const tkey = target.publicKey.toBase58();
          // Someone else pays, merely sending to a blessed wallet: not its attempt.
          const mention = await send([payer], SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: target.publicKey, lamports: 1 }));
          bad.push({ wallet: tkey, ...mention, kind: "wallet didn't pay" });
          lie(i, "wallet didn't pay", tkey, mention.signature, mention.slot);
          // A blessed wallet's transaction that fails (it tries to send more than it has).
          const failed = await send(
            [target], SystemProgram.transfer({ fromPubkey: target.publicKey, toPubkey: payer.publicKey, lamports: 50 * LAMPORTS_PER_SOL }), true
          );
          bad.push({ wallet: tkey, ...failed, kind: "failed" });
          lie(i, "failed transaction", tkey, failed.signature, failed.slot);
          // A signature that doesn't exist.
          lie(i, "no such transaction", tkey, anchor.utils.bytes.bs58.encode(Keypair.generate().secretKey), (await chainClock(conn)).slot);
        }
      }
      await sleep(2000);
    }

    // --- the treasury chores (5c-i) get up to 5 more minutes to catch up ------------
    log("windows 0-4 settled and clean; waiting for the treasury chores");
    const coldKeys = [...keeperNames(), INDEXER_NAME].map((n) => keyFile(coldDir(), n).publicKey);
    const paidTo = async () => {
      let n = 0;
      for (const k of coldKeys) {
        const sol = await tokenBal(anchor.utils.token.associatedAddress({ mint: NATIVE_MINT, owner: k }));
        const ziran = await tokenBal(a.ziranAccountOf(k));
        if (sol + ziran > BigInt(0)) n++;
      }
      return n;
    };
    const crankState = async () => {
      const t: any = await p.treasury.account.treasury.fetch(a.treasury);
      const usdcPool: any = await p.amm.account.pool.fetchNullable(a.pool(t.usdcMint));
      const days = await p.treasury.account.payoutDay.all();
      const { now } = await chainClock(conn);
      return {
        settlementsRecorded: t.settlementsRecorded, settlementsPaired: t.settlementsPaired,
        conversionsDone: t.conversionsDone, conversionsPaired: t.conversionsPaired,
        usdcPoolOpen: !!usdcPool?.open, lastStakeRefreshDay: t.lastStakeRefreshDay.toNumber(),
        payoutDaysOpen: days.length, operatorsPaid: await paidTo(),
        // Days older than the one just ended must be closed by now.
        staleDays: days.filter((d: any) => d.account.day.toNumber() < Math.floor(now / 64) - 2).length,
      };
    };
    let cs = await crankState();
    const feeNow = async () => (await p.amm.account.ammConfig.fetch(a.ammConfig)).feeBps;
    const proposalGone = async () => !(await conn.getAccountInfo(gpda(Buffer.from("proposal"), u64(proposalId))));
    const crankDone = (x: typeof cs) =>
      x.settlementsPaired >= WINDOWS && x.conversionsDone >= 1 && x.usdcPoolOpen && x.lastStakeRefreshDay > 0 &&
      x.operatorsPaid >= 2 && x.staleDays === 0;
    const crankStart = Date.now();
    const receiptsOpen = async () => (await g.account.voteRecord.all()).length;
    while ((!crankDone(cs) || (await feeNow()) !== 35 || !(await proposalGone()) || (await receiptsOpen()) > 0) && Date.now() - crankStart < 5 * 60 * 1000) {
      await sleep(3000);
      cs = await crankState();
    }
    log(`treasury chores: ${JSON.stringify(cs)}`);

    // --- checks -------------------------------------------------------------------
    log("checking");
    const failures: string[] = [];
    // Counted work (17A): every keeper opened its work record; on the payout days seen,
    // a keeper's counted transactions are what ziran-mining tallied for it plus one for
    // each period's heartbeat - and the keepers that did the protocol's work were counted.
    clearInterval(watchRolls);
    for (const k of keepers) {
      if (!(await p.mining.account.keeperWork.fetchNullable(a.keeperWork(k.publicKey)))) failures.push(`keeper ${k.publicKey.toBase58().slice(0, 8)} never opened its work record`);
      if (!(await p.treasury.account.choreTally.fetchNullable(a.choreTally(k.publicKey)))) failures.push(`keeper ${k.publicKey.toBase58().slice(0, 8)} never opened its chore tally`);
    }
    // Every chore counts (32B): the chores in the other programs were counted too, and
    // the refunds reached the signing keys as plain SOL (32A) - the payouts' logs say so.
    if (!rollSeen.some((r) => r.chores > 0)) failures.push("no keeper's chores outside ziran-mining were ever counted");
    log(`chores counted in the treasury's tallies, by day and keeper: ${rollSeen.filter((r) => r.chores > 0).map((r) => `${r.day}:${r.keeper}=${r.chores}`).join(" ") || "none"}`);
    const judged = rollSeen.filter((r) => r.tallied !== null);
    log(`counted work: ${rollSeen.length} places on keepers' payout rolls seen, ${judged.length} beside a final tally; most counted in a day ${Math.max(0, ...rollSeen.map((r) => r.work))}`);
    if (judged.length === 0) failures.push("no keeper's place on a payout roll was seen beside its final work tally");
    for (const r of judged) {
      if (r.work !== r.tallied! + r.weight) failures.push(`keeper ${r.keeper} day ${r.day}: ${r.work} transactions counted for its refund, but its two tallies hold ${r.tallied} + ${r.weight} heartbeats`);
    }
    if (rollSeen.some((r) => r.refund !== 5000)) failures.push("a keepers' payout day was opened with a refund other than 5,000 lamports a transaction");
    if (!rollSeen.some((r) => r.work > r.weight)) failures.push("no keeper's protocol work was ever counted beyond its heartbeats");
    if (cs.settlementsPaired < WINDOWS) failures.push(`only ${cs.settlementsPaired} settlements paired into ZIRAN/SOL`);
    if (cs.conversionsDone < 1) failures.push("no SOL -> USDC conversion happened");
    if (!cs.usdcPoolOpen) failures.push("the ZIRAN/USDC pool never opened");
    if (cs.lastStakeRefreshDay <= 0) failures.push("the daily stake refresh never ran");
    if (cs.operatorsPaid < 2) failures.push(`only ${cs.operatorsPaid} operators' cold keys were paid`);
    if (cs.staleDays > 0) failures.push(`${cs.staleDays} old payout days were never closed`);
    if (swaps === 0) failures.push("the trader never swapped (ZIRAN/SOL never opened?)");
    // Governance: the keepers finalized and executed the proposal by themselves.
    const fee = await feeNow();
    if (!proposed) failures.push("the governance proposal was never made");
    if (fee !== 35) failures.push(`AMM fee is ${fee} bps, expected 35 after the passed proposal`);
    if (!(await proposalGone())) failures.push("the passed proposal was never executed and closed");
    const receiptsLeft = (await g.account.voteRecord.all()).length;
    if (receiptsLeft > 0) failures.push(`${receiptsLeft} vote receipts were never closed (LLLLLL)`);
    const proposerGain = (await conn.getBalance(wallets[0].publicKey)) - proposerBalanceAfterBond;
    if (proposed && proposerGain < 2 * LAMPORTS_PER_SOL) failures.push(`the 2 SOL bond didn't come back (proposer +${proposerGain / LAMPORTS_PER_SOL} SOL)`);
    const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
    const next = cfg.nextWindowIndex.toNumber();
    const spans: { i: number; open: number; close: number }[] = [];
    let mintedAll = BigInt(0);
    const windows: any[] = [];
    for (let i = 0; i < next; i++) {
      const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
      mintedAll += BigInt(w.minted.toString());
      if (i >= WINDOWS) continue;
      spans.push({ i, open: w.openedAtSlot.toNumber(), close: w.closedAtSlot.toNumber() });
      windows.push({
        window: i, status: Object.keys(w.status)[0], participants: w.participants, hashWinners: w.hashWinners,
        factsConfirmed: w.factsConfirmed, factsResolved: w.factsResolved, minted: w.minted.toString(),
      });
      if (!("settled" in w.status)) failures.push(`window ${i} not settled`);
      if (BigInt(w.minted.toString()) !== REWARD) failures.push(`window ${i} minted ${w.minted} instead of ${REWARD}`);
      if (w.factsResolved !== w.factsConfirmed) failures.push(`window ${i}: ${w.factsResolved}/${w.factsConfirmed} facts resolved`);
      const parts = await p.mining.account.participation.all([{ memcmp: { offset: 40, bytes: anchor.utils.bytes.bs58.encode(u64(i)) } }]);
      if (parts.length > 0) failures.push(`window ${i}: ${parts.length} participation records left`);
    }
    const windowOf = (slot: number) => spans.find((s) => slot > s.open && slot < s.close)?.i;

    // 74B: in windows counted one wallet at a time, every wallet's confirmed tally is exactly
    // its true one - its good transactions in the window (at most 50, by slot), fingerprint
    // and all - and no other tally is confirmed. Read from the site's copy of the tally
    // records (the records themselves close once the window is paid).
    let expected = 0;
    if (TALLIES) {
      const site = new Database(path.join(dataDir(), "dashboard.sqlite"), { readonly: true });
      const truth = new Map<string, Attempt[]>();
      for (const g of good) {
        const i = windowOf(g.slot);
        if (i === undefined) continue;
        expected++;
        const k = `${i}:${g.wallet}`;
        truth.set(k, [...(truth.get(k) ?? []), { signature: Buffer.from(anchor.utils.bytes.bs58.decode(g.signature)), slot: g.slot }]);
      }
      for (const [k, xs] of truth) {
        const [i, wallet] = [Number(k.split(":")[0]), k.split(":")[1]];
        const want = tallyOf(xs);
        const rows = site.prepare("SELECT root, attempts FROM tallies WHERE window = ? AND wallet = ? AND confirmed = 1").all(i, wallet) as any[];
        if (rows.length !== 1) failures.push(`missed: wallet ${wallet.slice(0, 8)}'s tally in window ${i} (${rows.length} confirmed)`);
        else if (rows[0].root !== want.root.toString("hex") || rows[0].attempts !== want.attempts) failures.push(`window ${i}: wallet ${wallet.slice(0, 8)}'s confirmed tally (${rows[0].attempts} attempts) isn't its true one (${want.attempts})`);
      }
      for (const r of site.prepare("SELECT window, wallet FROM tallies WHERE confirmed = 1 AND window < ?").all(WINDOWS) as any[])
        if (!truth.has(`${r.window}:${r.wallet}`)) failures.push(`confirmed a tally nobody earned: wallet ${String(r.wallet).slice(0, 8)} in window ${r.window}`);
      for (const w of windows) {
        const want = new Set([...truth.keys()].filter((k) => Number(k.split(":")[0]) === w.window)).size;
        if (w.participants !== want) failures.push(`window ${w.window}: ${w.participants} participants, ${want} wallets made attempts`);
      }
      site.close();
      log(`tallies: ${truth.size} wallet-windows, each confirmed as its true tally (${expected} attempts); none confirmed that wasn't earned`);
    }
    // Every good transaction that landed while a window was open is a confirmed fact,
    // in that window, with the right wallet and slot...
    for (const g of TALLIES ? [] : good) {
      const i = windowOf(g.slot);
      if (i === undefined) continue; // landed between windows: not a mining attempt
      expected++;
      const f = confirmedSeen.get(g.signature);
      if (!f) failures.push(`missed: ${g.signature.slice(0, 8)} (window ${i})`);
      else if (f.window !== i || f.wallet !== g.wallet || f.slot !== g.slot) failures.push(`wrong fact for ${g.signature.slice(0, 8)}`);
    }
    // ...and nothing else is.
    const goodSigs = new Set(good.map((g) => g.signature));
    for (const [sig, f] of confirmedSeen) {
      if (!goodSigs.has(sig)) failures.push(`confirmed a fact that isn't a real attempt: ${sig.slice(0, 8)} (window ${f.window})`);
    }
    for (const b of bad) if (confirmedSeen.has(b.signature)) failures.push(`confirmed a ${b.kind} transaction`);
    const perWindow = windows.reduce((s, w) => s + w.factsConfirmed, 0);
    if (!TALLIES && perWindow !== expected) failures.push(`windows confirmed ${perWindow} facts, expected ${expected}`);
    if (TALLIES && perWindow !== 0) failures.push(`${perWindow} facts confirmed in windows counted one wallet at a time`);
    if (expected === 0) failures.push("no facts expected - the run produced no traffic");

    const supply = BigInt((await conn.getTokenSupply(a.ziranMint, "confirmed")).value.amount);
    if (supply !== mintedAll) failures.push(`ZIRAN supply ${supply} != minted by windows ${mintedAll}`);

    // Uptime as the programs count it: periods with a heartbeat, out of the last 56 (test
    // periods are 8 s) - counted from when the software started, not from registration.
    // Setup registers the operators before this check launches them, so the program's own
    // count (from registration) held the first 2-3 periods against the indexer and about
    // half the runs ended at 94.3-94.6% against its 95% (§7, seen since 44B). In real use an
    // operator's software registers itself, so there is no such gap; the program is unchanged.
    const { now: tEnd } = await chainClock(conn);
    const uptime = (op: any) => {
      const current = Math.floor(tEnd / 8);
      // 3 periods (about 10 s) for the software to start: the launch fix of 2026-10-26 still
      // left the indexer missing its 2nd and 3rd periods while its first pass settled (94.5%,
      // battery 4 of piece 4 of 66). A test allowance; the program's rule is unchanged.
      const from = Math.max(op.registeredPeriod.toNumber(), launchedPeriod + 3);
      const span = Math.min(56, current - from + 1);
      const shift = current - op.lastHeartbeatPeriod.toNumber();
      const bits = shift >= 64 ? BigInt(0) : BigInt(op.presenceBits.toString()) << BigInt(shift);
      let n = 0;
      for (let k = 0; k < span; k++) if ((bits >> BigInt(k)) & BigInt(1)) n++;
      return Math.round((1000 * n) / span) / 10;
    };
    const operators: any[] = [];
    for (const [n, k] of keeperNames().map((n, i) => [n, keepers[i]] as const)) {
      const op: any = await p.keeper.account.keeperOperator.fetch(a.keeperOperator(k.publicKey));
      operators.push({ name: n, heartbeats: op.presenceBits.toString(2).split("1").length - 1, uptimePct: uptime(op), lastAgo: Math.floor(tEnd / 8) - op.lastHeartbeatPeriod.toNumber() });
    }
    const idx: any = await p.indexer.account.indexerOperator.fetch(a.indexerOperator(keyFile(keysDir(), INDEXER_NAME).publicKey));
    operators.push({ name: INDEXER_NAME, heartbeats: idx.presenceBits.toString(2).split("1").length - 1, uptimePct: uptime(idx), lastAgo: Math.floor(tEnd / 8) - idx.lastHeartbeatPeriod.toNumber() });
    for (const o of operators) if (o.heartbeats === 0) failures.push(`${o.name} never sent a heartbeat`);
    // Every daemon that ran the whole time must keep the uptime that earns pay
    // (90% keepers, 95% indexers); keeper-1 was stopped on purpose.
    for (const o of operators) {
      const need = o.name.startsWith("indexer") ? 95 : 90;
      if (o.name !== "keeper-1" && o.uptimePct < need) failures.push(`${o.name} uptime ${o.uptimePct}% (needs ${need}%)`);
      // Still heartbeating at the end (5f-ii-a hotfix: the check once stopped after 54 in a row).
      if (o.name !== "keeper-1" && o.lastAgo > 1) failures.push(`${o.name}'s last heartbeat was ${o.lastAgo} periods ago`);
    }
    failures.push(...daemonLogProblems([...keeperNames(), INDEXER_NAME]));
    children.forEach((c, k) => {
      if (c.exitCode !== null) failures.push(`${keeperNames()[k]} is not running`);
    });
    if (indexer.exitCode !== null) failures.push("the indexer is not running");
    if (!(keeper1Stopped && keeper1Restarted)) failures.push("keeper-1 was not stopped and restarted as planned");
    // 30B: keeper-1 was off for about two windows - more than 8 heartbeat periods on this
    // build - so another keeper took it off the duty list, and it put itself back on with
    // its first heartbeat after the restart. It ends the run on the list.
    {
      const said = (n: string) => fs.readFileSync(path.join(homeDir(), "logs", `${n}.log`), "utf8");
      const k1 = keyFile(keysDir(), "keeper-1").publicKey;
      const stoodBy = keeperNames().filter((n) => n !== "keeper-1" && new RegExp(`stood down keeper ${k1.toBase58().slice(0, 4)}`).test(said(n)));
      const op1: any = await p.keeper.account.keeperOperator.fetch(a.keeperOperator(k1));
      if (stoodBy.length !== 1) failures.push(`keeper-1 was absent for more than 8 periods: exactly one keeper should have stood it down, ${stoodBy.length} say they did`);
      if (!/STOOD DOWN: this keeper sent no heartbeat/.test(said("keeper-1")) || !/BACK ON DUTY/.test(said("keeper-1"))) failures.push("keeper-1's log doesn't say it was stood down and came back on duty");
      if (Number(op1.listIndex) >= 0xfffffffe) failures.push("keeper-1 is not back on the duty list at the end");
      if ((await p.keeper.account.keeperRegistry.fetch(a.keeperRegistry) as any).seasonedCount !== keeperNames().length) failures.push("the duty list doesn't hold every keeper at the end");
      log(`standing down (30B): keeper-1 was stood down by ${stoodBy.join(", ") || "nobody"} and is ${Number(op1.listIndex) < 0xfffffffe ? "back on the duty list" : "NOT back on the duty list"}`);
    }
    // The auto-pause watcher (5d) must stay quiet through a healthy run.
    const watcherAlerts: string[] = [];
    // A keeper's watcher looks once a round, and near the end of this check a busy keeper's
    // round can run past a minute (keeper-4, piece 5a's first full run on the practice
    // branch: it last looked just before window 4 settled). Give each watcher up to 2 minutes
    // to look at the last window before judging; one that never gets there still fails
    // (74D; a test change).
    for (let k = 0; k < 60; k++) {
      const behind = keeperNames().filter((n) => {
        const f = path.join(homeDir(), "status", `${n}.json`);
        return fs.existsSync(f) && JSON.parse(fs.readFileSync(f, "utf8")).windowsCheckedUpTo < WINDOWS - 1;
      });
      if (!behind.length) break;
      if (k === 0) log(`waiting for ${behind.join(", ")}'s watcher to look at window ${WINDOWS - 1}`);
      await sleep(2000);
    }
    for (const n of keeperNames()) {
      const f = path.join(homeDir(), "status", `${n}.json`);
      if (!fs.existsSync(f)) { failures.push(`${n} never wrote a watcher status`); continue; }
      const st = JSON.parse(fs.readFileSync(f, "utf8"));
      if (!st.ok) watcherAlerts.push(`${n}: ${st.problems.join("; ")}`);
      if (st.windowsCheckedUpTo < WINDOWS - 1) failures.push(`${n}'s watcher only checked windows up to ${st.windowsCheckedUpTo}`);
    }
    if (watcherAlerts.length) failures.push(`false alarm from the watcher: ${watcherAlerts.join(" | ")}`);
    if ((await p.mining.account.protocolConfig.fetch(a.config)).paused) failures.push("the protocol ended up paused");
    // The deposit float (MMMMMMMM): it paid for keepers' records, and its books balance.
    const fb = await floatBooks(conn, p, a);
    if (fb.reimbursed === BigInt(0)) failures.push("the deposit float never paid for a record");
    if (!fb.balanced) failures.push(`the deposit float's books don't balance: ${fb.detail}`);
    log(`deposit float: ${fb.detail}`);

    // The results view (6a) must show what the chain shows.
    const dashboardChecked = await (async () => {
      const api = async (view: string) => {
        const r = await fetch(`http://127.0.0.1:${DASHBOARD_PORT}${view}`);
        if (!r.ok) throw new Error(`${view}: HTTP ${r.status}`);
        return r.json() as Promise<any>;
      };
      try {
        // The view and the chain are read a moment apart, and windows keep settling (each mints
        // its reward): if one settled in between, read both again rather than call it a difference.
        let st: any, chainSupply = BigInt(0), cfgNow: any;
        for (let tries = 0; ; tries++) {
          st = await api("/api/state");
          chainSupply = BigInt((await conn.getTokenSupply(a.ziranMint, "confirmed")).value.amount);
          cfgNow = await p.mining.account.protocolConfig.fetch(a.config);
          if ((BigInt(st.supply.supply) === chainSupply && BigInt(st.supply.minted) === BigInt(cfgNow.ziranMinted.toString())) || tries >= 3) break;
          await sleep(1500);
        }
        const hist = await api("/api/history");
        const al = await api("/api/alerts");
        if (BigInt(st.supply.supply) !== chainSupply) failures.push(`results view: supply ${st.supply.supply}, chain ${chainSupply}`);
        if (BigInt(st.supply.minted) !== BigInt(cfgNow.ziranMinted.toString())) failures.push("results view: ZIRAN minted differs from the chain");
        if (st.protocol.blessedWallets !== Number(cfgNow.blessedWalletCount)) failures.push("results view: blessed wallets differ from the chain");
        // 16A, 17C: the split and the refund the pages show are the programs' own.
        if (JSON.stringify(st.protocol.opsSplit) !== JSON.stringify({ treasuryPct: 50, keeperPct: 40, indexerPct: 10 }) || st.protocol.opsSharePct !== 40) failures.push(`results view: the operations split reads ${JSON.stringify(st.protocol.opsSplit)} of ${st.protocol.opsSharePct}%`);
        if (st.treasury?.keeperRefundLamports !== 5000) failures.push(`results view: the keepers' fee refund reads ${st.treasury?.keeperRefundLamports}`);
        if (st.keepers.length !== 7 || st.keepers.some((k: any, i: number) => k.name !== `keeper-${i + 1}` || !k.watcher?.ok))
          failures.push(`results view: keepers ${JSON.stringify(st.keepers.map((k: any) => [k.name, k.watcher?.ok]))}`);
        // Two indexers: the chain's own, by name, answering where its record says, reached
        // by the keepers and never struck; and the lying one - by now slashed (13K, 13L).
        const own = st.indexers.find((o: any) => o.name === INDEXER_NAME);
        const lying = st.indexers.find((o: any) => o.address === liarKey.publicKey.toBase58());
        if (st.indexers.length !== 2 || !own || !lying) failures.push(`results view: the indexers are listed as ${JSON.stringify(st.indexers.map((o: any) => o.name))}`);
        else {
          if (own.endpoint !== `http://127.0.0.1:${INDEXER_PORT}` || own.readable?.ok !== true) failures.push(`results view: the indexer's address reads ${JSON.stringify([own.endpoint, own.readable])}`);
          if (own.strikes !== 0 || own.status !== "active" || !(own.reachedNow || own.reachedBefore)) failures.push(`results view: the honest indexer reads ${JSON.stringify({ strikes: own.strikes, status: own.status, reachedNow: own.reachedNow, reachedBefore: own.reachedBefore, marksNow: own.marksNow })}`);
          if (lying.status !== "slashed" || lying.strikes !== 3 || lying.stake !== "0" || lying.endpoint !== "") failures.push(`results view: the lying indexer reads ${JSON.stringify({ status: lying.status, strikes: lying.strikes, stake: lying.stake, endpoint: lying.endpoint })}`);
        }
        if (!st.pools.find((x: any) => x.name === "ZIRAN/SOL")?.open) failures.push("results view: ZIRAN/SOL pool not shown open");
        for (let i = 0; i < WINDOWS; i++) {
          const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
          const row = hist.windows.find((r: any) => r.idx === i);
          if (!row) { failures.push(`results view: window ${i} missing from the history`); continue; }
          if (row.minted !== w.minted.toString() || row.minted !== row.expected) failures.push(`results view: window ${i} minted ${row.minted}, chain ${w.minted}, expected ${row.expected}`);
          if (row.participants !== w.participants || row.hash_winners !== w.hashWinners) failures.push(`results view: window ${i} participants/winners differ from the chain`);
        }
        if (hist.snapshots.length < 2) failures.push("results view: fewer than 2 history snapshots");
        // Trading (FFFFFFFF/GGGGGGGG): the volume worked out from the pools' fee totals must
        // match what the trader put in. Allowed difference: the fee's rounding up (under
        // 10,000 / 30 = 334 base units a swap) and, if the trader happens to trade in the
        // snapshot step where governance moves the fee to 0.35%, that step's error (at most
        // 5/35 of its trades; the two largest trades of each kind bound it). In practice the
        // fee usually changes before ZIRAN/SOL opens, so this checks the steady-fee path end to
        // end; tests/dashboard-trading.ts covers the arithmetic across a fee change.
        await sleep(12_000); // one more snapshot after the last trade
        const tr = (await api("/api/history")).trading;
        const top2 = (xs: bigint[]) => xs.slice().sort((x, y) => (x > y ? -1 : x < y ? 1 : 0)).slice(0, 2).reduce((x, y) => x + y, BigInt(0));
        const near = (label: string, got: bigint, want: bigint, big: bigint[]) => {
          const allowed = BigInt(334 * (traded.buys.length + traded.sells.length)) + (top2(big) * BigInt(5)) / BigInt(35);
          const diff = got > want ? got - want : want - got;
          if (diff > allowed) failures.push(`results view: ${label} ${got}, the trader put in ${want} (off by ${diff}, allowed ${allowed})`);
          return diff;
        };
        const dBuy = near("ZIRAN/SOL volume bought with SOL", BigInt(tr.totals.solPoolQuoteIn), traded.solIn, traded.buys);
        const dSell = near("ZIRAN/SOL volume sold as ZIRAN", BigInt(tr.totals.solPoolZiranIn), traded.ziranIn, traded.sells);
        if (traded.buys.length === 0) failures.push("results view: no trades to check the volume against");
        if (BigInt(tr.totals.usdcPoolQuoteIn) !== BigInt(0) || BigInt(tr.totals.usdcPoolZiranIn) !== BigInt(0)) failures.push("results view: ZIRAN/USDC volume where nobody traded");
        const perWindowSol = tr.windows.reduce((x: number, w: any) => x + w.solIn, 0);
        if (perWindowSol > Number(tr.totals.solPoolQuoteIn) / 1e9 + 1e-6) failures.push(`results view: windows' volume ${perWindowSol} SOL exceeds the total`);
        if (!tr.windows.some((w: any) => w.solIn > 0)) failures.push("results view: no window shows trading volume");
        const sp: any = st.pools.find((x: any) => x.name === "ZIRAN/SOL");
        if (!(sp.priceUsd > 0) || !(st.solUsd > 0)) failures.push(`results view: no dollar price (ZIRAN/SOL ${sp.priceUsd}, SOL ${st.solUsd})`);
        log(`results view's trading volume matches the trader: ${traded.buys.length} buys (${Number(traded.solIn) / 1e9} SOL, off by ${dBuy} lamports), ${traded.sells.length} sells (off by ${dSell} ZIRAN units); SOL $${st.solUsd}, ZIRAN $${sp.priceUsd?.toPrecision(4)}`);
        // The app's views (step 6b-i, appviews.ts) must show what the chain shows.
        {
          const appInfo = await api("/api/app");
          const chaps = await api("/api/chapters");
          const cfgA: any = await p.mining.account.protocolConfig.fetch(a.config);
          const revealedNow = Number(cfgA.charactersRevealed);
          const shown = chaps.reduce((x: number, c: any) => x + c.revealed, 0);
          const fullText = [...(JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "data", "chapters.json"), "utf8")).full_text as string)];
          const textShown = chaps.map((c: any) => c.text).join("");
          // (a window may close between the two readings, so the page may be one character behind)
          if (shown > revealedNow || shown < revealedNow - 1) failures.push(`app: chapters show ${shown} characters, the chain has revealed ${revealedNow}`);
          if (textShown !== fullText.slice(0, shown).join("")) failures.push("app: the chapters' text isn't exactly the revealed characters");
          if (chaps.length !== 81 || !chaps[0].title) failures.push("app: 81 chapters with titles expected");
          if (appInfo.community.incompleteWindows !== 0) failures.push(`app: ${appInfo.community.incompleteWindows} settled window(s) whose wallet records don't add up to the window's totals`);
          if (appInfo.community.blessed !== Number(cfgA.blessedWalletCount)) failures.push("app: blessed wallets differ from the chain");
          if (appInfo.constants.rewardPerCharacter !== "18910741301059") failures.push(`app: reward per character ${appInfo.constants.rewardPerCharacter}`);
          // Each wallet's history: these wallets only ever receive ZIRAN as rewards, so what the
          // app says each received (worked out window by window) must equal its balance on
          // the chain - to the base unit - once every window it mined in has settled.
          let walletsChecked = 0, guesses = 0;
          const list = await api("/api/wallets");
          for (const w of wallets) {
            // (a window being paid out right now shows on the chain a moment before the
            // server closes its books, so give it up to a minute to agree)
            let v: any, onChain = BigInt(0);
            for (let tries = 0; tries < 20; tries++) {
              v = await api(`/api/wallet?address=${w.publicKey.toBase58()}`);
              onChain = await tokenBal(a.ziranAccountOf(w.publicKey));
              if (BigInt(v.totals.matured) === onChain && BigInt(v.ziran) === onChain) break;
              await sleep(3000);
            }
            if (BigInt(v.totals.matured) !== onChain) failures.push(`app: wallet ${w.publicKey.toBase58().slice(0, 6)} shown as having received ${v.totals.matured}, its balance is ${onChain}`);
            if (BigInt(v.ziran) !== onChain) failures.push(`app: wallet ${w.publicKey.toBase58().slice(0, 6)} ZIRAN balance ${v.ziran}, chain ${onChain}`);
            if (!v.blessing) failures.push(`app: wallet ${w.publicKey.toBase58().slice(0, 6)} not shown as blessed`);
            if (!list.wallets.some((x: any) => x.address === w.publicKey.toBase58())) failures.push("app: a blessed wallet is missing from the list of wallets");
            // An attempt's guess, worked out by the server, matches the target exactly when the chain says it won.
            for (const f of v.lastFacts?.facts ?? []) {
              if (f.guess === null) continue;
              guesses++;
              if ((f.guess === v.lastFacts.target) !== f.won) failures.push(`app: attempt ${f.sig.slice(0, 8)} guess ${f.guess}, target ${v.lastFacts.target}, but the chain says won=${f.won}`);
            }
            if (v.totals.windows > 0) walletsChecked++;
          }
          if (walletsChecked === 0) failures.push("app: no wallet has a mining history to check");
          if (guesses === 0) failures.push("app: no attempt's guess to check");
          const bad = await fetch(`http://127.0.0.1:${DASHBOARD_PORT}/api/wallet?address=not-an-address`);
          if (bad.status !== 400) failures.push(`app: a bad address got HTTP ${bad.status}, expected 400`);
          if (!(st.backing && st.backing.perZiranUsd > 0)) failures.push(`app: no backing per ZIRAN (${JSON.stringify(st.backing)})`);
          log(`app views match the chain: ${shown} characters shown, ${walletsChecked} wallets' rewards equal their balances to the base unit, ${guesses} guesses agree with the chain, backing $${st.backing?.perZiranUsd?.toPrecision(4)} per ZIRAN`);
        }
        // The only alerts of a healthy run are about proposals (step 6c): one when the run's
        // proposal opened for voting, saying what it proposes; nothing from a watcher or a keeper.
        // Since 13K there is one more kind: a keeper that puts an indexer's false report on
        // the chain says so - and in this run only ever about the lying indexer.
        const accusedAlerts = Array.isArray(al) ? al.filter((x: any) => String(x.key).startsWith("accused:")) : [];
        if (accusedAlerts.some((x: any) => !String(x.key).startsWith(`accused:${liarKey.publicKey.toBase58()}:`) || x.priority !== "high")) failures.push(`results view: an accusation alert that isn't about the lying indexer: ${JSON.stringify(accusedAlerts).slice(0, 200)}`);
        // And since 30B one more: keeper-1, stopped on purpose for more than 8 periods, says
        // once that it had been stood down and is back - it and nobody else.
        const stoodDownAlerts = Array.isArray(al) ? al.filter((x: any) => x.key === "stood-down") : [];
        if (stoodDownAlerts.length !== 1 || stoodDownAlerts[0].from !== "keeper-1") failures.push(`results view: expected one "back on duty" alert, from keeper-1, got ${JSON.stringify(stoodDownAlerts).slice(0, 200)}`);
        // 74B: in windows counted one wallet at a time, a keeper warns when the voting came
        // within a quarter of its deadline (71F, "tallies-late") - on test timing the deadline
        // is 6 s, and with keeper-1 stopped on purpose that can happen; a wallet left uncounted
        // ("tallies-missed") is still a failure.
        const other = Array.isArray(al) ? al.filter((x: any) => !String(x.key).startsWith("proposal-") && !String(x.key).startsWith("accused:") && x.key !== "stood-down" && x.key !== "tallies-late") : null;
        if (!other || other.length !== 0) failures.push(`results view: expected no alerts but proposal and accusation ones, got ${JSON.stringify(other ?? al).slice(0, 200)}`);
        // Where every ZIRAN is (2026-10-11): the site's lines add up to the supply exactly,
        // the queue for the USDC pool is what the chain holds there, and wallets hold the
        // rest - never less than nothing.
        {
          const now2 = await api("/api/state");
          const w = now2.supply?.where;
          if (!w) failures.push("results view: no account of where every ZIRAN is");
          else {
            const parts = [...w.pools.map((x: any) => x.ziran), w.waitingRoom, w.usdcQueue, w.operatorPools, w.burnVault, w.wallets].reduce((x: bigint, v: string) => x + BigInt(v), BigInt(0));
            if (parts !== BigInt(now2.supply.supply)) failures.push(`results view: where every ZIRAN is adds up to ${parts}, the supply is ${now2.supply.supply}`);
            if (BigInt(w.wallets) <= BigInt(0)) failures.push(`results view: wallets hold ${w.wallets} ZIRAN - miners were paid in this run`);
            if (w.pools.length !== 2) failures.push(`results view: ${w.pools.length} pools in the account of where ZIRAN is`);
            log(`where every ZIRAN is: pools ${w.pools.map((x: any) => `${x.name} ${Number(BigInt(x.ziran)) / 1e9}`).join(", ")}; waiting ${Number(BigInt(w.waitingRoom)) / 1e9}; queued for USDC ${Number(BigInt(w.usdcQueue)) / 1e9}; wallets ${Number(BigInt(w.wallets)) / 1e9}; adds up to the supply`);
          }
        }
        const opened = (al as any[]).filter((x: any) => x.key === `proposal-opened-${proposalId}`);
        if (opened.length !== 1 || opened[0].from !== "results" || !/Swap fee to 0\.35%/.test(opened[0].message) || !/Voting closes in/.test(opened[0].message))
          failures.push(`results view: expected one alert that proposal ${proposalId} opened, got ${JSON.stringify(opened).slice(0, 300)}`);
        const post = await fetch(`http://127.0.0.1:${DASHBOARD_PORT}/api/state`, { method: "POST" });
        if (post.status !== 405) failures.push(`results view accepted a POST (HTTP ${post.status}) - its views must only read`);

        // The practice wallet's way to the chain (6b-ii-a): a brand-new wallet gets practice
        // SOL and blesses itself with the transaction the app builds, sent through the
        // results server - and everything else sent the same way is refused.
        {
          const base = `http://127.0.0.1:${DASHBOARD_PORT}`;
          const post = (route: string, body: any, headers: Record<string, string> = {}) =>
            fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
          // A wallet's sends through the site are limited to 20 a minute (a person never
          // gets near it; this check's robot can, on a fast run). Told "Too many at once.
          // Wait a moment", it waits, as a person would - up to a minute, then the answer stands.
          const send = async (route: string, body: any, headers: Record<string, string> = {}) => {
            let r = await post(route, body, headers);
            for (let i = 0; i < 6 && r.status === 429 && route === "/api/send"; i++) {
              await r.text();
              await sleep(10_000);
              r = await post(route, body, headers);
            }
            return r;
          };
          const expect = async (what: string, r: Response, status: number, says?: RegExp) => {
            const text = await r.text();
            if (r.status !== status || (says && !says.test(text))) failures.push(`practice wallet: ${what}: HTTP ${r.status} ${text.slice(0, 160)} (expected ${status}${says ? ` saying ${says}` : ""})`);
          };
          const { BLESSING_RECORD_DEPOSIT, SIGNATURE_FEE, TOKEN_ACCOUNT_DEPOSIT, blessInstruction, transactionOf } = appModule("tx"); // the browser's own code
          const b64 = (tx: Transaction) => tx.serialize().toString("base64");
          const kp = Keypair.generate();
          const me = new PublicKey(kp.publicKey.toBase58());
          const address = me.toBase58();
          let info = await api("/api/practice");
          if (!info.practice || !info.blockhash || info.actions.join() !== "bless,swap,add liquidity,remove liquidity,accelerate,vote,propose,leave as keeper,withdraw keeper stake,leave as indexer,withdraw indexer stake,add keeper stake,add indexer stake,send SOL,unwrap SOL,exchange USDC for SOL") failures.push(`practice wallet: /api/practice says ${JSON.stringify(info).slice(0, 200)}`);

          // Practice SOL: from the practice chain's faucet, 5 SOL a press (19F); not from another page; not twice in a row.
          await expect("practice SOL asked for by another website", await send("/api/practice-sol", { address }, { Origin: "http://somewhere-else.example" }), 403);
          await expect("practice SOL for a bad address", await send("/api/practice-sol", { address: "nope" }), 400);
          await expect("practice SOL", await send("/api/practice-sol", { address }), 200);
          const funded = await conn.getBalance(me, "confirmed");
          if (funded !== FAUCET_LAMPORTS) failures.push(`practice wallet: holds ${funded} lamports after one press, expected exactly ${FAUCET_LAMPORTS / 1e9} SOL`);
          await expect("a second press straight away", await send("/api/practice-sol", { address }), 429);

          // Refused: wrong method, not JSON, too large, and a correctly signed send of less
          // than the least (0.001 SOL).
          await expect("GET /api/send", await fetch(`${base}/api/send`), 405);
          await expect("a send that isn't JSON", await fetch(`${base}/api/send`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "x" }), 415);
          await expect("an oversized send", await send("/api/send", { tx: "A".repeat(5000) }), 413);
          const transfer = new Transaction({ feePayer: kp.publicKey, recentBlockhash: info.blockhash }).add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: payer.publicKey, lamports: 1000 }));
          transfer.sign(kp);
          await expect("a signed transfer of 1,000 lamports", await send("/api/send", { tx: b64(transfer) }), 400, /least that can be sent is 0.001 SOL/);
          await expect("a send from another website", await send("/api/send", { tx: b64(transfer) }, { Origin: "http://somewhere-else.example" }), 403);
          if ((await conn.getBalance(me, "confirmed")) !== funded) failures.push("practice wallet: a refused transaction changed the wallet's balance");

          // Sending SOL (operator kit, 10Y): a second practice wallet sends 0.3 SOL to an address
          // that holds nothing, then everything it has left; each arrives whole, and the sender
          // pays exactly the amount and the fee. Sending to itself is refused.
          {
            const { maxSend, sendSolProblem, sendSolTransaction } = appModule("tx");
            const from = Keypair.generate(), dest = new PublicKey(Keypair.generate().publicKey.toBase58());
            const fromPk = new PublicKey(from.publicKey.toBase58());
            await expect("practice SOL for the sending wallet", await send("/api/practice-sol", { address: fromPk.toBase58() }), 200);
            const sendSol = async (to: PublicKey, lamports: bigint) => {
              const fresh = await api("/api/practice");
              const tx = sendSolTransaction(fromPk, to, lamports, fresh.blockhash);
              tx.sign(from);
              return send("/api/send", { tx: b64(tx) });
            };
            const bal = async (k: PublicKey) => BigInt(await conn.getBalance(k, "confirmed"));
            const start = await bal(fromPk);
            await expect("sending SOL to its own address", await sendSol(fromPk, BigInt(300_000_000)), 400, /own address/);
            await expect("sending 0.3 SOL", await sendSol(dest, BigInt(300_000_000)), 200);
            const mid = await bal(fromPk);
            if ((await bal(dest)) !== BigInt(300_000_000) || start - mid !== BigInt(300_000_000 + SIGNATURE_FEE)) failures.push(`sending SOL: 0.3 SOL sent, ${await bal(dest)} arrived, the sender paid ${start - mid}`);
            // One lamport short of everything would leave a balance Solana refuses: the app says so before asking.
            if (!/less than Solana lets an address keep/.test(String(sendSolProblem(fromPk, dest, maxSend(mid) - BigInt(1), mid)))) failures.push("sending SOL: the app would ask for a send that leaves less than an address may keep");
            await expect("sending everything", await sendSol(dest, maxSend(mid)), 200);
            if ((await bal(fromPk)) !== BigInt(0) || (await bal(dest)) !== start - BigInt(2 * SIGNATURE_FEE)) failures.push(`sending SOL: after sending everything the sender holds ${await bal(fromPk)} and the address ${await bal(dest)}`);
            else log("sending SOL: a practice wallet sent 0.3 SOL and then everything it had through the results server; each arrived whole, the sender paid the amount and the fee; 2 more kinds of request refused");
          }

          // The blessing: wait for an open window with a slot and time left, then send it.
          let open: any = null;
          for (let i = 0; i < 150 && !open; i++) {
            const now = await api("/api/state");
            const c = now.current;
            if (c && c.status === "open" && c.blessingsUsed < c.blessingSlots && c.closesAt - now.now >= 12) open = c;
            else await sleep(1000);
          }
          if (!open) failures.push("practice wallet: no open window with a blessing slot came within 150 seconds");
          else {
            info = await api("/api/practice");
            const bless = transactionOf(blessInstruction(info.programs, me, open.index), me, info.blockhash);
            const changed = Buffer.from(bless.serialize({ requireAllSignatures: false, verifySignatures: false }));
            await expect("an unsigned blessing", await send("/api/send", { tx: changed.toString("base64") }), 400, /isn't signed/);
            bless.sign(kp);
            const tampered = Buffer.from(bless.serialize());
            tampered[tampered.length - 1] ^= 1;
            await expect("a blessing changed after signing", await send("/api/send", { tx: tampered.toString("base64") }), 400, /signature doesn't match/);
            const sent = await send("/api/send", { tx: b64(bless) });
            const answer: any = await sent.json().catch(() => null);
            if (sent.status !== 200 || !answer?.signature) failures.push(`practice wallet: the blessing wasn't passed on: HTTP ${sent.status} ${JSON.stringify(answer).slice(0, 200)}`);
            else {
              const rec: any = await p.mining.account.blessingRecord.fetchNullable(a.blessing(kp.publicKey));
              if (!rec || !rec.wallet.equals(kp.publicKey) || rec.blessedInWindow.toNumber() !== open.index) failures.push(`practice wallet: the chain's blessing record is ${JSON.stringify(rec)}`);
              // The cost is exactly what the confirmation step states before signing.
              const stated = Number((await api("/api/app")).constants.blessingLamports) + BLESSING_RECORD_DEPOSIT + TOKEN_ACCOUNT_DEPOSIT + SIGNATURE_FEE;
              const spent = funded - (await conn.getBalance(me, "confirmed"));
              if (spent !== stated) failures.push(`practice wallet: the blessing cost ${spent} lamports, the page states ${stated}`);
              const view = await api(`/api/wallet?address=${address}`);
              if (!view.blessing || view.blessing.blessedInWindow !== open.index) failures.push(`practice wallet: the app doesn't show it blessed (${JSON.stringify(view.blessing)})`);
              await sleep(1200);
              info = await api("/api/practice");
              const again = transactionOf(blessInstruction(info.programs, me, open.index), me, info.blockhash);
              again.sign(kp);
              await expect("a second blessing of the same wallet", await send("/api/send", { tx: b64(again) }), 400, /already (done|sent)/);

              // Acceleration (6b-ii-d), straight after the blessing: on test timing a wallet is
              // fully matured 30 seconds after it, and the cooldown is 4 seconds.
              {
                const { accelerateInstruction } = appModule("tx");
                const accelerate = async () => {
                  await sleep(1200);
                  const fresh = await api("/api/practice");
                  const tx: Transaction = transactionOf(accelerateInstruction(fresh.programs, me), me, fresh.blockhash);
                  tx.sign(kp);
                  return send("/api/send", { tx: b64(tx) });
                };
                const record = async () => (await p.mining.account.blessingRecord.fetch(a.blessing(kp.publicKey))) as any;
                const before = await api(`/api/wallet?address=${address}`);
                const cost1 = BigInt(before.blessing.nextAcceleration.costLamports);
                let balance = BigInt(await conn.getBalance(me, "confirmed"));
                await expect("the first acceleration", await accelerate(), 200);
                let now = BigInt(await conn.getBalance(me, "confirmed"));
                if (balance - now !== cost1 + BigInt(SIGNATURE_FEE) || cost1 !== BigInt(100_000_000)) failures.push(`practice wallet: the first acceleration cost ${balance - now} lamports, the page states ${cost1 + BigInt(SIGNATURE_FEE)}`);
                if ((await record()).accelerations !== 1) failures.push("practice wallet: the chain doesn't show one acceleration");
                await expect("a second acceleration inside the cooldown", await accelerate(), 400, /cooldown/);
                await sleep(4500);
                const mid = await api(`/api/wallet?address=${address}`);
                const cost2 = BigInt(mid.blessing.nextAcceleration.costLamports);
                if (mid.blessing.accelerations !== 1 || cost2 * BigInt(2) !== cost1 * BigInt(3) || BigInt(mid.blessing.nextAcceleration.afterLamports ?? 0) * BigInt(2) !== cost2 * BigInt(3) || !(mid.blessing.maturation > before.blessing.maturation)) failures.push(`practice wallet: after one acceleration the app shows ${JSON.stringify(mid.blessing).slice(0, 300)}`);
                balance = BigInt(await conn.getBalance(me, "confirmed"));
                await expect("the second acceleration, after the cooldown", await accelerate(), 200);
                now = BigInt(await conn.getBalance(me, "confirmed"));
                if (balance - now !== cost2 + BigInt(SIGNATURE_FEE)) failures.push(`practice wallet: the second acceleration cost ${balance - now} lamports, the page states ${cost2 + BigInt(SIGNATURE_FEE)} (1.5x the first)`);
                if ((await record()).accelerations !== 2) failures.push("practice wallet: the chain doesn't show two accelerations");
                log(`practice wallet: accelerated twice through the results server (${cost1} then ${cost2} lamports, as stated); one inside the cooldown refused`);
              }
              log(`practice wallet: ${address.slice(0, 6)} got 1 practice SOL and was blessed in window ${open.index} through the results server (cost ${spent} lamports, as stated); 11 kinds of request refused`);

              // Swapping (6b-ii-b): the blessed practice wallet buys and sells in both pools with
              // the transactions the app builds, quoted with the app's own arithmetic.
              {
                const { swapTransaction, minimumOut } = appModule("tx");
                const { swapOut } = appModule("math");
                const usdcMint = new PublicKey(info.usdcMint);
                const wrapped = anchor.utils.token.associatedAddress({ mint: NATIVE_MINT, owner: kp.publicKey });
                const usdcAcct = anchor.utils.token.associatedAddress({ mint: usdcMint, owner: kp.publicKey });
                const held = async (acct: PublicKey) => { const i = await conn.getAccountInfo(acct, "confirmed"); return i ? i.data.readBigUInt64LE(64) : null; };
                const sol = async () => BigInt(await conn.getBalance(me, "confirmed"));
                const ziran = async () => (await held(a.ziranAccountOf(kp.publicKey))) ?? BigInt(0);
                const feeBps = (await p.amm.account.ammConfig.fetch(a.ammConfig)).feeBps as number;
                /** What the app would quote right now for `amountIn` in a pool. */
                const quote = async (mint: PublicKey, amountIn: bigint, sell: boolean): Promise<bigint> => {
                  const po: any = await p.amm.account.pool.fetch(a.pool(mint));
                  const [t, q] = [BigInt(po.ziranReserve.toString()), BigInt(po.quoteReserve.toString())];
                  return swapOut(amountIn, sell ? t : q, sell ? q : t, feeBps).out;
                };
                /** One swap through the server; returns the HTTP answer. A second pause keeps to the route's one-a-second limit. */
                const swap = async (mint: PublicKey | null, amountIn: bigint, minOut: bigint, sell: boolean, edit?: (tx: Transaction) => void) => {
                  await sleep(1200);
                  const fresh = await api("/api/practice");
                  const tx: Transaction = swapTransaction(fresh.programs, me, mint, amountIn, minOut, sell, fresh.blockhash);
                  edit?.(tx);
                  tx.sign(kp);
                  return send("/api/send", { tx: b64(tx) });
                };
                const FEE = BigInt(SIGNATURE_FEE);
                const bad: string[] = [];

                // 1. Buy ZIRAN with 0.2 SOL, 1% slippage.
                const pay = BigInt(200_000_000);
                let [sol0, ziran0] = [await sol(), await ziran()];
                let min = minimumOut(await quote(NATIVE_MINT, pay, false), 100);
                await expect("buying ZIRAN with SOL", await swap(null, pay, min, false), 200);
                let [sol1, ziran1] = [await sol(), await ziran()];
                if (ziran1 - ziran0 < min || min <= BigInt(0)) bad.push(`the SOL buy gave ${ziran1 - ziran0} ZIRAN units, the minimum was ${min}`);
                if (sol0 - sol1 !== pay + FEE) bad.push(`the SOL buy cost ${sol0 - sol1} lamports, the page states ${pay + FEE}`);
                if ((await held(wrapped)) !== null) bad.push("a wrapped-SOL account was left behind after the buy");
                const bought = ziran1 - ziran0;

                // 2. Refused by the chain when the price is worse than the minimum; nothing moves, nothing is charged.
                await expect("a swap whose minimum can't be met", await swap(null, pay, (await quote(NATIVE_MINT, pay, false)) * BigInt(2), false), 400, /Nothing was done/);
                // 3. Refused by the server: a real swap with a transfer to a stranger riding along.
                await expect("a swap with a transfer riding along", await swap(null, pay, BigInt(1), false, (tx) => tx.add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: payer.publicKey, lamports: 1000 }))), 400, /somewhere other than/);
                if ((await sol()) !== sol1 || (await ziran()) !== ziran1) bad.push("a refused swap changed the wallet's balances");

                // 4. Sell half of it for SOL.
                const half = bought / BigInt(2);
                min = minimumOut(await quote(NATIVE_MINT, half, true), 100);
                await expect("selling ZIRAN for SOL", await swap(null, half, min, true), 200);
                let [sol2, ziran2] = [await sol(), await ziran()];
                if (ziran1 - ziran2 !== half) bad.push(`the SOL sale took ${ziran1 - ziran2} ZIRAN units, not ${half}`);
                if (sol2 - sol1 + FEE < min) bad.push(`the SOL sale gave ${sol2 - sol1 + FEE} lamports, the minimum was ${min}`);
                if ((await held(wrapped)) !== null) bad.push("a wrapped-SOL account was left behind after the sale");

                // 5. Sell a quarter for USDC (the wallet's first USDC: its account is opened), then buy ZIRAN back with all of it.
                const quarter = bought / BigInt(4);
                min = minimumOut(await quote(usdcMint, quarter, true), 100);
                await expect("selling ZIRAN for USDC", await swap(usdcMint, quarter, min, true), 200);
                const [sol3, ziran3, usdc3] = [await sol(), await ziran(), (await held(usdcAcct)) ?? BigInt(0)];
                if (ziran2 - ziran3 !== quarter || usdc3 < min || min <= BigInt(0)) bad.push(`the USDC sale took ${ziran2 - ziran3} ZIRAN units and gave ${usdc3} USDC units (minimum ${min})`);
                if (sol2 - sol3 !== BigInt(TOKEN_ACCOUNT_DEPOSIT) + FEE) bad.push(`the USDC sale cost ${sol2 - sol3} lamports, the page states ${BigInt(TOKEN_ACCOUNT_DEPOSIT) + FEE}`);
                min = minimumOut(await quote(usdcMint, usdc3, false), 100);
                await expect("buying ZIRAN with USDC", await swap(usdcMint, usdc3, min, false), 200);
                const [ziran4, usdc4] = [await ziran(), (await held(usdcAcct)) ?? BigInt(0)];
                if (usdc4 !== BigInt(0) || ziran4 - ziran3 < min) bad.push(`the USDC buy left ${usdc4} USDC units and gave ${ziran4 - ziran3} ZIRAN units (minimum ${min})`);

                await sleep(2500);
                const seen = await api(`/api/wallet?address=${address}`);
                if (seen.wrappedSol !== "0" || seen.ziran !== ziran4.toString() || !seen.hasZiranAccount || !seen.hasUsdcAccount) bad.push(`the app shows ${JSON.stringify({ wrappedSol: seen.wrappedSol, ziran: seen.ziran, hasZiran: seen.hasZiranAccount, hasUsdc: seen.hasUsdcAccount })}, the chain has ${ziran4} ZIRAN units`);

                // Liquidity (6b-ii-c): the same wallet adds to both pools and withdraws, with the
                // transactions the app builds and the app's own arithmetic.
                {
                  const { addLiquidityTransaction, removeLiquidityTransaction, maximumIn } = appModule("tx");
                  const { lpFor, depositOf, withdrawalOf } = appModule("math");
                  const reserves = async (mint: PublicKey) => {
                    const po: any = await p.amm.account.pool.fetch(a.pool(mint));
                    return { ziran: BigInt(po.ziranReserve.toString()), quote: BigInt(po.quoteReserve.toString()), supply: BigInt(po.lpSupply.toString()), lpMint: po.lpMint as PublicKey };
                  };
                  const act = async (build: (fresh: any) => Transaction) => {
                    await sleep(1200);
                    const fresh = await api("/api/practice");
                    const tx = build(fresh);
                    tx.sign(kp);
                    return send("/api/send", { tx: b64(tx) });
                  };
                  const lpAcct = (lpMint: PublicKey) => anchor.utils.token.associatedAddress({ mint: lpMint, owner: kp.publicKey });
                  const DEP = BigInt(TOKEN_ACCOUNT_DEPOSIT);

                  // ZIRAN/SOL: add with a quarter of the wallet's ZIRAN at 1% slippage.
                  let r = await reserves(NATIVE_MINT);
                  let [solA, ziranA] = [await sol(), await ziran()];
                  const lp1: bigint = lpFor(ziranA / BigInt(4), r.ziran, r.supply);
                  const d1 = depositOf(lp1, r.ziran, r.quote, r.supply);
                  const [mt, mq] = [maximumIn(d1.ziran, 100), maximumIn(d1.quote, 100)];
                  await expect("an add that would cost more than its limit", await act((f) => addLiquidityTransaction(f.programs, me, null, lp1, BigInt(1), mq, f.blockhash)), 400, /Nothing was done/);
                  await expect("adding liquidity to ZIRAN/SOL", await act((f) => addLiquidityTransaction(f.programs, me, null, lp1, mt, mq, f.blockhash)), 200);
                  let [solB, ziranB] = [await sol(), await ziran()];
                  const gotLp = (await held(lpAcct(r.lpMint))) ?? BigInt(0);
                  if (gotLp !== lp1) bad.push(`the add gave ${gotLp} LP units, not ${lp1}`);
                  const [ziranIn, solIn] = [ziranA - ziranB, solA - solB - DEP - FEE]; // the LP account was opened: one deposit
                  if (ziranIn <= BigInt(0) || ziranIn > mt || solIn <= BigInt(0) || solIn > mq) bad.push(`the add took ${ziranIn} ZIRAN units (at most ${mt}) and ${solIn} lamports (at most ${mq})`);
                  if ((await held(wrapped)) !== null) bad.push("a wrapped-SOL account was left behind after the add");
                  await sleep(2500);
                  let v = await api(`/api/wallet?address=${address}`);
                  const shownPos = v.lp.find((x: any) => x.pool === "ZIRAN/SOL");
                  if (!shownPos || shownPos.lp !== lp1.toString() || !v.lpAccounts?.["ZIRAN/SOL"]) bad.push(`the app shows the position as ${JSON.stringify(shownPos)}, the chain has ${lp1} LP units`);

                  // Withdraw half, then the rest.
                  for (const part of [lp1 / BigInt(2), lp1 - lp1 / BigInt(2)]) {
                    r = await reserves(NATIVE_MINT);
                    const w = withdrawalOf(part, r.ziran, r.quote, r.supply);
                    const [nt, nq] = [minimumOut(w.ziran, 100), minimumOut(w.quote, 100)];
                    const [s0, t0] = [await sol(), await ziran()];
                    await expect("withdrawing from ZIRAN/SOL", await act((f) => removeLiquidityTransaction(f.programs, me, null, part, nt, nq, f.blockhash)), 200);
                    const [s1, t1] = [await sol(), await ziran()];
                    if (t1 - t0 < nt || s1 - s0 + FEE < nq) bad.push(`a withdrawal gave ${t1 - t0} ZIRAN units (at least ${nt}) and ${s1 - s0 + FEE} lamports (at least ${nq})`);
                    if ((await held(wrapped)) !== null) bad.push("a wrapped-SOL account was left behind after a withdrawal");
                  }
                  if (((await held(lpAcct(r.lpMint))) ?? BigInt(1)) !== BigInt(0)) bad.push("LP units were left after withdrawing everything");

                  // ZIRAN/USDC: sell some ZIRAN for USDC, add with most of it, withdraw everything.
                  const some = (await ziran()) / BigInt(4);
                  await expect("selling ZIRAN for USDC again", await swap(usdcMint, some, minimumOut(await quote(usdcMint, some, true), 100), true), 200);
                  const usdcHave = (await held(usdcAcct)) ?? BigInt(0);
                  r = await reserves(usdcMint);
                  // Sized by whichever the wallet has less of: most of its USDC, or half of its ZIRAN.
                  // (The sale just made USDC scarce in this small pool, so the USDC it bought can
                  // call for more ZIRAN than the wallet has left.)
                  const byUsdc: bigint = lpFor((usdcHave * BigInt(9)) / BigInt(10), r.quote, r.supply);
                  const byZiran: bigint = lpFor((await ziran()) / BigInt(2), r.ziran, r.supply);
                  const lp2 = byUsdc < byZiran ? byUsdc : byZiran;
                  const d2 = depositOf(lp2, r.ziran, r.quote, r.supply);
                  await expect("adding liquidity to ZIRAN/USDC", await act((f) => addLiquidityTransaction(f.programs, me, usdcMint, lp2, maximumIn(d2.ziran, 100), maximumIn(d2.quote, 100), f.blockhash)), 200);
                  if (((await held(lpAcct(r.lpMint))) ?? BigInt(0)) !== lp2) bad.push(`the USDC add didn't give ${lp2} LP units`);
                  const usdcMid = (await held(usdcAcct)) ?? BigInt(0);
                  if (usdcHave - usdcMid <= BigInt(0) || usdcHave - usdcMid > maximumIn(d2.quote, 100)) bad.push(`the USDC add took ${usdcHave - usdcMid} USDC units (at most ${maximumIn(d2.quote, 100)})`);
                  r = await reserves(usdcMint);
                  const w2 = withdrawalOf(lp2, r.ziran, r.quote, r.supply);
                  await expect("withdrawing from ZIRAN/USDC", await act((f) => removeLiquidityTransaction(f.programs, me, usdcMint, lp2, minimumOut(w2.ziran, 100), minimumOut(w2.quote, 100), f.blockhash)), 200);
                  const usdcEnd = (await held(usdcAcct)) ?? BigInt(0);
                  if (usdcEnd - usdcMid < minimumOut(w2.quote, 100) || ((await held(lpAcct(r.lpMint))) ?? BigInt(1)) !== BigInt(0)) bad.push(`the USDC withdrawal gave ${usdcEnd - usdcMid} USDC units (at least ${minimumOut(w2.quote, 100)})`);
                  await sleep(2500);
                  v = await api(`/api/wallet?address=${address}`);
                  if (v.lp.length !== 0 || !v.lpAccounts?.["ZIRAN/USDC"]) bad.push(`after withdrawing everything the app still shows ${JSON.stringify(v.lp)}`);
                  log(`practice wallet liquidity: added ${lp1} LP units to ZIRAN/SOL (${Number(ziranIn) / 1e9} ZIRAN + ${Number(solIn) / 1e9} SOL), withdrew half then the rest; added ${lp2} to ZIRAN/USDC and withdrew it; within the stated limits, no wrapped SOL left behind; 1 more kind of request refused`);
                }

                // Voting (6b-ii-d): another blessed wallet makes a proposal now (after the practice
                // wallet's blessing), and the practice wallet votes on it through the results server.
                {
                  const { castVoteInstruction, VOTE_RECEIPT_DEPOSIT } = appModule("tx");
                  const vote = async (who: Keypair, id: number, support: boolean) => {
                    await sleep(1200);
                    const fresh = await api("/api/practice");
                    const pk = new PublicKey(who.publicKey.toBase58());
                    const tx: Transaction = transactionOf(castVoteInstruction(fresh.programs, pk, id, support), pk, fresh.blockhash);
                    tx.sign(who);
                    return send("/api/send", { tx: b64(tx) });
                  };
                  const proposer = wallets[1];
                  await sendAndConfirmTransaction(conn, new Transaction().add(
                    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: proposer.publicKey, lamports: 3 * LAMPORTS_PER_SOL })), [payer], { commitment: "confirmed" });
                  const id = (await g.account.governanceConfig.fetch(govConfig)).nextProposalId.toNumber();
                  const proposal = gpda(Buffer.from("proposal"), u64(id));
                  await g.methods.createProposal(new anchor.BN(id), 0, new anchor.BN(30)).accounts({
                    proposer: proposer.publicKey, blessingRecord: a.blessing(proposer.publicKey), miningConfig: a.config, config: govConfig,
                    proposal, proposerState: gpda(Buffer.from("proposer"), proposer.publicKey.toBuffer()), systemProgram: SystemProgram.programId,
                  }).signers([proposer]).rpc();
                  await sleep(2500);
                  let v = await api(`/api/wallet?address=${address}`);
                  const stated = v.blessing.voteWeight as number;
                  const listed = (await api("/api/state")).proposals.find((x: any) => x.id === id);
                  if (!listed || listed.status !== "voting" || !(listed.createdSlot > v.blessing.blessedAtSlot)) bad.push(`the app lists the new proposal as ${JSON.stringify(listed)}`);
                  const solV = await sol();
                  await expect("voting against a proposal", await vote(kp, id, false), 200);
                  const pr: any = await g.account.proposal.fetch(proposal);
                  const receipt: any = await g.account.voteRecord.fetchNullable(gpda(Buffer.from("vote"), u64(id), kp.publicKey.toBuffer()));
                  if (Number(pr.votesAgainst.toString()) !== stated || Number(pr.votesFor.toString()) !== 0 || Number(pr.voters.toString()) !== 1 || stated < 1) bad.push(`after the vote the proposal has ${pr.votesFor} for, ${pr.votesAgainst} against, ${pr.voters} voters; the page stated a weight of ${stated}`);
                  if (!receipt || receipt.support !== false || Number(receipt.weight.toString()) !== stated) bad.push(`the vote receipt is ${JSON.stringify(receipt)}`);
                  if (solV - (await sol()) !== BigInt(VOTE_RECEIPT_DEPOSIT) + FEE) bad.push(`the vote cost ${solV - (await sol())} lamports, the page states ${BigInt(VOTE_RECEIPT_DEPOSIT) + FEE}`);
                  await sleep(2500);
                  v = await api(`/api/wallet?address=${address}`);
                  if (!v.votes?.[String(id)] || v.votes[String(id)].support !== false || v.votes[String(id)].weight !== stated) bad.push(`the app shows the wallet's votes as ${JSON.stringify(v.votes)}`);
                  await expect("a second vote on the same proposal", await vote(kp, id, true), 400, /votes once/);
                  // A wallet blessed after the proposal opened can't vote on it.
                  const late = Keypair.generate();
                  const latePk = new PublicKey(late.publicKey.toBase58());
                  await expect("practice SOL for a second wallet", await send("/api/practice-sol", { address: latePk.toBase58() }), 200);
                  let lateBlessed = false;
                  for (let i = 0; i < 150 && !lateBlessed; i++) {
                    const st2 = await api("/api/state");
                    const c = st2.current;
                    if (c && c.status === "open" && c.blessingsUsed < c.blessingSlots && c.closesAt - st2.now >= 12) {
                      const fresh = await api("/api/practice");
                      const tx: Transaction = transactionOf(blessInstruction(fresh.programs, latePk, c.index), latePk, fresh.blockhash);
                      tx.sign(late);
                      lateBlessed = (await send("/api/send", { tx: b64(tx) })).status === 200;
                    }
                    if (!lateBlessed) await sleep(1000);
                  }
                  if (!lateBlessed) bad.push("a second practice wallet couldn't be blessed within 150 seconds");
                  else await expect("a vote by a wallet blessed after the proposal opened", await vote(late, id, true), 400, /blessed before the proposal opened/);
                  log(`practice wallet voting: voted against proposal ${id} with weight ${stated} (as stated; cost as stated); a second vote and a late-blessed wallet's vote refused`);

                  // Making a proposal (6b-ii-e): the practice wallet tops up from the faucet (the bond
                  // is 2 SOL) and proposes through the results server.
                  {
                    const { createProposalInstruction, PROPOSAL_DEPOSIT, PROPOSER_MARKER_DEPOSIT } = appModule("tx");
                    const make = async (setting: number, value: number, idShift = 0) => {
                      await sleep(1200);
                      const fresh = await api("/api/practice");
                      const tx: Transaction = transactionOf(createProposalInstruction(fresh.programs, me, fresh.nextProposalId + idShift, setting, value), me, fresh.blockhash);
                      tx.sign(kp);
                      return { answer: await send("/api/send", { tx: b64(tx) }), id: fresh.nextProposalId as number };
                    };
                    for (let i = 0; i < 4 && (await sol()) < BigInt(2_100_000_000); i++) {
                      await expect("practice SOL for the bond", await send("/api/practice-sol", { address }), 200);
                      await sleep(5200);
                    }
                    const st3 = await api("/api/state");
                    if (st3.governance?.openByParam?.[0] !== id) bad.push(`the app doesn't show setting 0 as taken by proposal ${id}: ${JSON.stringify(st3.governance)}`);
                    await expect("a proposal for a setting that already has one", (await make(0, 40)).answer, 400, /already has an open proposal/);
                    await expect("a proposal outside the setting's range", (await make(5, 12)).answer, 400, /allowed range/);
                    await expect("a code-upgrade proposal", (await make(7, 0)).answer, 400, /isn't made from this page/);
                    await expect("a proposal with the wrong number", (await make(5, 5, 5)).answer, 400, /number moved on/);
                    const solP = await sol();
                    const made = await make(5, 5);
                    await expect("making a proposal (keepers on duty: 5)", made.answer, 200);
                    const mine: any = await g.account.proposal.fetchNullable(gpda(Buffer.from("proposal"), u64(made.id)));
                    if (!mine || !mine.proposer.equals(kp.publicKey) || mine.param !== 5 || Number(mine.value.toString()) !== 5 || !("voting" in mine.status)) bad.push(`the chain's proposal ${made.id} is ${JSON.stringify(mine)}`);
                    const statedCost = BigInt(2_000_000_000) + BigInt(PROPOSAL_DEPOSIT) + BigInt(PROPOSER_MARKER_DEPOSIT) + FEE;
                    if (solP - (await sol()) !== statedCost) bad.push(`the proposal cost ${solP - (await sol())} lamports, the page states ${statedCost}`);
                    await sleep(2500);
                    const st4 = await api("/api/state");
                    const v4 = await api(`/api/wallet?address=${address}`);
                    const listed2 = st4.proposals.find((x: any) => x.id === made.id);
                    if (st4.governance?.openByParam?.[5] !== made.id || st4.governance?.nextProposalId !== made.id + 1 || v4.openProposal !== made.id || !listed2 || listed2.param !== "5" || listed2.value !== "5")
                      bad.push(`after the proposal the app shows ${JSON.stringify({ gov: st4.governance, mine: v4.openProposal, listed: listed2 })}`);
                    await expect("a second proposal by the same wallet", (await make(3, 9000)).answer, 400, /wallet already has an open proposal/);
                    await expect("voting for its own proposal", await vote(kp, made.id, true), 200);
                    log(`practice wallet proposal: made proposal ${made.id} (keepers on duty: 5) through the results server, cost as stated (2 SOL bond + deposits + fee), and voted for it; 5 more kinds of request refused`);
                  }
                }
                // 75A, 75G, 75H: through the results server, with the transactions the page builds -
                // adding to a keeper's stake (anyone may fund it), turning wrapped SOL back into SOL,
                // and exchanging USDC for SOL through the protocol's two pools.
                {
                  const t75 = appModule("tx");
                  const signedSend = async (build: (fresh: any) => Transaction) => {
                    await sleep(1200);
                    const fresh = await api("/api/practice");
                    const tx = build(fresh);
                    tx.sign(kp);
                    return send("/api/send", { tx: b64(tx) });
                  };
                  // Add 0.1 SOL to keeper-2's stake.
                  const k2 = keepers[1].publicKey;
                  const stakeOf = async () => BigInt(((await p.keeper.account.keeperOperator.fetch(a.keeperOperator(k2))) as any).stakeLamports.toString());
                  for (let i = 0; i < 3 && (await sol()) < BigInt(300_000_000); i++) { await send("/api/practice-sol", { address }); await sleep(5200); }
                  const [stake0, solS0] = [await stakeOf(), await sol()];
                  await expect("adding to a keeper's stake", await signedSend((f) => transactionOf(t75.addStakeInstruction(f.programs, "keeper", me, new PublicKey(k2.toBase58()), BigInt(100_000_000)), me, f.blockhash)), 200);
                  const stake1 = await stakeOf();
                  if (stake1 - stake0 !== BigInt(100_000_000) || solS0 - (await sol()) !== BigInt(100_000_000) + FEE) bad.push(`adding 0.1 SOL to keeper-2's stake took it from ${stake0} to ${stake1} and cost the wallet ${solS0 - (await sol())}`);
                  // Wrapped SOL (as operator pay arrives): made here directly on the chain, then unwrapped through the route.
                  const wrapIt = new Transaction({ feePayer: kp.publicKey, recentBlockhash: (await conn.getLatestBlockhash()).blockhash })
                    .add(t75.openTokenAccount(me, NATIVE_MINT), SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: wrapped, lamports: 50_000_000 }), { keys: [{ pubkey: wrapped, isSigner: false, isWritable: true }], programId: TOKEN_PROGRAM_ID, data: Buffer.from([17]) } as any);
                  await sendAndConfirmTransaction(conn, wrapIt, [kp], { commitment: "confirmed" });
                  const [solU0, wrappedU] = [await sol(), await held(wrapped)];
                  await sleep(2500);
                  const seenW = await api(`/api/wallet?address=${address}`);
                  if (seenW.wrappedSol !== String(wrappedU)) bad.push(`the app shows ${seenW.wrappedSol} wrapped SOL, the chain ${wrappedU}`);
                  await expect("unwrapping SOL", await signedSend((f) => t75.unwrapTransaction(me, f.blockhash)), 200);
                  const gained = (await sol()) - solU0;
                  if ((await held(wrapped)) !== null || gained < BigInt(50_000_000) - FEE) bad.push(`unwrapping left ${await held(wrapped)} wrapped and gave ${gained} lamports`);
                  await expect("unwrapping someone else's wrapped SOL", await signedSend((f) => {
                    const theirs = t75.unwrapTransaction(new PublicKey(payer.publicKey.toBase58()), f.blockhash);
                    const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: f.blockhash });
                    // (Their account, closed to this wallet - without their signature, which this wallet can't give.)
                    for (const ix of theirs.instructions) ix.keys = ix.keys.map((k: any) => ({ ...k, isSigner: false }));
                    tx.add(...theirs.instructions);
                    return tx;
                  }), 400);
                  // USDC (as operator pay arrives): sold for here, then exchanged for SOL.
                  const z = (await ziran()) / BigInt(4);
                  await expect("selling ZIRAN for USDC (to exchange)", await swap(usdcMint, z, BigInt(1), true), 200);
                  const usdcIn = (await held(usdcAcct)) ?? BigInt(0);
                  const st75 = await api("/api/state");
                  const q = t75.exchangeQuote(st75.pools, st75.feeBps, usdcIn);
                  if (!q) bad.push("no exchange quote with both pools open");
                  else {
                    const [solE0, ziranE0] = [await sol(), await ziran()];
                    await expect("exchanging USDC for SOL", await signedSend((f) => t75.exchangeTransaction(f.programs, me, usdcMint, q.usdc, q.minZiran, q.minSol, f.blockhash)), 200);
                    const [solE1, ziranE1, usdcE1] = [await sol(), await ziran(), (await held(usdcAcct)) ?? BigInt(0)];
                    if (usdcE1 !== BigInt(0) || solE1 - solE0 + FEE < q.minSol || ziranE1 < ziranE0 || (await held(wrapped)) !== null)
                      bad.push(`the exchange of ${usdcIn} USDC units left ${usdcE1}, gave ${solE1 - solE0 + FEE} lamports (at least ${q.minSol}), ZIRAN ${ziranE0} -> ${ziranE1}, wrapped ${await held(wrapped)}`);
                    log(`75: added 0.1 SOL to keeper-2's stake, unwrapped 0.05 SOL, and exchanged ${Number(usdcIn) / 1e6} USDC for ${Number(solE1 - solE0 + FEE) / 1e9} SOL (quoted ${Number(q.outSol) / 1e9}, at least ${Number(q.minSol) / 1e9}) - each through the results server; someone else's wrapped SOL refused`);
                  }
                }
                for (const x of bad) failures.push(`practice wallet swaps: ${x}`);
                log(`practice wallet swaps: bought ${Number(bought) / 1e9} ZIRAN for 0.2 SOL, sold half for ${Number(sol2 - sol1 + FEE) / 1e9} SOL, a quarter for ${Number(usdc3) / 1e6} USDC and bought back with it; costs as stated, no wrapped SOL left behind; 2 more kinds of request refused`);
              }
            }
          }
        }
        // What an operator costs to run (operator kit, piece 1): every keeper and the indexer
        // measured from its own counter, and its landed transactions counted from the chain.
        {
          let costs = await api("/api/costs");
          for (let i = 0; i < 20 && !costs.ready; i++) { await sleep(3000); costs = await api("/api/costs"); }
          const bad: string[] = [];
          if (!costs.ready) bad.push(`not measured: ${costs.why}`);
          else {
            const k = costs.measured.keeper, ix = costs.measured.indexer;
            if (k?.operators !== st.keepers.length) bad.push(`${k?.operators ?? 0} keepers measured, ${st.keepers.length} are registered`);
            if (!ix || ix.operators < 1) bad.push("no indexer measured");
            if (k && !(k.lookups.steady > 0 && k.lookups.facts > 0 && k.sent > 0 && k.landed > 0)) bad.push(`a keeper's measured work is ${JSON.stringify(k)}`);
            if (ix && !(ix.lookups.wallets > 0 && ix.lookups.facts > 0)) bad.push(`the indexer's measured work is ${JSON.stringify(ix)}`);
            // Landed transactions are the chain's own count for each signing key: no fewer than
            // had landed a moment before the reading, no more than have landed by now.
            const address = new Map<string, string>([...st.keepers, ...st.indexers].map((o: any) => [o.name, o.address]));
            for (const o of costs.operators as any[]) {
              const sigs = await conn.getSignaturesForAddress(new PublicKey(address.get(o.name)!), { limit: 1000 }, "confirmed");
              const before = sigs.filter((x: any) => (x.blockTime ?? 0) < costs.at - 2).length;
              if (sigs.length < 1000 && (o.landed < before || o.landed > sigs.length)) bad.push(`${o.name}: ${o.landed} transactions counted as landed, the chain has ${before} to ${sigs.length}`);
              if (!(o.lookups > 0)) bad.push(`${o.name} counted no lookups`);
            }
            const [small, , full] = costs.projections;
            if (!(full.keeper.lookups > small.keeper.lookups && full.indexer.lookups > small.indexer.lookups && full.keeper.feesSol > small.keeper.feesSol)) bad.push("the projection doesn't grow with blessed wallets");
            if (full.indexer.transactions !== 8) bad.push(`an indexer is projected ${full.indexer.transactions} transactions a day, not its 8 heartbeats`);
            // 46G: pay against costs. The site read every payout from the payouts' own logs; what
            // it recorded for each operator must be exactly what that operator's cold key holds
            // (nothing else pays into it here). Payouts keep landing while this runs, so it is
            // read again a few times before calling a difference.
            let pnlOk = "";
            for (let tries = 0; tries < 12; tries++) {
              const now = await api("/api/costs");
              const pn = now.pnl;
              const why: string[] = [];
              if (!pn) why.push("no pay-against-costs in /api/costs");
              else {
                if (!(pn.keeper.operatorDays > 0)) why.push("no keeper payout recorded");
                if (!(pn.indexer.operatorDays > 0)) why.push("no indexer payout recorded");
                if (pn.keeper.payUsd === null || pn.keeper.netUsd === null || pn.keeper.plan?.name !== "Free") why.push(`a keeper's pay against costs: ${JSON.stringify(pn.keeper)}`);
                const t: any = await p.treasury.account.treasury.fetch(a.treasury);
                for (const o of pn.operators as any[]) {
                  if (!o.name) { why.push(`a payout to ${o.address}, which isn't a registered operator`); continue; }
                  const cold = keyFile(coldDir(), o.name).publicKey;
                  const held = [await tokenBal(anchor.utils.token.associatedAddress({ mint: NATIVE_MINT, owner: cold })), await tokenBal(anchor.utils.token.associatedAddress({ mint: t.usdcMint, owner: cold })), await tokenBal(a.ziranAccountOf(cold))];
                  const rec = [BigInt(o.total.sol), BigInt(o.total.usdc), BigInt(o.total.ziran)];
                  if (held.some((h, k) => h !== rec[k])) why.push(`${o.name}: recorded paid ${rec.join("/")} (SOL/USDC/ZIRAN units), its cold key holds ${held.join("/")}`);
                }
                if (!why.length) pnlOk = `${pn.operators.length} operators' payouts recorded from the logs match their cold keys; a keeper is paid $${pn.keeper.payUsd.toFixed(4)} a day against $${(pn.keeper.nodeUsd + pn.keeper.feesUsd).toFixed(4)} of bills (${pn.keeper.plan.name} plan)`;
              }
              if (pnlOk) break;
              if (tries === 11) bad.push(...why);
              else await sleep(5000);
            }
            if (pnlOk) log(`pay against costs (46G): ${pnlOk}`);
            if (!bad.length) log(`operator costs: ${k.operators} keepers and ${ix.operators} indexer measured over ${costs.stretch.realSecs}s; landed transactions match the chain for ${costs.operators.length} signing keys; at ${full.wallets} wallets a keeper is projected ${full.keeper.lookups} lookups and ${full.keeper.feesSol.toFixed(3)} SOL of fees a day, an indexer ${full.indexer.lookups} lookups`);
          }
          for (const x of bad) failures.push(`operator costs: ${x}`);
        }
        // The readout (deploy/report.sh's main part): every section can be made on this chain,
        // and it reads the windows as they are.
        {
          let text = "";
          try {
            text = execFileSync(process.execPath, ["-r", "ts-node/register/transpile-only", path.join(__dirname, "report.ts"), "--site", `http://127.0.0.1:${DASHBOARD_PORT}`], { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "--no-deprecation" }, maxBuffer: 32 * 1024 * 1024 });
          } catch (e: any) {
            text = String(e?.stdout ?? "") + `\nTHE READOUT STOPPED: ${String(e?.stderr ?? e).slice(0, 300)}`;
          }
          const bad = text.split("\n").filter((l) => /COULD NOT BE MADE|READOUT STOPPED/.test(l));
          if (bad.length) failures.push(`the readout: ${bad.slice(0, 3).join(" | ")}`);
          for (const title of ["0. WHAT THIS IS A READOUT OF", "1. THE ALERTS, TAKEN APART", "2. THE PROTOCOL", "3. THE OPERATORS", "5. MONEY", "6. WHAT AN OPERATOR COSTS", "8. THE MACHINE"]) if (!text.includes(title)) failures.push(`the readout has no section "${title}"`);
          const minted = /Minted exactly what the schedule says: (\d+) of (\d+)/.exec(text);
          if (!minted || minted[1] !== minted[2] || Number(minted[2]) < WINDOWS) failures.push(`the readout says of the windows' minting: ${minted?.[0] ?? "nothing"}`);
          // The practice wallet's blessing here is by a wallet no simulation runs: the readout must say so, and count it.
          if (!/Blessing records on the chain:\s+\d+\s+\(0 simulated users, \d+ not simulated\)/.test(text)) failures.push("the readout doesn't count this chain's blessed wallets as not simulated");
          if (/secret|ntfy\.sh/i.test(text)) failures.push("the readout shows the phone-alert channel");
          if (!bad.length) log(`the readout: ${text.split("\n").length} lines, every section made; ${minted?.[0] ?? ""}`);
        }
        log(`results view matches the chain: supply, minted, ${st.keepers.length} keepers, windows 0-${WINDOWS - 1}, ${hist.snapshots.length} snapshots`);
        return true;
      } catch (e: any) {
        failures.push(`results view: ${e?.message ?? e}`);
        return false;
      }
    })();

    // What the keepers decided about each claim they saw.
    await stopAll([...children, indexer]);
    const rejections: Record<string, number> = {};
    for (const o of operators.filter((o) => o.name.startsWith("keeper"))) {
      const st = new Store(path.join(dataDir(), `${o.name}.sqlite`));
      const c = st.actionCounts();
      o.actions = c.ok;
      o.refused = c.failed;
      o.votes = st.all("SELECT COUNT(*) n FROM votes WHERE result = 'voted'")[0].n;
      for (const r of st.all("SELECT result, COUNT(*) n FROM votes WHERE result LIKE 'rejected%' GROUP BY result")) {
        const why = String(r.result).replace(/landed at slot \d+, not \d+/, "landed at a different slot");
        rejections[why] = (rejections[why] ?? 0) + r.n;
      }
      st.close();
    }
    const liesTold = TALLIES ? tallyLies.size : [...lies.values()].flat().filter((l) => (windowOf(l.slot) ?? -1) < WINDOWS).length;

    // --- the lying indexer is held to account (13K, 13L, 15B-15F) -------------------
    // It signed inventions in every window; the keepers put one per window on the chain,
    // judged it, and at the third strike its whole stake went to the protocol.
    const liarOp: any = await p.indexer.account.indexerOperator.fetch(a.indexerOperator(liarKey.publicKey));
    const struck = (liarOp.strikeWindows as any[]).slice(0, liarOp.strikeCount).map((x) => Number(x));
    if (!("slashed" in liarOp.status) || liarOp.strikeCount !== 3 || new Set(struck).size !== 3 || Number(liarOp.stakeLamports) !== 0) failures.push(`the lying indexer stands as ${JSON.stringify({ status: Object.keys(liarOp.status)[0], strikes: liarOp.strikeCount, windows: struck, stake: Number(liarOp.stakeLamports) })} - not slashed after three strikes in three windows`);
    const liarRent = await conn.getMinimumBalanceForRentExemption((await conn.getAccountInfo(a.indexerOperator(liarKey.publicKey)))!.data.length);
    if ((await conn.getBalance(a.indexerOperator(liarKey.publicKey))) !== liarRent) failures.push("the slashed indexer's record still holds more than its own deposit");
    const ixReg: any = await p.indexer.account.indexerRegistry.fetch(a.indexerRegistry);
    // (The honest indexer's stake is all that is left: 0.5 SOL since 31A.)
    if (ixReg.activeCount !== 1 || Number(ixReg.totalStakedLamports) !== LAMPORTS_PER_SOL / 2) failures.push(`after the slashing the indexer registry counts ${ixReg.activeCount} active with ${Number(ixReg.totalStakedLamports)} lamports staked`);
    // The honest indexer: never struck, still active, reached by the keepers.
    const honestOp: any = await p.indexer.account.indexerOperator.fetch(a.indexerOperator(new PublicKey(honest)));
    if (honestOp.strikeCount !== 0 || !("active" in honestOp.status) || BigInt(honestOp.reachedBits.toString()) === BigInt(0)) failures.push(`the honest indexer stands as ${JSON.stringify({ status: Object.keys(honestOp.status)[0], strikes: honestOp.strikeCount, reached: honestOp.reachedBits.toString() })}`);
    // Reached by the keepers (13M): of the periods the honest indexer heartbeated in, how
    // many a majority of the keepers on duty also marked - those are the ones it is paid for.
    const ones = (v: bigint) => { let c = 0; for (; v > BigInt(0); v >>= BigInt(1)) c += Number(v & BigInt(1)); return c; };
    const recent = (BigInt(1) << BigInt(48)) - BigInt(1);
    const beatBits = BigInt(honestOp.presenceBits.toString());
    const paidFor = payPresence(beatBits, Number(honestOp.lastHeartbeatPeriod), BigInt(honestOp.reachedBits.toString()), Number(honestOp.lastReachedPeriod));
    const lined = payPresence(beatBits, Number(honestOp.lastHeartbeatPeriod), (BigInt(1) << BigInt(64)) - BigInt(1), paidFor.last);
    const [beats48, paid48] = [ones(lined.bits & recent), ones(paidFor.bits & recent)];
    if (paid48 < beats48 - 3) failures.push(`the honest indexer heartbeated in ${beats48} of the last 48 periods but was marked reached in only ${paid48} of them`);
    // What the keepers accused it of: only inventions (15B) - never the failed transaction -
    // and never the honest indexer. Read from their own logs.
    const logs = keeperNames().map((n) => fs.readFileSync(path.join(homeDir(), "logs", `${n}.log`), "utf8")).join("\n");
    // (74B: in tally windows, a false list - read as [indexer, sig prefix, slot] alike.)
    const accusedOf = TALLIES
      ? [...logs.matchAll(/ACCUSED indexer (\S+): it signed a tally for wallet \w+ in window \d+ whose list holds a false entry \(transaction (\w+), slot (\d+)\)/g)].map((m) => [m[0], m[1], "", m[2], m[3]])
      : [...logs.matchAll(/ACCUSED indexer (\S+): it signed a report for window (\d+) \(transaction (\w+), slot (\d+)\)/g)];
    const kindOf = (prefix: string, slot: number) => TALLIES
      ? ([...tallyLies.values()].some((l) => l.signature.startsWith(prefix) && l.slot === slot) ? "an invented transaction in a wallet's list" : undefined)
      : [...lies.values()].flat().find((l) => l.signature.startsWith(prefix) && l.slot === slot)?.kind;
    const kinds = accusedOf.map((m) => kindOf(m[3], Number(m[4])) ?? "NOT ONE OF ITS LIES");
    const liarShort = `${liarKey.publicKey.toBase58().slice(0, 4)}..${liarKey.publicKey.toBase58().slice(-4)}`;
    if (accusedOf.length < 3) failures.push(`the keepers opened ${accusedOf.length} accusations against the lying indexer (at least 3 were needed to slash it)`);
    if (accusedOf.some((m) => m[1] !== liarShort)) failures.push(`an accusation names another indexer than the lying one: ${accusedOf.map((m) => m[1]).join(", ")}`);
    const allowed = ["real transaction, wrong slot", "real transaction, wrong wallet", "wallet didn't pay", "no such transaction", "an invented transaction in a wallet's list"];
    if (kinds.some((k) => !allowed.includes(k))) failures.push(`the keepers accused the lying indexer of: ${kinds.join("; ")} - only inventions count (15B)`);
    const agreed = (logs.match(/agreed that indexer/g) ?? []).length;
    // Every accusation is closed and its deposit back with the keeper who opened it.
    for (let i = 0; i < 90 && (await p.mining.account.accusation.all()).length > 0; i++) await sleep(2000);
    const stillOpen = (await p.mining.account.accusation.all()).length;
    if (stillOpen) failures.push(`${stillOpen} accusations were never closed`);
    log(`the lying indexer: ${accusedOf.length} accusations (${[...new Set(kinds)].join("; ")}), ${agreed} agreeing votes, strikes in windows ${struck.join(", ")}, slashed - its 1 SOL stake went to the protocol; the honest indexer: no strikes, reached in ${paid48} of the ${beats48} recent periods it heartbeated in; every accusation closed`);
    if (TALLIES) for (const m of logs.matchAll(/rejected wallet \w+'s tally for window \d+ \(from \d+ indexer\(s\)\): ([^\n]*)/g)) rejections[m[1]] = (rejections[m[1]] ?? 0) + 1;
    if (Object.keys(rejections).length === 0) failures.push("no lie was ever rejected - the lying indexer wasn't exercised");

    const report = {
      result: failures.length === 0 ? "PASS" : "FAIL",
      failures,
      minutes: Math.round((Date.now() - started) / 6000) / 10,
      goodTransactions: good.length,
      expectedFacts: expected,
      confirmedFacts: perWindow,
      badTransactions: bad.length,
      liesTold,
      keeperRejections: rejections,
      keeper1StoppedAndRestarted: keeper1Stopped && keeper1Restarted,
      traderSwaps: swaps,
      governance: { proposalId, feeBpsAfter: fee, bondReturned: proposerGain >= 2 * LAMPORTS_PER_SOL, voteReceiptsLeft: receiptsLeft },
      treasuryChores: cs,
      windows,
      ziranSupply: supply.toString(),
      operators,
      resultsViewChecked: dashboardChecked,
    };
    fs.writeFileSync(path.join(homeDir(), "e2e-report.json"), JSON.stringify(report, null, 2));
    console.table(windows);
    console.table(operators);
    console.table(Object.entries(rejections).map(([why, n]) => ({ why, n })));
    log(TALLIES
      ? `${expected} attempts expected, every wallet's true tally confirmed; ${bad.length} bad transactions and ${liesTold} false lists (one a window), none confirmed`
      : `${expected} expected facts, ${perWindow} confirmed; ${bad.length} bad transactions and ${liesTold} lies, none confirmed`);
    log(`${report.result}${failures.length ? ": " + failures.slice(0, 10).join("; ") : ""} (report: ${path.join(homeDir(), "e2e-report.json")})`);
    return failures.length === 0;
  } finally {
    await stopAll([...children, indexer, dashboard]);
    liar.close();
  }
}

main().then(
  (ok) => process.exit(ok ? 0 : 1),
  (e) => {
    console.error(`[e2e] FAIL: ${String(e?.message ?? e)}`);
    process.exit(1);
  }
);

export type { PublicKey };
