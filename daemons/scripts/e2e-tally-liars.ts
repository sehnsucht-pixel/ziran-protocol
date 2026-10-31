// False wallet tallies found and punished, end to end on a fresh chain (66E; piece 2:
// 68A-68H; piece 3: 69A-69H). Nine honest keeper daemons and an indexer that lies run the
// windows; this script plays only the liars - the indexer's lies (a list it is handed to
// serve as its own) and five keepers on the committee vouching for false tallies - and
// watches the honest daemons find and punish them. It checks:
//   - window T: the indexer signs a list for wallet 2 with a made-up transaction in it.
//     The keepers turn it away (wallet 2's tally isn't confirmed), and accuse the indexer
//     over its signed per-wallet report (68D, 68F, 69E); the keepers on duty judge it from
//     the indexer's own list: it takes a strike;
//   - window T+1: five keepers vouch for wallet 2's list with the made-up entry and for a
//     list for wallet 3 the indexer won't hand over. The honest keepers check the tallies
//     they didn't check themselves (69D) and challenge them - pointing at the made-up
//     entry (68A kind 1), the whole tally where there is no list (kind 2); the jury
//     upholds both; every voucher loses its whole stake and is barred; the bonds go back;
//     nothing paid is undone. A pointed entry that isn't in the tally, a second challenge
//     of a tally and a voucher judging its own tally are refused;
//   - wallet 1's true tally, challenged by this script, isn't upheld: once it lapses its
//     bond goes to the treasury.
// Writes $ZIRAN_HOME/e2e-tally-liars-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-tally-liars.sh   (sets ZIRAN_KEEPERS=9)

import * as anchor from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { chainClock, connect, homeDir, keysDir, loadKeypair, pdas, u64Le } from "../src/chain";
import { sendAndConfirmTransaction } from "../src/send";
import { Attempt, Tally, decodeWalletTally, proof, tallyOf, tallySeed } from "../src/tally";
import { launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-tally-liars] ${s}`);
const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
const readonly = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const BOND = 50_000_000;
const b58 = (b: Buffer) => anchor.utils.bytes.bs58.encode(b);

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
  // The indexer serves what this file says in place of what it found (test only).
  const plantFile = path.join(homeDir(), "tally-plant.json");
  fs.writeFileSync(plantFile, "{}");
  process.env.ZIRAN_TEST_TALLY_PLANT = plantFile;
  const plant: Record<string, Record<string, [string, number][] | "hide">> = {};
  const replant = () => fs.writeFileSync(plantFile, JSON.stringify(plant));
  const children = [launchIndexer(INDEXER_NAME, 8765, true), ...launchKeepers(names, true)];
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
    const asList = (xs: Attempt[]): [string, number][] => tallyOf(xs).counted.map((x) => [b58(x.signature), x.slot]);
    const waitOpen = async (i: number) => { for (;;) { const c = await cfg(); if (c.windowOpen && c.nextWindowIndex.toNumber() - 1 === i) return; await sleep(500); } };
    const waitClosed = async (i: number) => {
      let w: any;
      while (!("closed" in (w = await win(i)).status)) {
        if (!("open" in w.status)) throw new Error(`window ${i} went past closed`);
        await sleep(250);
      }
      return w;
    };
    const tallyPda = (i: number, wallet: PublicKey, t: Pick<Tally, "attempts" | "root" | "firstSlot" | "lastSlot">) =>
      PublicKey.findProgramAddressSync([Buffer.from("tally"), u64Le(i), tallySeed(wallet, t)], m.programId)[0];
    const readTally = async (k: PublicKey) => { const info = await conn.getAccountInfo(k, "processed"); return info ? decodeWalletTally(info.data) : null; };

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
    const strikes = async () => Number((await p.indexer.account.indexerOperator.fetch(a.indexerOperator(indexerKey.publicKey), "processed")).strikeCount);
    const strikesBefore = await strikes();

    // --- window T: the indexer signs a list with a made-up entry -------------------------
    await waitOpen(T);
    const sentT = await Promise.all([3, 2, 2].map((n, j) => Promise.all(Array.from({ length: n }, (_, r) => send(wallets[j], 10 + r)))));
    const fakeT: Attempt = { signature: Buffer.alloc(64, 7), slot: sentT[1][0].slot };
    plant[T] = { [wallets[1].publicKey.toBase58()]: asList([...sentT[1], fakeT]) };
    replant();
    await waitClosed(T);
    log(`window ${T} closed; the indexer serves wallet 2's list with a made-up entry in it`);
    // The keepers vote the true tallies and turn the false one away.
    const deadlineT = (await win(T)).closedAtSlot.toNumber() + (await cfg()).reportingGraceSlots.toNumber();
    while ((await conn.getSlot("processed")) <= deadlineT + 2) await sleep(300);
    const t1T = await readTally(tallyPda(T, wallets[0].publicKey, tallyOf(sentT[0])));
    const lieT = await readTally(tallyPda(T, wallets[1].publicKey, tallyOf([...sentT[1], fakeT])));
    check(!!t1T?.consensusFinalized, `window ${T}: wallet 1's true tally confirmed by the keepers`);
    check(!lieT?.consensusFinalized, `window ${T}: wallet 2's list with a made-up entry turned away (${lieT ? `${lieT.votes.length} vote(s)` : "no record"})`);
    // The indexer accused over its signed per-wallet report, and judged.
    const tStrike = Date.now();
    while ((await strikes()) === strikesBefore && Date.now() - tStrike < 4 * 60_000) await sleep(2000);
    const strikesAfter = await strikes();
    report.indexerStrikes = [strikesBefore, strikesAfter];
    check(strikesAfter > strikesBefore, `the indexer took a strike over its false per-wallet report (${strikesBefore} -> ${strikesAfter}, ${((Date.now() - tStrike) / 1000).toFixed(0)} s after the deadline)`);
    const accusedLines = fs.readdirSync(path.join(homeDir(), "logs")).filter((f) => f.startsWith("keeper")).flatMap((f) => fs.readFileSync(path.join(homeDir(), "logs", f), "utf8").split("\n"))
      .filter((l) => /ACCUSED indexer .* signed a tally/.test(l) || /agreed that indexer .*'s tally for wallet/.test(l));
    report.accusationLines = accusedLines.length;
    check(accusedLines.some((l) => /ACCUSED/.test(l)) && accusedLines.some((l) => /agreed/.test(l)), `a keeper accused it over the tally and others agreed (${accusedLines.length} log lines)`);

    // --- window T+1: five keepers vouch for false tallies -----------------------------------
    const U = T + 1;
    await waitOpen(U);
    const sent = await Promise.all([3, 2, 2].map((n, j) => Promise.all(Array.from({ length: n }, (_, r) => send(wallets[j], 40 + r)))));
    const trueT = tallyOf(sent[0]);
    const fakeSig = Buffer.alloc(64, 8);
    const fake: Attempt = { signature: fakeSig, slot: sent[1][0].slot };
    const falseT = tallyOf([...sent[1], fake]);
    const hiddenT = tallyOf([0, 1, 2, 3].map((k) => ({ signature: Buffer.alloc(64, 40 + k), slot: sent[2][0].slot })));
    const tallies = [trueT, falseT, hiddenT];
    plant[U] = { [wallets[1].publicKey.toBase58()]: asList([...sent[1], fake]), [wallets[2].publicKey.toBase58()]: "hide" };
    replant();
    const reportOf = (t: Pick<Tally, "attempts" | "root" | "firstSlot" | "lastSlot">) => ({ attempts: t.attempts, root: Array.from(t.root), firstSlot: new anchor.BN(t.firstSlot), lastSlot: new anchor.BN(t.lastSlot) });
    const vote = (k: Keypair, group: number[]) =>
      m.methods.submitTallies(new anchor.BN(U), group.map((j) => reportOf(tallies[j]))).accounts({
        payer: k.publicKey, keeper: k.publicKey, keeperOperator: a.keeperOperator(k.publicKey), work: a.keeperWork(k.publicKey),
        config: a.config, window: a.window(U), treasuryNotifier: a.miningNotifier, depositFloat: a.depositFloat, floatBook: a.floatBook,
        treasuryProgram: p.treasury.programId, systemProgram: SystemProgram.programId,
      }).remainingAccounts(group.flatMap((j) => [writable(tallyPda(U, wallets[j].publicKey, tallies[j])), writable(a.participation(U, wallets[j].publicKey)), writable(a.blessing(wallets[j].publicKey))]))
        .signers([k]).rpc();
    const w = await waitClosed(U);
    const committee: PublicKey[] = w.rotationDrawn ? w.rotation.slice(0, w.rotationLen) : w.inheritedRotation.slice(0, w.inheritedLen);
    const onCommittee = keys.filter((k) => committee.some((c) => c.equals(k.publicKey)));
    const need = Math.ceil((committee.length * 2) / 3);
    const vouchers = onCommittee.slice(0, need);
    const others = keys.filter((k) => !vouchers.includes(k));
    await Promise.all(vouchers.map((k) => vote(k, [1, 2])));
    for (const j of [1, 2]) {
      const t = await readTally(tallyPda(U, wallets[j].publicKey, tallies[j]));
      check(!!t?.consensusFinalized, `window ${U}: wallet ${j + 1}'s ${j === 1 ? "list with a made-up entry" : "list nobody hands over"} confirmed by ${t?.votes.length ?? 0} vouching keepers`);
    }
    log(`committee ${committee.length}; vouchers ${vouchers.length}; the other keepers ${others.length}`);
    report.committee = committee.length; report.vouchers = vouchers.length;

    // Before the keepers challenge: an entry that isn't in the tally is refused.
    const challengePda = (target: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("challenge"), target.toBuffer()], m.programId)[0];
    const challenge = async (j: number, entry: { idx: number; sig: Buffer; slot: number; siblings: Buffer[] } | null) => {
      const target = tallyPda(U, wallets[j].publicKey, tallies[j]);
      return m.methods.challengeTally(entry ? { index: entry.idx, txSignature: Array.from(entry.sig), landingSlot: new anchor.BN(entry.slot), siblings: entry.siblings.map((s) => Array.from(s)) } : null)
        .accounts({ challenger: challenger.publicKey, config: a.config, tally: target, keeperRegistry: a.keeperRegistry, challenge: challengePda(target), systemProgram: SystemProgram.programId })
        .remainingAccounts((await readTally(target))!.votes.map((v) => readonly(a.keeperOperator(v))))
        .signers([challenger]).rpc();
    };
    const fakeIdx = falseT.counted.findIndex((x) => x.signature.equals(fakeSig));
    await refused("challenging an entry that isn't in the tally", "BadProof", () =>
      challenge(1, { idx: fakeIdx, sig: Buffer.alloc(64, 9), slot: fake.slot, siblings: proof(falseT.leaves, fakeIdx) }));

    // Wallet 1's true tally (voted by the honest keepers) challenged by this script.
    const deadlineU = w.closedAtSlot.toNumber() + (await cfg()).reportingGraceSlots.toNumber();
    while ((await conn.getSlot("processed")) <= deadlineU) await sleep(300);
    const t1 = await readTally(tallyPda(U, wallets[0].publicKey, trueT));
    check(!!t1?.consensusFinalized, `window ${U}: wallet 1's true tally confirmed by the honest keepers`);
    await challenge(0, null);
    const key0 = challengePda(tallyPda(U, wallets[0].publicKey, trueT));
    const ch0 = await m.account.challenge.fetch(key0, "processed");
    const ownVoucher = keys.find((k) => t1!.votes.some((v) => v.equals(k.publicKey)))!;
    await refused("a keeper judging a tally it vouched for", "VouchedForIt", () => m.methods.voteChallenge().accounts({
      keeper: ownVoucher.publicKey, keeperOperator: a.keeperOperator(ownVoucher.publicKey), work: a.keeperWork(ownVoucher.publicKey), config: a.config,
      challenge: key0, receipt: PublicKey.findProgramAddressSync([Buffer.from("jury_vote"), key0.toBuffer(), ownVoucher.publicKey.toBuffer()], m.programId)[0],
      challenger: ch0.challenger, systemProgram: SystemProgram.programId,
    }).signers([ownVoucher]).rpc());

    // --- the honest keepers challenge the false tallies, judge them and slash -----------------
    const keyOf = (j: number) => challengePda(tallyPda(U, wallets[j].publicKey, tallies[j]));
    const seen: Record<number, any> = {};
    const tCh = Date.now();
    while ((!seen[1] || !seen[2]) && Date.now() - tCh < 3 * 60_000) {
      for (const j of [1, 2]) if (!seen[j]) seen[j] = await m.account.challenge.fetchNullable(keyOf(j), "processed");
      await sleep(500);
    }
    check(!!seen[1] && Buffer.from(seen[1].txSignature).equals(fakeSig) && seen[1].landingSlot.toNumber() === fake.slot,
      `a keeper challenged wallet 2's tally by pointing at the made-up entry (68A kind 1)${seen[1] ? `, challenger ${seen[1].challenger.toBase58().slice(0, 8)}` : ""}`);
    check(!!seen[2] && Buffer.from(seen[2].txSignature).equals(Buffer.alloc(64)) && seen[2].landingSlot.toNumber() === 0,
      `a keeper challenged wallet 3's tally as a whole - no list for it (68A kind 2)`);
    if (seen[1]) await refused("a second challenge of the same tally", "already in use", () => challenge(1, null));
    report.challengers = [1, 2].map((j) => seen[j]?.challenger?.toBase58() ?? null);
    report.challengerWasVoucher = report.challengers.map((c: string | null) => !!c && vouchers.some((v) => v.publicKey.toBase58() === c));

    // Upheld, and every voucher slashed (the challenges then close).
    const stakeOf = async (k: Keypair) => (await p.keeper.account.keeperOperator.fetchNullable(a.keeperOperator(k.publicKey), "processed")) as any;
    const tSlash = Date.now();
    for (;;) {
      const ops = await Promise.all(vouchers.map(stakeOf));
      if (ops.every((op) => !op || "slashed" in op.status) || Date.now() - tSlash > 5 * 60_000) break;
      await sleep(2000);
    }
    for (const v of vouchers) {
      const op = await stakeOf(v);
      check(!!op && "slashed" in op.status && op.stakeLamports.toNumber() === 0, `voucher ${v.publicKey.toBase58().slice(0, 8)} lost its stake and is barred (${op ? Object.keys(op.status)[0] : "gone"}, stake ${op?.stakeLamports?.toNumber()})`);
    }
    for (const k of others) {
      const op = await stakeOf(k);
      check(!!op && !("slashed" in (op.status ?? {})), `keeper ${k.publicKey.toBase58().slice(0, 8)} (didn't vouch) untouched`);
    }
    const upheld = fs.readdirSync(path.join(homeDir(), "logs")).filter((f) => f.startsWith("keeper")).flatMap((f) => fs.readFileSync(path.join(homeDir(), "logs", f), "utf8").split("\n"))
      .filter((l) => /voted: challenge \w+ - the fact is false/.test(l));
    report.juryVotes = upheld.length;
    check(upheld.length >= 2, `the honest keepers judged both challenges false (${upheld.length} jury votes)`);
    const part = await m.account.participation.fetch(a.participation(U, wallets[1].publicKey), "processed");
    check(part.attempts === falseT.attempts, "nothing is undone (36E): the false tally's attempts still stand");

    // --- the true tally's challenge lapses: the bond goes to the treasury ---------------------
    const tLapse = Date.now();
    while ((await conn.getAccountInfo(key0, "processed")) && Date.now() - tLapse < 20 * 60_000) {
      await m.methods.closeChallenge().accounts({ config: a.config, challenge: key0, challenger: challenger.publicKey, pendingSol: a.pendingSol }).rpc().catch(() => undefined);
      await sleep(3000);
    }
    check((await conn.getAccountInfo(key0, "processed")) === null, "the true tally's challenge is closed");
    // Whoever closed it: that transaction's own balance changes (the treasury pairs pending SOL
    // away meanwhile, so its balance over minutes says nothing).
    const sigs = await conn.getSignaturesForAddress(key0, { limit: 5 }, "confirmed");
    const closeSig = sigs.find((x) => !x.err)?.signature;
    let tx: any = null;
    for (let k = 0; k < 20 && closeSig && !tx; k++) { tx = await conn.getTransaction(closeSig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); if (!tx) await sleep(500); }
    if (tx) {
      const keysTx = tx.transaction.message.getAccountKeys().staticAccountKeys as PublicKey[];
      const delta = (k: PublicKey) => { const i = keysTx.findIndex((x) => x.equals(k)); return i < 0 ? 0 : tx.meta.postBalances[i] - tx.meta.preBalances[i]; };
      check(delta(a.pendingSol) >= BOND && delta(challenger.publicKey) < BOND / 5, `the true tally's challenge lapsed: its bond went to the treasury (+${delta(a.pendingSol) / LAMPORTS_PER_SOL} SOL to pending SOL; the challenger got only the record's deposit back, ${delta(challenger.publicKey)} lamports)`);
    } else check(false, "the lapsed challenge's closing transaction can be read");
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
