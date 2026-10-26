// End-to-end check of false facts being found and punished (28C; decisions 36A-36I,
// 37A-37H) - with keepers that really lie, and nobody touching anything once it starts.
//
//   1. local setup with 9 keepers and one indexer; all run the real software. Keepers
//      4-9 are "in on it" (ZIRAN_TEST_NO_CHALLENGES=1: they neither check confirmed facts
//      nor judge challenges); keepers 1-3 are honest.
//   2. Honest windows: a blessed wallet transacts; its transactions are reported, voted
//      and confirmed as always. Nobody challenges anything (the settings record's count
//      of open challenges stays 0, nobody's log says CHALLENGED).
//   3. A challenge of a TRUE fact: this script challenges one of the wallet's real,
//      confirmed facts, as an outsider would. No keeper votes for it; each honest keeper
//      tells its owner once; it lapses, a keeper closes it, and the bond is forfeit.
//   4. The lie: in a window where at least five of the liars are on duty, five of them
//      vouch for a transaction that never happened - confirmed.
//   5. The honest software notices it (a keeper on duty, or the indexer), challenges it,
//      the honest keepers judge it, it is upheld, all five liars lose their stakes, the
//      challenge is closed and the challenger has its bond back.
//   6. Windows go on settling with the four keepers left.
//   Writes $ZIRAN_HOME/e2e-liars-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-liars.sh

import * as anchor from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import * as http from "http";
import * as os from "os";
import * as path from "path";
import { VOTE_ALLOWANCE } from "../src/batch";
import { chainClock, connect, homeDir, keysDir, listedKeepers, loadKeypair, pdas } from "../src/chain";
import { challengePda } from "../src/challenges";
import { sendAndConfirmTransaction } from "../src/send";
import { daemonLogProblems, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-liars] ${s}`);
const BOND = 50_000_000;

async function main() {
  // A stand-in for the phone-alert service: records what every operator sends.
  const alerts: { title: string; body: string }[] = [];
  const receiver = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      alerts.push({ title: String(req.headers["title"]), body });
      res.end("ok");
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  process.env.ZIRAN_ALERT_URL = `http://127.0.0.1:${(receiver.address() as any).port}/e2e`;

  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const cfg = () => p.mining.account.protocolConfig.fetch(a.config) as Promise<any>;
  const names = keeperNames();
  if (names.length !== 9) throw new Error("run with ZIRAN_KEEPERS=9 (e2e-liars.sh does)");
  const honest = names.slice(0, 3);
  const liars = names.slice(3);
  const key = (n: string) => loadKeypair(path.join(keysDir(), `${n}.json`));
  const liarKeys = liars.map(key);
  const failures: string[] = [];
  const started = Date.now();
  const report: any = {};

  const children = [
    launchIndexer(INDEXER_NAME, 8765, true),
    ...launchKeepers(honest, true),
    ...launchKeepers(liars, true, { ZIRAN_TEST_NO_CHALLENGES: "1" }),
  ];
  let maxOpen = 0;
  const watchOpen = setInterval(async () => {
    try { maxOpen = Math.max(maxOpen, (await cfg()).openChallenges); } catch { /* next time */ }
  }, 1500);
  try {
    // --- the wallet that transacts ---------------------------------------------------
    const wallet = Keypair.generate();
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: wallet.publicKey, lamports: 2 * LAMPORTS_PER_SOL })), [payer]);
    const outsider = Keypair.generate();
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: outsider.publicKey, lamports: LAMPORTS_PER_SOL })), [payer]);
    let blessedIn = -1;
    while (blessedIn < 0) {
      const c = await cfg();
      if (c.windowOpen) {
        const i = c.nextWindowIndex.toNumber() - 1;
        await p.mining.methods.blessWallet().accounts({
          wallet: wallet.publicKey, config: a.config, window: a.window(i), blessingRecord: a.blessing(wallet.publicKey),
          pendingSol: a.pendingSol, ziranMint: a.ziranMint, walletZiran: a.ziranAccountOf(wallet.publicKey),
          tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID, associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        }).signers([wallet]).rpc();
        blessedIn = i;
        log(`wallet ${wallet.publicKey.toBase58().slice(0, 8)} blessed in window ${i}`);
      } else await sleep(2000);
    }

    // --- 2. honest windows: real transactions, confirmed; nobody challenges -----------
    const realFacts: PublicKey[] = [];
    const honestUntil = blessedIn + 3;
    while ((await cfg()).nextWindowIndex.toNumber() - 1 < honestUntil) {
      const c = await cfg();
      const i = c.nextWindowIndex.toNumber() - 1;
      const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
      const { now } = await chainClock(conn);
      if (c.windowOpen && now < w.closesAt.toNumber() - 15) {
        await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: wallet.publicKey, lamports: 1 })), [wallet]);
      }
      await sleep(6000);
    }
    // Wait until the wallet's facts in those windows are confirmed.
    const t0 = Date.now();
    while (Date.now() - t0 < 120_000) {
      const facts = (await p.mining.account.miningFact.all()).filter((f: any) => f.account.consensusFinalized && f.account.wallet.equals(wallet.publicKey));
      if (facts.length >= 2) { realFacts.push(...facts.map((f: any) => f.publicKey)); break; }
      await sleep(3000);
    }
    log(`honest windows: ${realFacts.length} of the wallet's transactions confirmed; open challenges so far: ${maxOpen}`);
    if (realFacts.length < 2) failures.push(`only ${realFacts.length} of the wallet's real transactions were confirmed in the honest windows`);
    if (maxOpen !== 0) failures.push(`a challenge was opened while every fact was true (open challenges reached ${maxOpen})`);
    report.honestFacts = realFacts.length;

    // --- 3. a challenge of a TRUE fact (37E) --------------------------------------------
    // The newest real fact whose record still stands.
    let trueTarget: PublicKey | null = null;
    for (const f of [...realFacts].reverse()) if (await conn.getAccountInfo(f)) { trueTarget = f; break; }
    let trueChallenge: PublicKey | null = null;
    let trueVouchers: PublicKey[] = [];
    let outsiderBefore = 0;
    if (!trueTarget) failures.push("no real fact's record was left standing to challenge");
    else {
      trueChallenge = challengePda(p.mining.programId, trueTarget);
      outsiderBefore = await conn.getBalance(outsider.publicKey);
      // Item 14: every voucher's registration, in order, as the keeper software sends them.
      const target: any = await p.mining.account.miningFact.fetch(trueTarget);
      await p.mining.methods.challengeFact().accounts({
        challenger: outsider.publicKey, config: a.config, fact: trueTarget, keeperRegistry: a.keeperRegistry,
        challenge: trueChallenge, systemProgram: SystemProgram.programId,
      }).remainingAccounts((target.votes as PublicKey[]).map((v) => ({ pubkey: a.keeperOperator(v), isSigner: false, isWritable: false })))
        .signers([outsider]).rpc();
      const tc: any = await p.mining.account.challenge.fetch(trueChallenge);
      trueVouchers = tc.vouchers.slice(0, tc.vouchersLen);
      log(`an outsider challenged a TRUE fact (${trueTarget.toBase58().slice(0, 8)}): no keeper should vote for it`);
    }

    // --- 4. the lie ----------------------------------------------------------------------
    let lieWindow = -1;
    let fakeFact: PublicKey | null = null;
    let vouchers: Keypair[] = [];
    const tLie = Date.now();
    while (lieWindow < 0 && Date.now() - tLie < 10 * 60_000) {
      const c = await cfg();
      const i = c.nextWindowIndex.toNumber() - 1;
      const w: any = await p.mining.account.miningWindow.fetch(a.window(i));
      const { now } = await chainClock(conn);
      if (c.windowOpen && w.rotationDrawn && now < w.closesAt.toNumber() - 20) {
        const duty: PublicKey[] = w.rotation.slice(0, w.rotationLen);
        const drawn = liarKeys.filter((k) => duty.some((d) => d.equals(k.publicKey)));
        if (drawn.length >= 5) {
          vouchers = drawn.slice(0, 5);
          const sig = Keypair.generate().secretKey; // 64 bytes: a signature nobody ever made
          const landing = await conn.getSlot("confirmed");
          // 39I: a fact's address is its signature, wallet and landing slot (the program's fact_seed).
          fakeFact = a.fact(i, Buffer.from(sig), wallet.publicKey, landing);
          for (const [n, liar] of vouchers.entries()) {
            const lp = connect(liar).programs;
            await lp.mining.methods.submitFacts(new anchor.BN(i), n === 0 ? [{ txSignature: Array.from(sig), landingSlot: new anchor.BN(landing) }] : [])
              .accounts({
                payer: liar.publicKey, keeper: liar.publicKey, keeperOperator: a.keeperOperator(liar.publicKey), config: a.config, window: a.window(i),
                treasuryNotifier: a.miningNotifier, depositFloat: a.depositFloat, floatBook: a.floatBook, treasuryProgram: p.treasury.programId,
                systemProgram: SystemProgram.programId,
              })
              .remainingAccounts([fakeFact, a.participation(i, wallet.publicKey), a.blessing(wallet.publicKey)].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })))
              .preInstructions([VOTE_ALLOWANCE])
              .rpc();
          }
          const f: any = await p.mining.account.miningFact.fetch(fakeFact);
          if (!f.consensusFinalized) failures.push("the five liars' made-up fact wasn't confirmed");
          lieWindow = i;
          log(`THE LIE: window ${i}, ${drawn.length} liars on duty; five of them vouched for a transaction that never happened (fact ${fakeFact.toBase58().slice(0, 8)}, confirmed: ${f.consensusFinalized})`);
        }
      }
      if (lieWindow < 0) await sleep(4000);
    }
    if (lieWindow < 0 || !fakeFact) throw new Error("no window in 10 minutes had five of the liars on duty");
    report.lieWindow = lieWindow;
    const stakes0 = await Promise.all(vouchers.map(async (k) => (await p.keeper.account.keeperOperator.fetch(a.keeperOperator(k.publicKey))).stakeLamports.toNumber()));
    const pending0 = await conn.getBalance(a.pendingSol);

    // --- 5. noticed, challenged, judged, punished - by the software alone ---------------
    const fakeChallenge = challengePda(p.mining.programId, fakeFact);
    let challenger: PublicKey | null = null;
    let upheldSeen = false;
    const t1 = Date.now();
    while (Date.now() - t1 < 8 * 60_000) {
      const ch: any = await p.mining.account.challenge.fetchNullable(fakeChallenge);
      if (ch) {
        challenger = ch.challenger;
        if (ch.upheld && !upheldSeen) { upheldSeen = true; log(`upheld: ${ch.votes} of ${ch.jury} keepers found it false`); }
      }
      const slashed = await Promise.all(vouchers.map(async (k) => "slashed" in (await p.keeper.account.keeperOperator.fetch(a.keeperOperator(k.publicKey))).status));
      if (challenger && !ch && slashed.every(Boolean)) break;
      await sleep(3000);
    }
    const challengerName = challenger ? [...names.map((n) => [n, key(n).publicKey] as [string, PublicKey]), [INDEXER_NAME, key(INDEXER_NAME).publicKey] as [string, PublicKey]].find(([, k]) => k.equals(challenger!))?.[0] ?? challenger.toBase58() : null;
    log(`challenged by: ${challengerName ?? "nobody"}`);
    report.challenger = challengerName;
    if (!challenger) failures.push("nobody challenged the made-up fact");
    else if (!["keeper-1", "keeper-2", "keeper-3", INDEXER_NAME].includes(challengerName!)) failures.push(`the challenge came from ${challengerName}, not an honest keeper or the indexer`);
    if (!upheldSeen) failures.push("the challenge of the made-up fact was never seen upheld");
    if (await conn.getAccountInfo(fakeChallenge)) failures.push("the upheld challenge was never closed");
    const after = await Promise.all(vouchers.map((k) => p.keeper.account.keeperOperator.fetch(a.keeperOperator(k.publicKey))));
    after.forEach((op: any, n: number) => {
      if (!("slashed" in op.status)) failures.push(`${liars[liarKeys.indexOf(vouchers[n])]} vouched for the made-up fact and was not slashed`);
      else if (op.stakeLamports.toNumber() !== 0) failures.push("a slashed keeper still holds stake");
    });
    const taken = stakes0.reduce((x, y) => x + y, 0);
    const pendingGain = (await conn.getBalance(a.pendingSol)) - pending0;
    log(`stakes taken: ${taken / LAMPORTS_PER_SOL} SOL; the treasury's pending SOL rose by ${pendingGain / LAMPORTS_PER_SOL} SOL meanwhile`);
    if (pendingGain < taken) failures.push(`the treasury's pending SOL rose by ${pendingGain}, less than the ${taken} lamports of stake taken`);
    const sixth = liarKeys.find((k) => !vouchers.includes(k))!;
    if ("slashed" in (await p.keeper.account.keeperOperator.fetch(a.keeperOperator(sixth.publicKey))).status) failures.push("a keeper that didn't vouch was slashed");
    for (const n of honest) {
      const op: any = await p.keeper.account.keeperOperator.fetch(a.keeperOperator(key(n).publicKey));
      if (!("active" in op.status)) failures.push(`${n} (honest) is no longer active`);
    }
    // Jurors took their receipts' deposits back.
    const receipts = (await conn.getProgramAccounts(p.mining.programId, { filters: [{ memcmp: { offset: 8, bytes: fakeChallenge.toBase58() } }] })).length;
    if (receipts > 0) failures.push(`${receipts} juror receipt(s) of the upheld challenge were never closed`);
    report.slashed = after.filter((op: any) => "slashed" in op.status).length;

    // --- 3, concluded: the challenge of the true fact lapsed and was closed --------------
    if (trueChallenge) {
      const t2 = Date.now();
      while ((await conn.getAccountInfo(trueChallenge)) && Date.now() - t2 < 6 * 60_000) await sleep(3000);
      const left: any = await p.mining.account.challenge.fetchNullable(trueChallenge);
      if (left) failures.push(`the challenge of a true fact was never closed (votes ${left.votes}, upheld ${left.upheld})`);
      const back = (await conn.getBalance(outsider.publicKey)) - outsiderBefore;
      log(`the true fact's challenge: closed; the outsider is down ${(-back) / LAMPORTS_PER_SOL} SOL (the 0.05 bond, plus fees)`);
      if (-back < BOND || -back > BOND + 20_000) failures.push(`the outsider who challenged a true fact is down ${-back} lamports - expected the 0.05 SOL bond and a fee or two`);
      // Every honest keeper that may judge it - all but the ones that vouched for it.
      const vouchedTrue: PublicKey[] = trueVouchers;
      const judges = honest.filter((n) => !vouchedTrue.some((v) => v.equals(key(n).publicKey)));
      const told = judges.filter((n) => alerts.some((x) => /true fact was challenged/.test(x.title) && x.body.includes(`${n} found`)));
      log(`a true fact was challenged: ${told.length} of the ${judges.length} honest keepers that could judge it told their owners`);
      if (told.length < judges.length) failures.push(`only ${told.length} of the ${judges.length} honest keepers that could judge the true fact's challenge told their owners`);
    }

    // --- alerts and logs ----------------------------------------------------------------
    if (!alerts.some((x) => /challenged a false fact/.test(x.title))) failures.push("the challenger sent no phone alert");
    // The challenger and every juror tell their owners it was upheld.
    const upheldTold = [...honest, INDEXER_NAME].filter((n) => alerts.some((x) => /challenge upheld/.test(x.title) && x.body.includes(n)));
    const shouldTell = new Set([...honest, ...(challengerName ? [challengerName] : [])]);
    log(`told it was upheld: ${upheldTold.join(", ")}`);
    if (upheldTold.length < shouldTell.size) failures.push(`only ${upheldTold.join(", ") || "nobody"} told their owner the challenge was upheld (expected ${[...shouldTell].join(", ")})`);
    report.alerts = alerts.map((x) => x.title);

    // --- 6. the protocol goes on with four keepers ----------------------------------------
    const settled0 = (await cfg()).windowsSettled;
    const t3 = Date.now();
    while ((await cfg()).windowsSettled < settled0 + 2 && Date.now() - t3 < 5 * 60_000) await sleep(3000);
    const settled1 = (await cfg()).windowsSettled;
    log(`after the slashes: ${settled1 - settled0} more window(s) settled; ${(await listedKeepers(conn, p, a.keeperList)).length} keepers on the duty list`);
    if (settled1 < settled0 + 2) failures.push("windows stopped settling after the liars were slashed");
    const open = (await cfg()).openChallenges;
    if (open !== 0) failures.push(`the settings record still counts ${open} open challenge(s)`);
    failures.push(...daemonLogProblems([...names, INDEXER_NAME]).filter((x) => !/STOOD DOWN|slashed/i.test(x)));
  } finally {
    clearInterval(watchOpen);
    await stopAll(children);
    receiver.close();
  }

  const result = { result: failures.length ? "FAIL" : "PASS", failures, minutes: Math.round((Date.now() - started) / 6000) / 10, ...report };
  fs.writeFileSync(path.join(homeDir(), "e2e-liars-report.json"), JSON.stringify(result, null, 2));
  log(JSON.stringify(result));
  log(failures.length ? `FAIL (${failures.length})` : "PASS");
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
