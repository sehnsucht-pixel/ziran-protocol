// One vote per wallet per window, end to end on a fresh chain (66A-66H; piece 1: 67A-67G;
// piece 3: 69A-69H). The keeper and indexer daemons run the windows and do all the tally
// work - the indexer serves each wallet's signed list, the keepers check and vote it,
// prove the winners, finalize, pay and close the tallies. This script only watches, and
// tries the things the program must refuse. It checks:
//   - a window before the switch still works the per-transaction way, and the off-chain
//     match rule here agrees with the program's own on every confirmed fact;
//   - `start_tallies` works once, only with the upgrade key, only for a window ahead;
//   - in the first per-wallet window: no vote before close; 4 wallets (1, 6, 55 and 3
//     transactions) confirmed by the daemons with 2/3 of the committee before the deadline,
//     each the wallet's true list; the 55 counted as 50; a malformed tally, a second
//     version and a late vote refused; per-transaction votes refused, and none sent;
//   - after the roll: the daemons prove exactly the winners the rule gives off-chain (a
//     non-matching entry and a broken proof refused), finalize waits out the proof time,
//     and the window settles and pays every participant;
//   - the daemons close the tallies after settlement, their deposits back to whoever paid;
//   - piece 4 (70A-70D): what the site serves - the open window's transactions the indexer
//     has seen; the closed window's tally and votes beside the next open one; after the
//     roll, each wallet's match; once settled, its kept list with every entry's guess, the
//     window's attempts counted, "each wallet", and its books complete.
// Also measures how many wallets fit in one vote (67C). Writes
// $ZIRAN_HOME/e2e-tallies-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-tallies.sh

import * as anchor from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { participationScore } from "../src/appviews";
import { chainClock, connect, homeDir, keysDir, loadKeypair, pdas, u64Le } from "../src/chain";
import { sendAndConfirmTransaction } from "../src/send";
import { proofGrace, reportingDeadline } from "../src/deadlines";
import { timingFor } from "../src/timing";
import { Attempt, Tally, decodeWalletTally, expectedHexAt, guessOf, proof, tallyOf, tallySeed, winningEntry } from "../src/tally";
import { daemonLogProblems, launchDashboard, launchIndexer, launchKeepers, stopAll, tallySends } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-tallies] ${s}`);
const ROOT = path.join(__dirname, "..", "..");
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "chapters.json"), "utf8"));
const TEXT = [...(DATA.full_text as string)];
const expectedHex = (character: number) => parseInt(DATA.hex_mappings[TEXT[character]], 16);
const PLAN = [1, 6, 55, 3]; // transactions each wallet sends in the per-wallet window
const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
const readTally = async (conn: any, at: PublicKey) => decodeWalletTally((await conn.getAccountInfo(at, "processed"))!.data);

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const m: any = p.mining;
  const cfg = () => m.account.protocolConfig.fetch(a.config, "processed") as Promise<any>;
  const win = (i: number) => m.account.miningWindow.fetch(a.window(i), "processed") as Promise<any>;
  const keys = keeperNames().map((n) => loadKeypair(path.join(keysDir(), `${n}.json`)));
  const failures: string[] = [];
  const report: any = {};
  const check = (ok: boolean, what: string) => { if (!ok) failures.push(what); log(`${ok ? "ok" : "FAIL"}: ${what}`); };
  /** Runs `f`, which must fail with this program error (by name). */
  async function refused(what: string, name: string, f: () => Promise<unknown>) {
    try { await f(); check(false, `${what}: went through (expected ${name})`); }
    catch (e: any) { const got = String(e?.error?.errorCode?.code ?? e?.message ?? e); check(got.includes(name), `${what}: refused with ${name}${got.includes(name) ? "" : ` - got ${got.slice(0, 200)}`}`); }
  }
  const SITE = 8782;
  const children = [launchIndexer(INDEXER_NAME, 8765, true), ...launchKeepers(keeperNames(), true), launchDashboard(SITE)];
  const siteGet = async (view: string): Promise<any | null> => {
    try { const r = await fetch(`http://127.0.0.1:${SITE}${view}`, { signal: AbortSignal.timeout(10_000) }); return r.ok ? await r.json() : null; } catch { return null; }
  };
  /** Asks the site until `ok` holds (or `ms` pass); returns the last answer. */
  const siteUntil = async (view: string, ok: (x: any) => boolean, ms: number) => {
    const t = Date.now();
    let x: any = null;
    while (Date.now() - t < ms) { x = await siteGet(view); if (x && ok(x)) return x; await sleep(1000); }
    return x;
  };
  try {
    // --- the wallets ---------------------------------------------------------------------
    const wallets = PLAN.map(() => Keypair.generate());
    for (const w of wallets)
      await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: w.publicKey, lamports: 2 * LAMPORTS_PER_SOL })), [payer]);
    /** One transaction the wallet pays for (a 1-lamport transfer to itself). */
    const send = async (w: Keypair, n: number): Promise<Attempt> => {
      const sig = await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: w.publicKey, toPubkey: w.publicKey, lamports: 1 + n })), [w]);
      const st = (await conn.getSignatureStatuses([sig])).value[0];
      return { signature: Buffer.from(anchor.utils.bytes.bs58.decode(sig)), slot: st!.slot };
    };
    const openWindowNow = async (): Promise<number> => {
      for (;;) {
        const c = await cfg();
        if (c.windowOpen) {
          const i = c.nextWindowIndex.toNumber() - 1;
          const { now } = await chainClock(conn);
          if (now < (await win(i)).closesAt.toNumber() - 25) return i;
        }
        await sleep(1500);
      }
    };

    // --- 1. a per-transaction window ---------------------------------------------------
    const L = await openWindowNow();
    for (const w of wallets)
      await m.methods.blessWallet().accounts({
        wallet: w.publicKey, config: a.config, window: a.window(L), blessingRecord: a.blessing(w.publicKey),
        pendingSol: a.pendingSol, ziranMint: a.ziranMint, walletZiran: a.ziranAccountOf(w.publicKey),
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID, associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      }).signers([w]).rpc();
    log(`4 wallets blessed in window ${L}`);
    let legacySent = 0;
    for (const w of wallets) for (let k = 0; k < 2; k++) { await send(w, k); legacySent++; }
    check(!(await win(L)).tallies, `window ${L} (before the switch) is confirmed per transaction`);

    // --- 2. the switch -------------------------------------------------------------------
    const programData = PublicKey.findProgramAddressSync([m.programId.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"))[0];
    const startTallies = (authority: Keypair, from: number) =>
      m.methods.startTallies(new anchor.BN(from)).accounts({ authority: authority.publicKey, config: a.config, program: m.programId, programData }).signers([authority]).rpc();
    const T = L + 1;
    await refused("start_tallies signed by someone other than the upgrade key", "TallyStartNotAllowed", () => startTallies(keys[0], T));
    await refused("start_tallies for a window already open", "TallyStartNotAllowed", () => startTallies(payer, L));
    await startTallies(payer, T);
    check((await cfg()).tallyFromWindow.toNumber() === T, `per-wallet tallies start at window ${T}`);
    await refused("start_tallies a second time", "TallyStartNotAllowed", () => startTallies(payer, T + 5));

    // --- 3. the first per-wallet window: transactions ----------------------------------
    for (;;) { const c = await cfg(); if (c.windowOpen && c.nextWindowIndex.toNumber() - 1 === T) break; await sleep(1000); }
    let w = await win(T);
    check(w.tallies, `window ${T} is confirmed one wallet at a time`);
    // The per-transaction window's facts, read in the background as soon as they are all
    // resolved (it settles while this window runs; its records close a window's length later).
    const legacyRead = (async () => {
      while (["open", "closed"].includes(Object.keys((await win(L)).status)[0])) await sleep(500);
      const lw = await win(L);
      const facts = (await m.account.miningFact.all()).filter((f: any) => f.account.windowIndex.toNumber() === L && f.account.outcomeResolved);
      return { lw, facts };
    })();
    // All at once (a test window is 60 seconds): every transaction sent, then confirmed.
    const sent: Attempt[][] = await Promise.all(wallets.map((wk, j) => Promise.all(Array.from({ length: PLAN[j] }, (_, r) => send(wk, 100 + r)))));
    const { now: sentAt } = await chainClock(conn);
    check(sentAt < w.closesAt.toNumber(), `every transaction landed while window ${T} was open (${w.closesAt.toNumber() - sentAt} s to spare)`);
    const tallies: Tally[] = sent.map((s) => tallyOf(s));
    log(`window ${T}: sent ${sent.map((s) => s.length).join(", ")}; counted ${tallies.map((t) => t.attempts).join(", ")}`);
    check(tallies[2].attempts === 50, "55 transactions: the first 50 by slot count");
    // 70B: while the window is open the site shows what the indexer has seen, not counted yet.
    {
      const st = await siteUntil("/api/state", (x) => x.current?.index === T, 20_000);
      check(st?.current?.tallies === true, `the site's state says window ${T} is counted one wallet at a time`);
      const v = await siteUntil(`/api/wallet?address=${wallets[1].publicKey.toBase58()}`, (x) => x.current?.window === T && (x.current?.tally?.seen?.length ?? 0) >= sent[1].length, 20_000);
      check(v?.current?.counting === "wallet" && v.current.tally?.seen?.length === sent[1].length && v.current.attempts === 0,
        `the site shows wallet 2's ${v?.current?.tally?.seen?.length ?? 0} of ${sent[1].length} transactions seen while window ${T} is open, none counted yet`);
    }
    const tallyPda = (i: number, wallet: PublicKey, t: Tally) => PublicKey.findProgramAddressSync([Buffer.from("tally"), u64Le(i), tallySeed(wallet, t)], m.programId)[0];
    const reportOf = (t: Pick<Tally, "attempts" | "root" | "firstSlot" | "lastSlot">) => ({ attempts: t.attempts, root: Array.from(t.root), firstSlot: new anchor.BN(t.firstSlot), lastSlot: new anchor.BN(t.lastSlot) });
    const voteIx = (k: Keypair, i: number, group: { wallet: PublicKey; t: Tally }[], withDetails = true) =>
      m.methods.submitTallies(new anchor.BN(i), withDetails ? group.map((g) => reportOf(g.t)) : []).accounts({
        payer: k.publicKey, keeper: k.publicKey, keeperOperator: a.keeperOperator(k.publicKey), work: a.keeperWork(k.publicKey),
        config: a.config, window: a.window(i), treasuryNotifier: a.miningNotifier, depositFloat: a.depositFloat, floatBook: a.floatBook,
        treasuryProgram: p.treasury.programId, systemProgram: SystemProgram.programId,
      }).remainingAccounts(group.flatMap((g) => [writable(tallyPda(i, g.wallet, g.t)), writable(a.participation(i, g.wallet)), writable(a.blessing(g.wallet))]));
    const vote = (k: Keypair, i: number, group: { wallet: PublicKey; t: Tally }[], withDetails = true) =>
      voteIx(k, i, group, withDetails).signers([k]).rpc();
    const all = wallets.map((wk, j) => ({ wallet: wk.publicKey, t: tallies[j] }));

    // 67C: how many wallets fit in one vote transaction (legacy transaction, 1,232 bytes).
    const fits = async (withDetails: boolean) => {
      let n = 1;
      for (; n < 40; n++) {
        const group = Array.from({ length: n + 1 }, () => ({ wallet: Keypair.generate().publicKey, t: tallies[1] }));
        const tx = new Transaction().add(await voteIx(keys[0], T, group, withDetails).instruction());
        tx.feePayer = keys[0].publicKey;
        tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
        try { tx.serialize({ requireAllSignatures: false, verifySignatures: false }); } catch { break; }
      }
      return n;
    };
    report.walletsPerVote = { firstVote: await fits(true), agreeingVote: await fits(false) };
    log(`67C: ${report.walletsPerVote.firstVote} wallets fit in a first vote (with details), ${report.walletsPerVote.agreeingVote} in an agreeing vote`);

    await refused("a wallet vote while the window is open", "TallyBeforeClose", () => vote(keys[0], T, all.slice(0, 1)));
    // Per-transaction voting is refused in a per-wallet window.
    const f0 = sent[0][0];
    const factSeedPda = a.fact(T, f0.signature, wallets[0].publicKey, f0.slot);
    await refused("a per-transaction vote in a per-wallet window", "WindowUsesTallies", () =>
      m.methods.submitFacts(new anchor.BN(T), [{ txSignature: Array.from(f0.signature), landingSlot: new anchor.BN(f0.slot) }]).accounts({
        payer: keys[0].publicKey, keeper: keys[0].publicKey, keeperOperator: a.keeperOperator(keys[0].publicKey), work: a.keeperWork(keys[0].publicKey),
        config: a.config, window: a.window(T), treasuryNotifier: a.miningNotifier, depositFloat: a.depositFloat, floatBook: a.floatBook,
        treasuryProgram: p.treasury.programId, systemProgram: SystemProgram.programId,
      }).remainingAccounts([writable(factSeedPda), writable(a.participation(T, wallets[0].publicKey)), writable(a.blessing(wallets[0].publicKey))]).signers([keys[0]]).rpc());

    // --- 4. close: the keepers' daemons vote the tallies (piece 3: 69A-69H) ----------------
    while (!("closed" in (w = await win(T)).status)) {
      if (!("open" in w.status)) throw new Error(`window ${T} went past closed (${Object.keys(w.status)[0]}) before the votes`);
      await sleep(250);
    }
    const deadline = reportingDeadline(w, await cfg());
    // 72D, 72F: the program keeps the window's own deadline in its record. The test build's
    // stays flat (6 seconds, 71B) however many wallets are blessed.
    const flat = (await cfg()).reportingGraceSlots.toNumber();
    if (Number(w.reportingDeadlineSlot ?? 0) - w.closedAtSlot.toNumber() !== flat)
      throw new Error(`window ${T}'s recorded reporting deadline is ${w.reportingDeadlineSlot} (closed at ${w.closedAtSlot.toNumber()}), not the test build's flat ${flat} slots after the close`);
    log(`window ${T}'s recorded reporting deadline: slot ${w.reportingDeadlineSlot}, the test build's flat ${flat} slots after the close (72D, 72F)`);
    const committee: PublicKey[] = (w.rotationDrawn ? w.rotation.slice(0, w.rotationLen) : w.inheritedRotation.slice(0, w.inheritedLen));
    const voters = keys.filter((k) => committee.some((c) => c.equals(k.publicKey)));
    const need = Math.ceil((committee.length * 2) / 3);
    log(`window ${T} closed at slot ${w.closedAtSlot.toNumber()}; votes until slot ${deadline}; committee ${committee.length}, ${need} votes confirm - the daemons vote`);
    // A malformed tally is refused whoever sends it (here, a keeper on the committee).
    // (Sent the moment the close is seen: until the close is confirmed the chain may still
    // answer "before close" - asked again then.)
    await refused("a tally of 51 attempts", "BadTally", async () => {
      for (let k = 0; ; k++) {
        try { return await vote(voters[0], T, [{ wallet: wallets[1].publicKey, t: { ...tallies[1], attempts: 51 } as Tally }]); }
        catch (e: any) { if (k < 10 && String(e?.error?.errorCode?.code ?? e).includes("TallyBeforeClose")) { await sleep(200); continue; } throw e; }
      }
    });
    // Each wallet's tally confirmed by the daemons before the deadline.
    const t0 = Date.now();
    const confirmedAt: (number | null)[] = wallets.map(() => null);
    while ((await conn.getSlot("processed")) <= deadline + 2 && confirmedAt.some((x) => x === null)) {
      for (let j = 0; j < wallets.length; j++) {
        if (confirmedAt[j] !== null) continue;
        const info = await conn.getAccountInfo(tallyPda(T, wallets[j].publicKey, tallies[j]), "processed");
        if (info && decodeWalletTally(info.data).consensusFinalized) confirmedAt[j] = (Date.now() - t0) / 1000;
      }
      // A second version, once one is confirmed and the deadline hasn't passed, is refused.
      if (confirmedAt[1] !== null && report.secondVersion === undefined && (await conn.getSlot("processed")) < deadline - 1) {
        const other = tallyOf(sent[1].slice(0, 5));
        try { await vote(voters[0], T, [{ wallet: wallets[1].publicKey, t: other }]); report.secondVersion = "went through"; }
        catch (e: any) { report.secondVersion = String(e?.error?.errorCode?.code ?? e?.message ?? e).slice(0, 80); }
      }
      await sleep(200);
    }
    report.confirmedSecsAfterClose = confirmedAt;
    if (report.secondVersion !== undefined) check(/TallyAlreadyConfirmed|FactSubmissionClosed/.test(report.secondVersion), `a second version of a confirmed wallet's tally refused (${report.secondVersion})`);
    else log("(the deadline came before a second version could be tried; piece 1's run showed it refused with TallyAlreadyConfirmed)");
    for (let j = 0; j < wallets.length; j++) {
      const info = await conn.getAccountInfo(tallyPda(T, wallets[j].publicKey, tallies[j]), "processed");
      const t = info ? decodeWalletTally(info.data) : null;
      const pr: any = await m.account.participation.fetchNullable(a.participation(T, wallets[j].publicKey), "processed");
      check(!!t && t.consensusFinalized && t.votes.length >= need, `wallet ${j + 1}'s tally confirmed by the daemons with ${t?.votes.length ?? 0} votes (${confirmedAt[j] === null ? "not in time" : `${confirmedAt[j]!.toFixed(1)} s after close`})`);
      check(!!t && t.attempts === tallies[j].attempts && t.root.equals(tallies[j].root) && t.firstSlot === tallies[j].firstSlot && t.lastSlot === tallies[j].lastSlot,
        `wallet ${j + 1}'s tally record is the wallet's true list (${t?.attempts ?? 0} attempts, expected ${tallies[j].attempts})`);
      check(!!pr && pr.counted && pr.attempts === tallies[j].attempts, `wallet ${j + 1} takes part with ${pr?.attempts ?? 0} attempts (expected ${tallies[j].attempts})`);
    }
    w = await win(T);
    check(w.participants === wallets.length, `window ${T}: ${w.participants} participants`);
    check(w.factsConfirmed === 0, `window ${T}: no per-transaction facts`);
    // 70B: with the next window open, the site shows the closed one's tally beside it.
    {
      const v = await siteUntil(`/api/wallet?address=${wallets[2].publicKey.toBase58()}`, (x) => x.current?.previous?.window === T && !!x.current.previous.tally?.record?.confirmed, 20_000);
      const r = v?.current?.previous?.tally?.record;
      check(!!r && r.confirmed && r.attempts === 50 && r.votes >= need, `the site shows wallet 3's tally for window ${T} confirmed: ${r ? `${r.attempts} attempts, ${r.votes} votes` : "not shown"} (beside window ${v?.current?.window ?? "?"})`);
    }
    report.tallyRecordLamports = await conn.getBalance(tallyPda(T, wallets[0].publicKey, tallies[0]), "processed");
    // A late vote, after the reporting deadline.
    // (A couple of slots past it: the node's newest slot can run ahead of the one a sent
    // transaction is checked in.)
    while ((await conn.getSlot("confirmed")) <= deadline + 2) await sleep(200);
    await refused("a wallet vote after the reporting deadline", "FactSubmissionClosed", () => vote(voters[voters.length - 1], T, all.slice(0, 1)));

    // --- 5. the roll; the daemons prove the winners ---------------------------------------
    while (!(w = await win(T)).rollCaptured) {
      if (!("closed" in w.status)) break;
      await sleep(250);
    }
    const roll = Buffer.from(w.roll);
    const hex = expectedHex(w.targetCharacterIndex);
    check(expectedHexAt(w.targetCharacterIndex) === hex, `the daemons' character table agrees with data/chapters.json (character ${w.targetCharacterIndex}: hex ${hex.toString(16)})`);
    const proveIx = (items: { j: number; idx: number; t: Tally; siblings?: Buffer[]; sig?: Buffer }[]) =>
      m.methods.proveWins(new anchor.BN(T), items.map((x) => ({
        index: x.idx, txSignature: Array.from(x.sig ?? x.t.counted[x.idx].signature), landingSlot: new anchor.BN(x.t.counted[x.idx].slot),
        siblings: (x.siblings ?? proof(x.t.leaves, x.idx)).map((s) => Array.from(s)),
      }))).accounts({ worker: null, work: null, window: a.window(T) })
        .remainingAccounts(items.flatMap((x) => [writable(tallyPda(T, wallets[x.j].publicKey, x.t)), writable(a.participation(T, wallets[x.j].publicKey))]));
    const winners = tallies.map((t, j) => ({ j, t, idx: winningEntry(t, roll, hex) })).filter((x) => x.idx !== null) as { j: number; t: Tally; idx: number }[];
    log(`roll captured at slot ${w.rollCapturedAtSlot.toNumber()}; character ${w.targetCharacterIndex} (hex ${hex.toString(16)}); off-chain, ${winners.length} of ${wallets.length} wallets matched`);
    // 70B: after the roll, the site works out each wallet's match from the confirmed list
    // (read once, while the window is still being counted; proofs may already be landing).
    {
      const matches = await Promise.all(wallets.map((wk) => siteGet(`/api/wallet?address=${wk.publicKey.toBase58()}`)));
      const seen = matches.map((v) => v?.current?.previous?.window === T && v.current.previous.tally?.rolled ? v.current.previous.tally : null);
      if (seen.every((x) => x)) {
        const agree = seen.filter((x, j) => x!.matched === (winningEntry(tallies[j], roll, hex) !== null) && x!.target === hex).length;
        check(agree === wallets.length, `the site's match for each wallet agrees with the rule off-chain (${agree} of ${wallets.length})`);
      } else log("(the site's view after the roll wasn't read in time: the history check below covers the matches)");
    }
    // While the proof time runs: a non-matching entry (of a wallet that didn't win) and a
    // broken proof are refused whoever sends them.
    const nonWinners = tallies.map((t, j) => ({ j, t })).filter((x) => !winners.some((y) => y.j === x.j)).sort((x, y) => y.t.attempts - x.t.attempts);
    if ("closed" in (await win(T)).status && nonWinners.length) {
      const nw = nonWinners[0];
      await refused("proving an entry that didn't match", "NoMatch", () => proveIx([{ j: nw.j, t: nw.t, idx: 0 }]).rpc());
      if (nw.t.attempts > 1) {
        const badSib = proof(nw.t.leaves, 0).map((s, k) => (k === 0 ? Buffer.from(s.map((b, n) => (n === 0 ? b ^ 1 : b))) : s));
        await refused("a proof with a wrong sibling", "BadProof", () => proveIx([{ j: nw.j, t: nw.t, idx: 0, siblings: badSib }]).rpc());
      } else {
        const other = Buffer.from(nw.t.counted[0].signature.map((b, n) => (n === 0 ? b ^ 1 : b)));
        await refused("a proof for a signature that isn't the entry's", "BadProof", () => proveIx([{ j: nw.j, t: nw.t, idx: 0, sig: other }]).rpc());
      }
    } else log("(every wallet won, or the window moved on: no non-winner to try)");
    // The window waits out the proof time; then the daemons finalize it.
    const tFin = Date.now();
    while ("closed" in (w = await win(T)).status) {
      if (Date.now() - tFin > 3 * 60_000) throw new Error(`window ${T} wasn't finalized`);
      await sleep(250);
    }
    const finalizedAt = await conn.getSlot("processed");
    check(finalizedAt > w.rollCapturedAtSlot.toNumber() + proofGrace(w, await cfg(), timingFor(60)), `window ${T} finalized after the proof time (by slot ${finalizedAt}; the roll at ${w.rollCapturedAtSlot.toNumber()})`);
    const winSet = new Set(winners.map((x) => x.j));
    const score = tallies.reduce((s, t, j) => (winSet.has(j) ? s : s + participationScore(t.attempts)), BigInt(0));
    check(w.hashWinners === winners.length, `window ${T}: the daemons proved ${w.hashWinners} hash winner(s); the rule off-chain gives ${winners.length}`);
    check(BigInt(w.totalScore.toString()) === score, `window ${T}: participation score ${w.totalScore.toString()} on the chain, ${score} by the rule off-chain`);
    for (let j = 0; j < wallets.length; j++) {
      const pr: any = await m.account.participation.fetchNullable(a.participation(T, wallets[j].publicKey), "processed");
      check(!!pr && pr.won === winSet.has(j), `wallet ${j + 1}: ${pr?.won ? "a hash winner" : "not a winner"}, as the rule gives`);
    }
    if (winners.length) await refused("proving a winner again after finalize", "WindowAlreadyFinalized", () => proveIx([winners[0]]).rpc());
    report.window = { index: T, sent: sent.map((s) => s.length), counted: tallies.map((t) => t.attempts), winners: winners.map((x) => x.j + 1) };

    // --- the per-transaction window agreed with the rule too ---------------------------
    {
      const { lw, facts } = await legacyRead;
      const lhex = expectedHex(lw.targetCharacterIndex);
      const agree = facts.filter((f: any) => (guessOf(Buffer.from(f.account.txSignature), Buffer.from(lw.roll)) === lhex) === f.account.won).length;
      check(facts.length === legacySent, `window ${L}: ${facts.length} of the ${legacySent} transactions confirmed and resolved per transaction`);
      check(agree === facts.length && facts.length > 0, `window ${L}: the off-chain rule agrees with the program on ${agree} of ${facts.length} facts`);
    }

    // --- 7. settlement, then the tallies close ------------------------------------------
    const tSettle = Date.now();
    while (!("settled" in (w = await win(T)).status)) {
      if (Date.now() - tSettle > 6 * 60_000) throw new Error(`window ${T} didn't settle (status ${Object.keys(w.status)[0]})`);
      await sleep(2000);
    }
    check(w.participantsPaid === wallets.length, `window ${T} settled: ${w.participantsPaid} of ${wallets.length} participants paid`);
    for (let j = 0; j < wallets.length; j++) {
      const bal = await conn.getTokenAccountBalance(a.ziranAccountOf(wallets[j].publicKey)).catch(() => null);
      check(!!bal && Number(bal.value.amount) > 0, `wallet ${j + 1} holds ${bal?.value.uiAmountString ?? "no"} ZIRAN`);
    }
    // 70A, 70C, 70D: once settled, the site's history - each wallet's kept list with every
    // entry's guess, the window's attempts and how it was counted, and its books complete.
    {
      const total = tallies.reduce((x, t) => x + t.attempts, 0);
      const h = await siteUntil("/api/history", (x) => (x.windows ?? []).some((r: any) => r.idx === T && r.facts === total), 30_000);
      const row = (h?.windows ?? []).find((r: any) => r.idx === T);
      check(!!row && row.facts === total && row.tallies === 1, `the site's history: window ${T} counted ${row?.facts ?? "?"} attempts (expected ${total}), each wallet (${row?.tallies})`);
      for (let j = 0; j < wallets.length; j++) {
        const v = await siteUntil(`/api/wallet?address=${wallets[j].publicKey.toBase58()}`, (x) => x.lastFacts?.window === T && x.lastFacts.listKept && x.recent?.[0]?.window === T, 30_000);
        const lf = v?.lastFacts;
        const guesses = lf?.facts?.map((f: any) => f.guess) ?? [];
        const want = tallies[j].counted.map((c) => guessOf(c.signature, roll));
        const sameGuesses = lf?.facts?.length === tallies[j].attempts
          && lf.facts.every((f: any) => { const k = tallies[j].counted.findIndex((c) => anchor.utils.bytes.bs58.encode(c.signature) === f.sig); return k >= 0 && f.guess === want[k] && f.won === (want[k] === hex); });
        check(!!lf && lf.counting === "wallet" && lf.listKept && sameGuesses && lf.proven === winSet.has(j),
          `the site kept wallet ${j + 1}'s list for window ${T}: ${guesses.length} entries, each with its guess${sameGuesses ? "" : " - NOT the rule's"}; ${lf?.proven ? "won" : "no win"}, as the chain says`);
        check(v?.recent?.[0]?.attempts === tallies[j].attempts && v.recent[0].complete === true, `the site's record of wallet ${j + 1} in window ${T}: ${v?.recent?.[0]?.attempts ?? "?"} attempts, books ${v?.recent?.[0]?.complete ? "complete" : "NOT complete"}`);
      }
    }
    const pdasT = all.map((g) => tallyPda(T, g.wallet, g.t));
    const payers = await Promise.all(pdasT.map(async (q) => (await readTally(conn, q)).rentPayer));
    report.tallyRentPayer = payers[0].equals(a.depositFloat) ? "deposit float" : payers[0].toBase58();
    const before = await conn.getBalance(payers[0], "processed");
    // The daemons close the tallies a window's length after the window (28C, 67E).
    const tClose = Date.now();
    for (;;) {
      const ww: any = await m.account.miningWindow.fetchNullable(a.window(T), "processed");
      if (!ww || ww.talliesOpen === 0) break;
      if (Date.now() - tClose > 5 * 60_000) break;
      await sleep(2000);
    }
    const infos = await conn.getMultipleAccountsInfo(pdasT, "processed");
    check(infos.every((x) => x === null), `window ${T}: the daemons closed every tally (${infos.filter((x) => x === null).length} of ${pdasT.length})`);
    const after = await conn.getBalance(payers[0], "processed");
    check(after > before, `the tallies' deposits went back to their payer (${report.tallyRentPayer}): +${after - before} lamports`);

    // --- 8. what the daemons sent in the tally window -------------------------------------
    const sends = tallySends(keeperNames(), T);
    report.keeperSends = sends;
    log(`window ${T}: the keepers sent ${sends.tallyVotes} tally vote(s) (largest ${sends.biggestTallyVote} wallets), ${sends.proofs} proof transaction(s), ${sends.closings} closing(s); ${sends.factVotes} per-transaction vote(s)`);
    check(sends.factVotes === 0 && sends.factTries === 0, `no per-transaction vote was sent or tried in window ${T} (${sends.factTries} tried)`);
    check(sends.tallyVotes > 0 && sends.proofs + (winners.length ? 0 : 1) > 0, `the tally window's votes${winners.length ? " and proofs" : ""} came from the daemons`);
    const indexerKept = path.join(homeDir(), "data", `${INDEXER_NAME}.sqlite`);
    report.indexerData = fs.existsSync(indexerKept) ? "kept" : "not found";

    // 71F: every keeper looked once the deadline passed, and none was alarmed.
    {
      const lines = keeperNames().flatMap((n) => { const f = path.join(homeDir(), "logs", `${n}.log`); return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n") : []; });
      const alarms = lines.filter((l) => l.includes(`ALERT: window ${T}:`));
      check(alarms.length === 0, `no keeper found wallets left uncounted or votes near the deadline in window ${T}${alarms.length ? `: ${alarms[0].slice(0, 200)}` : ""}`);
    }
    const problems = daemonLogProblems([INDEXER_NAME, ...keeperNames()]);
    report.daemonLogProblems = problems.slice(0, 20);
    failures.push(...problems);
  } finally {
    await stopAll(children);
  }
  report.failures = failures;
  fs.writeFileSync(path.join(homeDir(), "e2e-tallies-report.json"), JSON.stringify(report, null, 2));
  if (failures.length) { log(`FAIL (${failures.length}):\n  ${failures.join("\n  ")}`); process.exit(1); }
  log("PASS");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
