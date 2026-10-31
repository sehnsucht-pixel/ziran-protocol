// False wallet tallies found and punished, end to end on a fresh chain (66E; piece 2:
// 68A-68H). Nine keepers and the indexer run the windows; until piece 3 this script plays
// the keepers' tally work - five keepers on the committee vouching for tallies, the
// other four judging challenges - and the indexer's signed per-wallet report. It checks:
//   - one-entry challenge (68A kind 1): a tally with a made-up transaction in it is
//     challenged by pointing at that entry; the jury upholds it; every voucher loses its
//     whole stake and is barred; the bond goes back; nothing paid is undone;
//   - whole-tally challenge (68A kind 2): a tally whose list nobody hands over is
//     challenged with no entry; the jury upholds it (its vouchers, already slashed, are
//     dealt with as gone);
//   - a pointed entry that isn't in the tally is refused; a second challenge of a tally too;
//   - a true tally challenged isn't upheld: once it lapses the bond goes to the treasury;
//   - an indexer's false per-wallet report (68D), signed with its key, is put on the chain
//     and judged by the keepers on duty: the indexer takes a strike (68F).
// Writes $ZIRAN_HOME/e2e-tally-liars-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-tally-liars.sh   (sets ZIRAN_KEEPERS=9)

import * as anchor from "@coral-xyz/anchor";
import { Ed25519Program, Keypair, LAMPORTS_PER_SOL, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, SystemProgram, Transaction } from "@solana/web3.js";
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { chainClock, connect, homeDir, keysDir, listedKeepers, loadKeypair, pdas, u64Le } from "../src/chain";
import { sendAndConfirmTransaction } from "../src/send";
import { Attempt, Tally, decodeWalletTally, leaf, proof, root, tallyOf, tallySeed } from "../src/tally";
import { launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-tally-liars] ${s}`);
const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
const readonly = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const BOND = 50_000_000;
const TALLY_DOMAIN = Buffer.from("ZIRAN indexer tally v1\n");

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const m: any = p.mining;
  const cfg = () => m.account.protocolConfig.fetch(a.config, "processed") as Promise<any>;
  const win = (i: number) => m.account.miningWindow.fetch(a.window(i), "processed") as Promise<any>;
  const names = keeperNames();
  if (names.length !== 9) throw new Error("run with ZIRAN_KEEPERS=9 (e2e-tally-liars.sh does)");
  const keys = names.map((n) => loadKeypair(path.join(keysDir(), `${n}.json`)));
  const indexerKey = loadKeypair(path.join(keysDir(), `${INDEXER_NAME}.json`));
  const failures: string[] = [];
  const report: any = {};
  const check = (ok: boolean, what: string) => { if (!ok) failures.push(what); log(`${ok ? "ok" : "FAIL"}: ${what}`); };
  async function refused(what: string, name: string, f: () => Promise<unknown>) {
    try { await f(); check(false, `${what}: went through (expected ${name})`); }
    catch (e: any) { const got = String(e?.error?.errorCode?.code ?? e?.message ?? e); check(got.includes(name), `${what}: refused with ${name}${got.includes(name) ? "" : ` - got ${got.slice(0, 200)}`}`); }
  }
  // The daemons run the windows but leave challenges alone (this script judges them).
  const children = [launchIndexer(INDEXER_NAME, 8765, true), ...launchKeepers(names, true, { ZIRAN_TEST_NO_CHALLENGES: "1" })];
  try {
    const wallets = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
    for (const w of wallets)
      await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: w.publicKey, lamports: 2 * LAMPORTS_PER_SOL })), [payer]);
    const challenger = Keypair.generate();
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: challenger.publicKey, lamports: 2 * LAMPORTS_PER_SOL })), [payer]);
    const send = async (w: Keypair, n: number): Promise<Attempt> => {
      const sig = await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: w.publicKey, toPubkey: w.publicKey, lamports: 1 + n })), [w]);
      const st = (await conn.getSignatureStatuses([sig])).value[0];
      return { signature: Buffer.from(anchor.utils.bytes.bs58.decode(sig)), slot: st!.slot };
    };

    // --- window L: bless; then per-wallet tallies from L + 1 -------------------------
    let L = -1;
    while (L < 0) {
      const c = await cfg();
      if (c.windowOpen) {
        const i = c.nextWindowIndex.toNumber() - 1;
        if ((await chainClock(conn)).now < (await win(i)).closesAt.toNumber() - 20) L = i;
      }
      if (L < 0) await sleep(1500);
    }
    for (const w of wallets)
      await m.methods.blessWallet().accounts({
        wallet: w.publicKey, config: a.config, window: a.window(L), blessingRecord: a.blessing(w.publicKey),
        pendingSol: a.pendingSol, ziranMint: a.ziranMint, walletZiran: a.ziranAccountOf(w.publicKey),
        tokenProgram: anchor.utils.token.TOKEN_PROGRAM_ID, associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      }).signers([w]).rpc();
    const T = L + 1;
    const programData = PublicKey.findProgramAddressSync([m.programId.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"))[0];
    await m.methods.startTallies(new anchor.BN(T)).accounts({ authority: payer.publicKey, config: a.config, program: m.programId, programData }).signers([payer]).rpc();
    log(`3 wallets blessed in window ${L}; per-wallet tallies from window ${T}`);

    // --- window T: transactions, then the vouchers' tallies ------------------------
    for (;;) { const c = await cfg(); if (c.windowOpen && c.nextWindowIndex.toNumber() - 1 === T) break; await sleep(1000); }
    const sent = await Promise.all([3, 2, 2].map((n, j) => Promise.all(Array.from({ length: n }, (_, r) => send(wallets[j], 10 + r)))));
    const trueT = tallyOf(sent[0]);
    // A made-up transaction inside the window, slipped in between wallet 2's real ones.
    const fakeSig = Buffer.alloc(64, 7);
    const fake: Attempt = { signature: fakeSig, slot: sent[1][0].slot };
    const falseT = tallyOf([...sent[1], fake]);
    // Wallet 3: a list nobody has - a root over made-up entries.
    const hiddenT = tallyOf([0, 1, 2, 3].map((k) => ({ signature: Buffer.alloc(64, 40 + k), slot: sent[2][0].slot })));
    const tallies = [trueT, falseT, hiddenT];
    const tallyPda = (wallet: PublicKey, t: Tally) => PublicKey.findProgramAddressSync([Buffer.from("tally"), u64Le(T), tallySeed(wallet, t)], m.programId)[0];
    const reportOf = (t: Pick<Tally, "attempts" | "root" | "firstSlot" | "lastSlot">) => ({ attempts: t.attempts, root: Array.from(t.root), firstSlot: new anchor.BN(t.firstSlot), lastSlot: new anchor.BN(t.lastSlot) });
    const vote = (k: Keypair, group: number[]) =>
      m.methods.submitTallies(new anchor.BN(T), group.map((j) => reportOf(tallies[j]))).accounts({
        payer: k.publicKey, keeper: k.publicKey, keeperOperator: a.keeperOperator(k.publicKey), work: a.keeperWork(k.publicKey),
        config: a.config, window: a.window(T), treasuryNotifier: a.miningNotifier, depositFloat: a.depositFloat, floatBook: a.floatBook,
        treasuryProgram: p.treasury.programId, systemProgram: SystemProgram.programId,
      }).remainingAccounts(group.flatMap((j) => [writable(tallyPda(wallets[j].publicKey, tallies[j])), writable(a.participation(T, wallets[j].publicKey)), writable(a.blessing(wallets[j].publicKey))]))
        .signers([k]).rpc();
    let w: any;
    while (!("closed" in (w = await win(T)).status)) {
      if (!("open" in w.status)) throw new Error(`window ${T} went past closed before the votes`);
      await sleep(250);
    }
    const committee: PublicKey[] = w.rotationDrawn ? w.rotation.slice(0, w.rotationLen) : w.inheritedRotation.slice(0, w.inheritedLen);
    const onCommittee = keys.filter((k) => committee.some((c) => c.equals(k.publicKey)));
    const need = Math.ceil((committee.length * 2) / 3);
    const vouchers = onCommittee.slice(0, need);
    const jurors = keys.filter((k) => !vouchers.includes(k));
    await Promise.all(vouchers.map((k) => vote(k, [0, 1, 2])));
    for (let j = 0; j < 3; j++) {
      const t = decodeWalletTally((await conn.getAccountInfo(tallyPda(wallets[j].publicKey, tallies[j]), "processed"))!.data);
      check(t.consensusFinalized, `wallet ${j + 1}'s tally (${["true", "with a made-up entry", "with a list nobody has"][j]}) confirmed by ${t.votes.length} keepers`);
    }
    log(`committee ${committee.length}; vouchers ${vouchers.length}; jurors ${jurors.length}`);
    report.committee = committee.length; report.vouchers = vouchers.length; report.jurors = jurors.length;

    // --- an indexer's false per-wallet report, signed with its key (68D, 68F) ----------------
    // (Before any keeper is slashed: every keeper on duty can judge. If a window opens
    // between reading the newest and sending, the chain refuses it - read again and resend.)
    for (let attempt = 0; ; attempt++) {
    const c = await cfg();
    const newest = c.nextWindowIndex.toNumber() - 1;
    const tw = await win(T);
    const lie = { attempts: 9, root: root([leaf({ signature: Buffer.alloc(64, 77), slot: sent[0][0].slot })]), firstSlot: sent[0][0].slot, lastSlot: sent[0][0].slot };
    const u = (n: number, bytes: number) => { const b = Buffer.alloc(bytes); bytes === 4 ? b.writeUInt32LE(n) : b.writeBigUInt64LE(BigInt(n)); return b; };
    const message = Buffer.concat([TALLY_DOMAIN, u(T, 8), u(tw.openedAtSlot.toNumber(), 8), wallets[0].publicKey.toBuffer(), u(lie.attempts, 4), lie.root, u(lie.firstSlot, 8), u(lie.lastSlot, 8)]);
    const hash = createHash("sha256").update(message).digest();
    const accusation = PublicKey.findProgramAddressSync([Buffer.from("accusation"), indexerKey.publicKey.toBuffer(), hash], m.programId)[0];
    const dw = await win(newest);
    const duty: PublicKey[] = dw.rotationDrawn ? dw.rotation.slice(0, dw.rotationLen) : dw.inheritedRotation.slice(0, dw.inheritedLen);
    const dutyKeys = keys.filter((k) => duty.some((d) => d.equals(k.publicKey)));
    const strike = { indexerOperator: a.indexerOperator(indexerKey.publicKey), indexerRegistry: a.indexerRegistry, pendingSol: a.pendingSol, slasher: a.slasher, ziranIndexerProgram: p.indexer.programId };
    const before: any = await p.indexer.account.indexerOperator.fetch(a.indexerOperator(indexerKey.publicKey), "processed");
    const ed = Ed25519Program.createInstructionWithPrivateKey({ privateKey: indexerKey.secretKey, message });
    const accuser = dutyKeys[0];
    const accused = await m.methods.accuseIndexerTally(wallets[0].publicKey, reportOf(lie), Array.from(hash)).accounts({
      keeper: accuser.publicKey, keeperOperator: a.keeperOperator(accuser.publicKey), work: a.keeperWork(accuser.publicKey), config: a.config,
      reportWindow: a.window(T), dutyWindow: a.window(newest), accusation, ...strike, instructions: SYSVAR_INSTRUCTIONS_PUBKEY, systemProgram: SystemProgram.programId,
    }).preInstructions([ed]).signers([accuser]).rpc().catch((e: any) => { if (attempt < 3 && String(e?.error?.errorCode?.code ?? e).includes("ConstraintSeeds")) return "retry"; throw e; });
    if (accused === "retry") continue;
    // Unsigned, it's refused.
    const lie2 = { ...lie, attempts: 8 };
    const message2 = Buffer.concat([TALLY_DOMAIN, u(T, 8), u(tw.openedAtSlot.toNumber(), 8), wallets[0].publicKey.toBuffer(), u(8, 4), lie.root, u(lie.firstSlot, 8), u(lie.lastSlot, 8)]);
    const hash2 = createHash("sha256").update(message2).digest();
    await refused("an accusation without the indexer's signature", "ReportNotSigned", async () => {
      for (let k = 0; ; k++) {
        const now = (await cfg()).nextWindowIndex.toNumber() - 1; // the newest window, read just before sending
        try {
          return await m.methods.accuseIndexerTally(wallets[0].publicKey, reportOf(lie2), Array.from(hash2)).accounts({
        keeper: accuser.publicKey, keeperOperator: a.keeperOperator(accuser.publicKey), work: a.keeperWork(accuser.publicKey), config: a.config,
        reportWindow: a.window(T), dutyWindow: a.window(now),
        accusation: PublicKey.findProgramAddressSync([Buffer.from("accusation"), indexerKey.publicKey.toBuffer(), hash2], m.programId)[0],
        ...strike, instructions: SYSVAR_INSTRUCTIONS_PUBKEY, systemProgram: SystemProgram.programId,
      }).signers([accuser]).rpc();
        } catch (e: any) {
          if (k < 3 && String(e?.error?.errorCode?.code ?? e).includes("ConstraintSeeds")) continue; // a window opened in between
          throw e;
        }
      }
    });
    // (Until piece 3 the keeper daemons read any accusation as a per-transaction one; they
    // may vote on it and its accuser's software close it once upheld - so it may be gone.)
    let acc: any = await m.account.accusation.fetchNullable(accusation, "processed");
    if (acc) check(acc.landingSlot.toString() === "18446744073709551615" && Buffer.from(acc.txSignature).subarray(0, 32).equals(lie.root), "the accusation record holds the whole signed tally report");
    for (const k of dutyKeys.slice(1)) {
      acc = await m.account.accusation.fetchNullable(accusation, "processed");
      if (!acc || acc.upheld) break;
      await m.methods.voteAccusation().accounts({ keeper: k.publicKey, keeperOperator: a.keeperOperator(k.publicKey), work: a.keeperWork(k.publicKey), config: a.config, accusation, ...strike }).signers([k]).rpc()
        .catch((e: any) => log(`  vote_accusation ${k.publicKey.toBase58().slice(0, 8)}: ${String(e?.error?.errorCode?.code ?? e).slice(0, 80)}`));
    }
    acc = await m.account.accusation.fetchNullable(accusation, "processed");
    const after: any = await p.indexer.account.indexerOperator.fetch(a.indexerOperator(indexerKey.publicKey), "processed");
    check(!acc || acc.upheld, acc ? `the accusation upheld by ${acc.votes.length} of ${acc.committeeLen} keepers on duty` : "the accusation upheld (its record already closed by its accuser's software)");
    report.indexerStrikes = [before.strikeCount, after.strikeCount];
    check(after.strikeCount === before.strikeCount + 1, `the indexer took a strike (${before.strikeCount} -> ${after.strikeCount})`);

    break;
    }

    // --- challenges ---------------------------------------------------------------------
    const challengePda = (target: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("challenge"), target.toBuffer()], m.programId)[0];
    const vouchersOf = async (target: PublicKey) => decodeWalletTally((await conn.getAccountInfo(target, "processed"))!.data).votes;
    const challenge = async (j: number, entry: { idx: number; sig: Buffer; slot: number; siblings: Buffer[] } | null) => {
      const target = tallyPda(wallets[j].publicKey, tallies[j]);
      return m.methods.challengeTally(entry ? { index: entry.idx, txSignature: Array.from(entry.sig), landingSlot: new anchor.BN(entry.slot), siblings: entry.siblings.map((s) => Array.from(s)) } : null)
        .accounts({ challenger: challenger.publicKey, config: a.config, tally: target, keeperRegistry: a.keeperRegistry, challenge: challengePda(target), systemProgram: SystemProgram.programId })
        .remainingAccounts((await vouchersOf(target)).map((v) => readonly(a.keeperOperator(v))))
        .signers([challenger]).rpc();
    };
    const fakeIdx = falseT.counted.findIndex((x) => x.signature.equals(fakeSig));
    // An entry that isn't in the tally is refused.
    await refused("challenging an entry that isn't in the tally", "BadProof", () =>
      challenge(1, { idx: fakeIdx, sig: Buffer.alloc(64, 9), slot: fake.slot, siblings: proof(falseT.leaves, fakeIdx) }));
    const bal0 = await conn.getBalance(challenger.publicKey, "processed");
    await challenge(1, { idx: fakeIdx, sig: fakeSig, slot: fake.slot, siblings: proof(falseT.leaves, fakeIdx) });
    await refused("a second challenge of the same tally", "already in use", () => challenge(1, null));
    await challenge(2, null);
    await challenge(0, null);
    const ch1 = await m.account.challenge.fetch(challengePda(tallyPda(wallets[1].publicKey, falseT)), "processed");
    check(Buffer.from(ch1.txSignature).equals(fakeSig) && ch1.landingSlot.toNumber() === fake.slot, "the one-entry challenge records the entry pointed at");
    const ch2 = await m.account.challenge.fetch(challengePda(tallyPda(wallets[2].publicKey, hiddenT)), "processed");
    check(Buffer.from(ch2.txSignature).equals(Buffer.alloc(64)) && ch2.landingSlot.toNumber() === 0, "the whole-tally challenge records no entry");
    check(ch1.jury === jurors.length && ch1.vouchersLen === vouchers.length, `the jury is the ${ch1.jury} seasoned keepers that didn't vouch`);

    // --- the jury: the made-up entry and the missing list are false; the true one isn't --
    const juryVote = (k: Keypair, chKey: PublicKey, ch: any) => m.methods.voteChallenge().accounts({
      keeper: k.publicKey, keeperOperator: a.keeperOperator(k.publicKey), work: a.keeperWork(k.publicKey), config: a.config,
      challenge: chKey, receipt: PublicKey.findProgramAddressSync([Buffer.from("jury_vote"), chKey.toBuffer(), k.publicKey.toBuffer()], m.programId)[0],
      challenger: ch.challenger, systemProgram: SystemProgram.programId,
    }).signers([k]).rpc();
    // (A juror looks the pointed-at transaction up: it isn't on the chain.)
    check((await conn.getTransaction(anchor.utils.bytes.bs58.encode(fakeSig), { maxSupportedTransactionVersion: 0, commitment: "confirmed" })) === null, "the entry pointed at isn't on the chain");
    for (const [j, chData] of [[1, ch1], [2, ch2]] as [number, any][]) {
      const key = challengePda(tallyPda(wallets[j].publicKey, tallies[j]));
      const needJ = Math.ceil((chData.jury * 2) / 3);
      for (const k of jurors.slice(0, needJ)) await juryVote(k, key, chData);
      const after = await m.account.challenge.fetch(key, "processed");
      check(after.upheld, `the ${j === 1 ? "one-entry" : "whole-tally"} challenge upheld with ${after.votes} of ${after.jury} jurors`);
    }
    await refused("a voucher judging its own tally", "VouchedForIt", () => juryVote(vouchers[0], challengePda(tallyPda(wallets[0].publicKey, trueT)), ch1));
    const bal1 = await conn.getBalance(challenger.publicKey, "processed");
    check(bal1 - bal0 >= -3 * BOND, `the challenger has the upheld bonds back (balance change ${(bal1 - bal0) / LAMPORTS_PER_SOL} SOL with one bond still out)`);

    // --- slashing ---------------------------------------------------------------------
    const stakeOf = async (k: Keypair) => { const op: any = await p.keeper.account.keeperOperator.fetchNullable(a.keeperOperator(k.publicKey), "processed"); return op; };
    for (const j of [1, 2]) {
      const key = challengePda(tallyPda(wallets[j].publicKey, tallies[j]));
      for (const v of vouchers) {
        const listed = await listedKeepers(conn, p, a.keeperList);
        const last = listed[listed.length - 1];
        await m.methods.slashFalseVoucher().accounts({
          challenge: key, keeper: v.publicKey, keeperOperator: a.keeperOperator(v.publicKey), keeperRegistry: a.keeperRegistry,
          keeperList: a.keeperList, movedOperator: !last || last.equals(v.publicKey) ? null : a.keeperOperator(last),
          slasher: a.slasher, pendingSol: a.pendingSol, ziranKeeperProgram: p.keeper.programId,
        }).rpc().catch((e: any) => log(`  slash ${v.publicKey.toBase58().slice(0, 8)} on challenge ${j}: ${String(e?.error?.errorCode?.code ?? e).slice(0, 80)}`));
      }
      const c: any = await m.account.challenge.fetch(key, "processed");
      check(c.handled.toString(2).split("").filter((x: string) => x === "1").length >= vouchers.length, `challenge ${j}: every voucher dealt with`);
    }
    for (const v of vouchers) {
      const op = await stakeOf(v);
      check(!!op && "slashed" in op.status && op.stakeLamports.toNumber() === 0, `voucher ${v.publicKey.toBase58().slice(0, 8)} lost its stake and is barred (${op ? Object.keys(op.status)[0] : "gone"}, stake ${op?.stakeLamports?.toNumber()})`);
    }
    for (const k of jurors) {
      const op = await stakeOf(k);
      check(!!op && !("slashed" in (op.status ?? {})), `juror ${k.publicKey.toBase58().slice(0, 8)} untouched`);
    }
    const part = await m.account.participation.fetch(a.participation(T, wallets[1].publicKey), "processed");
    check(part.attempts === falseT.attempts, "nothing is undone (36E): the false tally's attempts still stand");

    // --- the true tally's challenge lapses: the bond goes to the treasury ------------------
    const key0 = challengePda(tallyPda(wallets[0].publicKey, trueT));
    const t0 = Date.now();
    let closeSig = "";
    for (;;) {
      try { closeSig = await m.methods.closeChallenge().accounts({ config: a.config, challenge: key0, challenger: challenger.publicKey, pendingSol: a.pendingSol }).rpc(); break; }
      catch (e: any) {
        if (!String(e?.error?.errorCode?.code ?? e).includes("ChallengeStillOpen") || Date.now() - t0 > 20 * 60_000) throw e;
        await sleep(5000);
      }
    }
    // The close transaction's own balance changes (the treasury pairs pending SOL away
    // in the meantime, so its balance over minutes says nothing).
    let tx: any = null;
    for (let k = 0; k < 20 && !tx; k++) { tx = await conn.getTransaction(closeSig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); if (!tx) await sleep(500); }
    const keysTx = tx.transaction.message.getAccountKeys().staticAccountKeys as PublicKey[];
    const delta = (k: PublicKey) => { const i = keysTx.findIndex((x) => x.equals(k)); return i < 0 ? 0 : tx.meta.postBalances[i] - tx.meta.preBalances[i]; };
    check(delta(a.pendingSol) >= BOND && delta(challenger.publicKey) < BOND / 5, `the true tally's challenge lapsed: its bond went to the treasury (+${delta(a.pendingSol) / LAMPORTS_PER_SOL} SOL to pending SOL; the challenger got only the record's deposit back, ${delta(challenger.publicKey)} lamports)`);
    check((await conn.getAccountInfo(key0, "processed")) === null, "the lapsed challenge's record is closed");
  } finally {
    await stopAll(children);
  }
  report.failures = failures;
  fs.writeFileSync(path.join(homeDir(), "e2e-tally-liars-report.json"), JSON.stringify(report, null, 2));
  if (failures.length) { log(`FAIL (${failures.length}):\n  ${failures.join("\n  ")}`); process.exit(1); }
  log("PASS");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
