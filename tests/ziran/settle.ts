// Piece 5 (85A-85G): closing a window, its roll and lottery, and paying seats - checked
// to the last base unit against the pay rule.
//
// Its own fresh local chain, test build. Genesis starts at character 57: three NFTs
// minted in window 57's first draw; two of them mine in window 57; window 57 is closed,
// its roll captured, and the seats settled. About 3 minutes.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { ComputeBudgetProgram, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { getAccount, getMint } from "@solana/spl-token";
import { expect } from "chai";
import * as fs from "fs";
import { createHash } from "crypto";
import { execFileSync } from "child_process";
import { captureWindowRoll, closeWindow, errorOf, finishWindow, pdaOf, seatPay, settle, u32, ziranAccount } from "./helpers";
import { Ziran } from "../../client/src";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const TEXT: string[] = Array.from(JSON.parse(fs.readFileSync("data/chapters.json", "utf8")).full_text);
const SOLVER = "tools/ziran-ticket/target/release/ziran-ticket";
const WINDOW_SECS = 60;
const DRAW_SECS = 10;
const FIRST = 57;
const RING = 8;
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

describe("ziran: settling seats (piece 5)", function () {
  this.timeout(1_200_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const acct = program.account as any;
  const pda = (...seeds: (Buffer | Uint8Array)[]) => pdaOf(program, ...seeds);
  const genesis = pda(Buffer.from("genesis"));
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
  const almanac = Keypair.generate();
  const people = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const [alice, bob, carol] = people;
  let start = 0;

  const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const sha = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
  const position = (w: number, d: number) => (w * 6 + d) % RING;
  const drawRecord = (w: number, d: number) => pda(Buffer.from("draw"), Buffer.from([position(w, d)]));
  const ticketAddr = (w: number, d: number, owner: PublicKey, nonce: Buffer) =>
    pda(Buffer.from("ticket"), u32(w), Buffer.from([d]), owner.toBuffer(), nonce);
  const assetOf = (n: number) => pda(Buffer.from("nft"), u32(n));
  const recordOf = (n: number) => pda(Buffer.from("nft_record"), u32(n));

  async function chainTime(): Promise<number> {
    const slot = await conn.getSlot("confirmed");
    return (await conn.getBlockTime(slot))!;
  }
  async function waitUntil(t: number) {
    while ((await chainTime()) < t) await new Promise((r) => setTimeout(r, 500));
  }
  const entry = async (w: number) => (await acct.almanac.fetch(almanac.publicKey)).entries[w];
  const seedOf = async (w: number) => Buffer.from((await entry(w)).seed);
  function findProofs(seed: Buffer, w: number, n: number, count: number, from = 0): number[] {
    const target = sha(Buffer.from(TEXT[w], "utf8"));
    const out: number[] = [];
    for (let c = from; out.length < count; c++)
      if (sha(Buffer.from("ziran-seat"), seed, assetOf(n).toBuffer(), u64(c))[0] === target[0]) out.push(c);
    return out;
  }
  const submit = (who: Keypair, w: number, n: number, counters: number[]) => {
    const part = assetOf(n).toBuffer()[0] % 16;
    return program.methods
      .submitProofs(w, n, w % 4, part, counters.map((c) => new BN(c)))
      .accounts({
        holder: who.publicKey,
        almanac: almanac.publicKey,
        nftRecord: recordOf(n),
        asset: assetOf(n),
        shard: pda(Buffer.from("shard"), Buffer.from([w % 4]), Buffer.from([part])),
      } as any)
      .signers([who])
      .rpc();
  };
  async function balance(who: PublicKey): Promise<bigint> {
    try {
      return (await getAccount(conn, ziranAccount(program, who))).amount;
    } catch {
      return 0n;
    }
  }

  it("mints three NFTs, and two of them mine window 57", async () => {
    for (const k of people)
      await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
    start = (await chainTime()) + 6;
    const ix = await program.methods
      .initialize(new BN(start), FIRST)
      .accounts({ deployer: provider.wallet.publicKey, almanac: almanac.publicKey, programData } as any)
      .instruction();
    const create = SystemProgram.createAccount({
      fromPubkey: provider.wallet.publicKey,
      newAccountPubkey: almanac.publicKey,
      lamports: await conn.getMinimumBalanceForRentExemption(ALMANAC_SPACE),
      space: ALMANAC_SPACE,
      programId: program.programId,
    });
    await provider.sendAndConfirm(new Transaction().add(create, ix), [almanac]);
    await waitUntil(start);
    await program.methods.openWindow(FIRST).accounts({ genesis, almanac: almanac.publicKey }).rpc();
    await program.methods.openDraw(FIRST, 0, position(FIRST, 0)).accounts({ almanac: almanac.publicKey, drawRecord: drawRecord(FIRST, 0) } as any).rpc(); // 102A
    const drawSeed = Buffer.from((await (program.account as any).drawRecord.fetch(drawRecord(FIRST, 0))).seed);
    const tickets: PublicKey[] = [];
    for (const who of people) {
      const ch = sha(Buffer.from("ziran-ticket"), drawSeed, u32(FIRST), Buffer.from([0]), who.publicKey.toBuffer()).toString("hex");
      const [nh, dh] = execFileSync(SOLVER, [ch, "2", "1"], { encoding: "utf8" }).trim().split(" ");
      const nonce = Buffer.from(nh, "hex");
      const t = ticketAddr(FIRST, 0, who.publicKey, nonce);
      await program.methods
        .submitTicket(FIRST, 0, position(FIRST, 0), [...nonce], [...Buffer.from(dh, "hex")])
        .accounts({ wallet: who.publicKey, drawRecord: drawRecord(FIRST, 0), ticket: t } as any)
        .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 })])
        .signers([who])
        .rpc();
      tickets.push(t);
    }
    await waitUntil(start + DRAW_SECS);
    const step = { genesis, almanac: almanac.publicKey, drawRecord: drawRecord(FIRST, 0) } as any;
    await program.methods.closeDraw(FIRST, 0, position(FIRST, 0)).accounts(step).rpc();
    while ((await errorOf(program.methods.captureDrawRoll(FIRST, 0, position(FIRST, 0)).accounts(step).rpc())) !== "no error")
      await new Promise((r) => setTimeout(r, 2000));
    for (let i = 0; i < 3; i++)
      await program.methods
        .mintNft(FIRST, 0, position(FIRST, 0), i + 1)
        .accounts({ wallet: people[i].publicKey, ticket: tickets[i], drawRecord: drawRecord(FIRST, 0) } as any)
        .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
        .signers([people[i]])
        .rpc();
    // Alice a full seat; Bob 20 proofs, in two goes; Carol doesn't mine. Proofs use the
    // window's seed (the tickets above used the draw's, 102A).
    const seed = await seedOf(FIRST);
    await submit(alice, FIRST, 1, findProofs(seed, FIRST, 1, 50));
    const b = findProofs(seed, FIRST, 2, 20);
    await submit(bob, FIRST, 2, b.slice(0, 10));
    await submit(bob, FIRST, 2, b.slice(10));
    expect(await errorOf(settle(program, almanac.publicKey, 1, alice.publicKey))).to.equal("NoRollYet");
    expect(await errorOf(closeWindow(program, almanac.publicKey, FIRST))).to.equal("WindowNotOver");
  });

  it("won't start a new seat until the last is paid (85F)", async () => {
    await waitUntil(start + WINDOW_SECS);
    await program.methods.openWindow(FIRST + 1).accounts({ genesis, almanac: almanac.publicKey }).rpc();
    const seed = await seedOf(FIRST + 1);
    expect(await errorOf(submit(alice, FIRST + 1, 1, findProofs(seed, FIRST + 1, 1, 1)))).to.equal("SettleFirst");
  });

  /** The compute a sent transaction used (102F). */
  async function unitsOf(sig: string): Promise<number> {
    for (let i = 0; i < 20; i++) {
      const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (tx?.meta?.computeUnitsConsumed !== undefined) return tx.meta.computeUnitsConsumed;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error("no transaction");
  }

  it("closes window 57: its NFT count, seats and proofs (85A)", async () => {
    const sig = await closeWindow(program, almanac.publicKey, FIRST);
    // Closing reads all 16 shards, each address worked out on chain (102F): well inside the
    // default 200,000 units a transaction gets.
    const units = await unitsOf(sig);
    console.log(`      closing a window used ${units.toLocaleString()} compute units`);
    expect(units).to.be.below(150_000);
    const e = await entry(FIRST);
    expect(e.nftCount).to.equal(3, "Carol's NFT counts though she didn't mine");
    expect(e.seats).to.equal(2);
    expect(e.proofs).to.equal(70);
    expect(e.closedSlot.toNumber()).to.be.greaterThan(0);
    expect(e.lottery).to.equal(0, "pending");
    expect(await errorOf(closeWindow(program, almanac.publicKey, FIRST))).to.equal("WindowAlreadyClosed");
    expect(await errorOf(settle(program, almanac.publicKey, 1, alice.publicKey))).to.equal("NoRollYet");
  });

  it("captures the roll, and the lottery draws one of the two seats (85B, 85D)", async () => {
    let sig = "";
    for (;;) {
      try {
        sig = await captureWindowRoll(program, almanac.publicKey, FIRST);
        break;
      } catch (e) {
        expect(await errorOf(Promise.reject(e))).to.equal("RollNotYet");
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    const units = await unitsOf(sig);
    console.log(`      capturing its roll used ${units.toLocaleString()} compute units`);
    expect(units).to.be.below(150_000);
    const e = await entry(FIRST);
    expect(e.rollCaptured).to.equal(1);
    expect(e.lottery).to.equal(1, "drawn");
    const seats = [(await acct.nftRecord.fetch(recordOf(1))).seat, (await acct.nftRecord.fetch(recordOf(2))).seat];
    const winners = seats.filter((s: any) => s.shard === e.lotteryShard && s.place === e.lotteryPlace);
    expect(winners.length).to.equal(1);
    // 120J: the window's hash wins, counted from its shards, are its seats' matches added up.
    const own = seats.reduce((a: number, s: any) => a + s.bytes.slice(0, s.proofs).filter((x: number) => ((x ^ e.rollByte) & 0xff) >> 2 === 0).length, 0);
    expect(e.matches).to.equal(own);
    expect(await errorOf(captureWindowRoll(program, almanac.publicKey, FIRST))).to.equal("RollAlreadyCaptured");
  });

  it("pays each seat to the base unit: proofs, matches, lottery, maturation (85C-85E)", async () => {
    const e = await entry(FIRST);
    let total = 0n;
    for (const [n, holder] of [[1, alice], [2, bob]] as [number, Keypair][]) {
      const s = (await acct.nftRecord.fetch(recordOf(n))).seat;
      const m = s.bytes.slice(0, s.proofs).filter((x: number) => ((x ^ e.rollByte) & 0xff) >> 2 === 0).length; // 1 in 64 (97E)
      const won = s.shard === e.lotteryShard && s.place === e.lotteryPlace;
      const expected = seatPay(s.proofs, m, won ? e.seats : 0, BigInt(s.maturation.toString()), e.nftCount, e.proofs, e.matches);
      const before = await balance(holder.publicKey);
      // 120A: anyone may settle, but only the holder (or the NFT's holder now) may open a
      // holder's ZIRAN account - Bob can't be made to pay rent into Alice's. She opens hers.
      if (n === 1) expect(await errorOf(settle(program, almanac.publicKey, n, holder.publicKey, bob))).to.equal("HolderHasNoZiranAccount");
      await settle(program, almanac.publicKey, n, holder.publicKey, holder);
      const paid = (await balance(holder.publicKey)) - before;
      console.log(`      #${n}: ${s.proofs} proofs, ${m} matching, lottery ${won ? "won" : "not won"}, maturation ${(Number(s.maturation) / 1e7).toFixed(1)}% -> ${Number(paid) / 1e9} ZIRAN`);
      expect(paid).to.equal(expected);
      expect(paid > 0n).to.equal(true);
      total += paid;
      // 120I: settling it again does nothing - it doesn't fail, and nothing more is paid.
      await settle(program, almanac.publicKey, n, holder.publicKey);
      expect(await balance(holder.publicKey)).to.equal(before + paid);
      // Its lifetime record (93B), kept on the NFT itself.
      const t = (await acct.nftRecord.fetch(recordOf(n))).totals;
      expect(BigInt(t.paid.toString())).to.equal(paid);
      expect(t.seats).to.equal(1);
      expect(Number(t.proofs)).to.equal(s.proofs);
      expect(t.hashWins).to.equal(m);
      expect(t.lotteryWins).to.equal(won ? 1 : 0);
    }
    // 120J: the window paid no more than its reward, however its matches fell.
    expect(total <= 100_000_000n * 1_000_000_000n / 5288n).to.equal(true, `paid ${total}`);
    // Its pay history (93A), read back from the chain's log of each payment, and its
    // totals through the client.
    const z = await new Ziran(program).load();
    for (const [n, holder] of [[1, alice], [2, bob]] as [number, Keypair][]) {
      const t = await z.totals(n);
      // The node's index of an account's transactions can trail a confirmed transaction
      // by a moment (seen once in a full run): ask again for up to 15 seconds.
      let h = await z.payHistory(n);
      for (let i = 0; i < 15 && h.payments.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        h = await z.payHistory(n);
      }
      expect(h.payments.length).to.equal(1);
      expect(h.next).to.equal(undefined);
      const p = h.payments[0];
      expect(p.window).to.equal(FIRST);
      expect(p.holder.equals(holder.publicKey)).to.equal(true);
      expect(p.paid).to.equal(t.paid);
      expect(p.proofs).to.equal(t.proofs);
      expect(p.matches).to.equal(t.hashWins);
      expect(p.lottery).to.equal(t.lotteryWins === 1);
    }
    expect((await z.payHistory(3)).payments.length).to.equal(0);
    // Carol's NFT never mined: nothing on its record.
    const c = (await acct.nftRecord.fetch(recordOf(3))).totals;
    expect([Number(c.paid), c.seats, Number(c.proofs), c.hashWins, c.lotteryWins]).to.deep.equal([0, 0, 0, 0, 0]);
    // Every ZIRAN that exists was paid here.
    expect((await getMint(conn, pda(Buffer.from("ziran_mint")))).supply).to.equal(total);
  });

  it("refuses to pay the wrong wallet, or a seat that doesn't exist", async () => {
    // An NFT that never mined has no seat (and so no holder on record yet).
    expect(await errorOf(settle(program, almanac.publicKey, 3, carol.publicKey))).to.equal("NotTheHolder");
    expect(await errorOf(settle(program, almanac.publicKey, 3, PublicKey.default))).to.equal("NoSeat");
    // #1's seat was paid; a fresh check of the address rule on #2's record, now settled.
    expect(await errorOf(settle(program, almanac.publicKey, 2, carol.publicKey))).to.equal("NotTheHolder");
  });

  it("lets a paid NFT start its next seat", async () => {
    const w = FIRST + 1;
    await submit(alice, w, 1, findProofs(await seedOf(w), w, 1, 5));
    const s = (await acct.nftRecord.fetch(recordOf(1))).seat;
    expect(s.window).to.equal(w);
    expect(s.settled).to.equal(false);
    expect(s.proofs).to.equal(5);
  });
});
