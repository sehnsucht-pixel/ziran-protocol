// Step 5a end-to-end check (decision SSSSS). Against a fresh local validator
// (daemons/scripts/start-localnet.sh), with test-timing programs:
//
//   1. runs the local setup (7 keepers, 1 indexer, Genesis started);
//   2. starts the 7 keeper daemons and then touches nothing they're responsible for;
//   3. plays a few blessed wallets transacting normally, plus a STAND-IN REPORTER that
//      votes their transactions in as facts with the on-duty keepers' keys (the real
//      indexer -> keeper pipeline is step 5b) - so the roll, resolve, lottery and
//      payout chores actually have work to do;
//   4. waits until windows 0..4 are settled and their facts closed;
//   5. checks, and writes $TAO_HOME/e2e-5a-report.json:
//      - every one of those windows settled, each minted exactly its reward;
//      - total TAO supply = exactly what the windows minted;
//      - no facts or participation records left behind for them;
//      - facts were confirmed and resolved (the payout path really ran);
//      - every keeper sent heartbeats, and every daemon is still running.
//   Also: keeper-1 is stopped while window 2 is open and restarted in window 4, so
//   the others must cover its chores, and it must resume from its own database.
//
//   npx ts-node daemons/scripts/e2e-5a.ts        (exit code 0 = pass)

import * as anchor from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { chainClock, connect, dataDir, errorCode, homeDir, keyFile, keysDir, loadKeypair, pdas } from "../src/chain";
import { Store } from "../src/store";
import { launchKeepers, stopAll } from "./launch-keepers";
import { keeperNames, setup } from "./localnet-setup";

const WINDOWS = 5;
const TIMEOUT_MS = 25 * 60 * 1000;
/** tao-mining's flat reward per character in base units (12,500,000 / 661 TAO, floored). */
const REWARD = BigInt("18910741301059");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e] ${s}`);

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.TAO_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const keepers = keeperNames().map((n) => keyFile(keysDir(), n));
  const byKey = new Map(keepers.map((k) => [k.publicKey.toBase58(), k]));

  log("starting 7 keeper daemons");
  const children = launchKeepers(keeperNames(), true);
  let keeper1Stopped = false;
  let keeper1Restarted = false;

  // Blessed wallets that transact normally.
  const wallets = Array.from({ length: 6 }, () => Keypair.generate());
  const fund = new Transaction();
  for (const w of wallets) fund.add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: w.publicKey, lamports: LAMPORTS_PER_SOL }));
  await sendAndConfirmTransaction(conn, fund, [payer], { commitment: "confirmed" });

  const blessed = new Set<string>();
  const reported = new Set<string>(); // signatures already voted in
  const pending: { w: Keypair; sig: Buffer; slot: number; window: number }[] = [];
  let factsVoted = 0;
  const started = Date.now();

  const settledAndClean = async () => {
    for (let i = 0; i < WINDOWS; i++) {
      const w: any = await p.mining.account.miningWindow.fetchNullable(a.window(i));
      if (!w || !("settled" in w.status)) return false;
      if ((await factsOf(i)).length > 0) return false;
    }
    return true;
  };
  const factsOf = (i: number) =>
    p.mining.account.miningFact.all([{ memcmp: { offset: 9, bytes: anchor.utils.bytes.bs58.encode(u64(i)) } }]);

  try {
    while (!(await settledAndClean())) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out waiting for 5 settled windows");
      children.forEach((c, k) => {
        if (c.exitCode !== null && !(k === 0 && keeper1Stopped && !keeper1Restarted)) throw new Error(`${keeperNames()[k]} exited`);
      });
      const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
      const next = cfg.nextWindowIndex.toNumber();
      // Take keeper-1 down for a while, then bring it back.
      if (!keeper1Stopped && next - 1 >= 2) {
        keeper1Stopped = true;
        log("stopping keeper-1 (the others must cover for it)");
        await stopAll([children[0]]);
      } else if (keeper1Stopped && !keeper1Restarted && next - 1 >= 4) {
        keeper1Restarted = true;
        log("restarting keeper-1 (it resumes from its own database)");
        children[0] = launchKeepers(["keeper-1"], true)[0];
      }
      if (cfg.windowOpen && next - 1 < WINDOWS) {
        const i = next - 1;
        const win: any = await p.mining.account.miningWindow.fetch(a.window(i));
        const { now } = await chainClock(conn);
        // Bless each wallet once (while a window is open).
        for (const w of wallets) {
          if (blessed.has(w.publicKey.toBase58())) continue;
          try {
            await p.mining.methods.blessWallet().accounts({
              wallet: w.publicKey, config: a.config, window: a.window(i), blessingRecord: a.blessing(w.publicKey),
              pendingSol: a.pendingSol, taoMint: a.taoMint, walletTao: a.taoAccountOf(w.publicKey),
              tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID, associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
            }).signers([w]).rpc();
            blessed.add(w.publicKey.toBase58());
            log(`blessed ${w.publicKey.toBase58().slice(0, 8)} in window ${i}`);
          } catch (e) {
            log(`bless failed: ${errorCode(e)}`);
          }
        }
        // Blessed wallets transact now and then while the window has time left.
        if (now < win.closesAt.toNumber() - 5) {
          for (const w of wallets) {
            if (!blessed.has(w.publicKey.toBase58()) || Math.random() < 0.5) continue;
            const sig = await sendAndConfirmTransaction(
              conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: w.publicKey, toPubkey: w.publicKey, lamports: 1 })),
              [w], { commitment: "confirmed" }
            );
            const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
            if (tx && tx.slot > win.openedAtSlot.toNumber()) {
              pending.push({ w, sig: Buffer.from(anchor.utils.bytes.bs58.decode(sig)), slot: tx.slot, window: i });
            }
          }
        }
        // STAND-IN REPORTER (step 5b replaces this): once the window's rotation is
        // drawn, 2/3 of it vote each transaction in.
        if (win.rotationDrawn) {
          const committee: PublicKey[] = win.rotation.slice(0, win.rotationLen);
          const need = Math.ceil((committee.length * 2) / 3);
          for (const f of pending.filter((x) => x.window === i && !reported.has(x.sig.toString("hex")))) {
            const seed = sha256(f.sig);
            let ok = true;
            for (const k of committee.slice(0, need)) {
              const kp = byKey.get(k.toBase58())!;
              try {
                await p.mining.methods
                  .submitFact(new anchor.BN(i), f.w.publicKey, Array.from(f.sig), new anchor.BN(f.slot), Array.from(seed))
                  .accounts({
                    payer: payer.publicKey, keeper: kp.publicKey, keeperOperator: a.keeperOperator(kp.publicKey), config: a.config,
                    window: a.window(i), blessingRecord: a.blessing(f.w.publicKey), fact: a.fact(i, seed),
                    participation: a.participation(i, f.w.publicKey), systemProgram: SystemProgram.programId,
                  }).signers([kp]).rpc();
              } catch (e) {
                const code = errorCode(e);
                if (!code.includes("DuplicateVote") && !code.includes("FactAlreadyFinalized")) {
                  ok = false;
                  log(`vote failed: ${code}`);
                  break;
                }
              }
            }
            if (ok) {
              reported.add(f.sig.toString("hex"));
              factsVoted++;
            }
          }
        }
      }
      await sleep(2000);
    }

    // --- checks ---------------------------------------------------------------
    log("windows 0-4 settled and clean; checking");
    const failures: string[] = [];
    const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
    const next = cfg.nextWindowIndex.toNumber();
    let mintedAll = BigInt(0);
    const windows: any[] = [];
    for (let i = 0; i < next; i++) {
      const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
      mintedAll += BigInt(w.minted.toString());
      if (i < WINDOWS) {
        windows.push({
          window: i, status: Object.keys(w.status)[0], participants: w.participants, hashWinners: w.hashWinners,
          factsConfirmed: w.factsConfirmed, factsResolved: w.factsResolved, rollCaptured: w.rollCaptured,
          minted: w.minted.toString(),
        });
        if (BigInt(w.minted.toString()) !== REWARD) failures.push(`window ${i} minted ${w.minted} instead of ${REWARD}`);
        if (w.factsResolved !== w.factsConfirmed) failures.push(`window ${i}: ${w.factsResolved}/${w.factsConfirmed} facts resolved`);
        const parts = await p.mining.account.participation.all([{ memcmp: { offset: 40, bytes: anchor.utils.bytes.bs58.encode(u64(i)) } }]);
        if (parts.length > 0) failures.push(`window ${i}: ${parts.length} participation records left`);
      }
    }
    const supply = BigInt((await conn.getTokenSupply(a.taoMint, "confirmed")).value.amount);
    if (supply !== mintedAll) failures.push(`TAO supply ${supply} != minted by windows ${mintedAll}`);
    const confirmed = windows.reduce((s, w) => s + w.factsConfirmed, 0);
    if (confirmed === 0) failures.push("no facts were confirmed - the payout path never ran");
    const keeperStatus = [];
    for (const [n, k] of keeperNames().map((n, i) => [n, keepers[i]] as const)) {
      const op: any = await p.keeper.account.keeperOperator.fetch(a.keeperOperator(k.publicKey));
      const beats = op.presenceBits.toString(2).split("").filter((c: string) => c === "1").length;
      keeperStatus.push({ name: n, heartbeatPeriods: beats, balanceSol: (await conn.getBalance(k.publicKey)) / LAMPORTS_PER_SOL });
      if (beats === 0) failures.push(`${n} never sent a heartbeat`);
    }
    children.forEach((c, i) => {
      if (c.exitCode !== null) failures.push(`${keeperNames()[i]} is not running`);
    });
    if (!(keeper1Stopped && keeper1Restarted)) failures.push("keeper-1 was not stopped and restarted as planned");

    // What the daemons did: attempts that failed are mostly a back-up arriving just
    // after someone else finished (refused in simulation, so no fee was paid).
    await stopAll(children);
    for (const k of keeperStatus as any[]) {
      const st = new Store(path.join(dataDir(), `${k.name}.sqlite`));
      const c = st.actionCounts();
      st.close();
      k.actionsDone = c.ok;
      k.actionsRefused = c.failed;
    }
    const report = {
      result: failures.length === 0 ? "PASS" : "FAIL",
      failures,
      minutes: Math.round((Date.now() - started) / 6000) / 10,
      factsVotedByStandInReporter: factsVoted,
      keeper1StoppedAndRestarted: keeper1Stopped && keeper1Restarted,
      windows,
      taoSupply: supply.toString(),
      windowsOpenedSoFar: next,
      keepers: keeperStatus,
    };
    fs.writeFileSync(path.join(homeDir(), "e2e-5a-report.json"), JSON.stringify(report, null, 2));
    console.table(windows);
    console.table(keeperStatus);
    log(`${report.result}${failures.length ? ": " + failures.join("; ") : ""} (report: ${path.join(homeDir(), "e2e-5a-report.json")})`);
    return failures.length === 0;
  } finally {
    await stopAll(children);
  }
}

function u64(i: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(i));
  return b;
}

main().then(
  (ok) => process.exit(ok ? 0 : 1),
  (e) => {
    console.error(`[e2e] FAIL: ${String(e?.message ?? e)}`);
    process.exit(1);
  }
);
