// Piece 4 (84A-84I): seat proofs - the character puzzle, the 50-proof cap, counters,
// holders, maturation, shards.
//
// Its own fresh local chain, test build: 60-second windows, 8-bit seat proofs, 30-second
// maturation. Genesis starts at character 57 (chapter 1: 13 or 14 NFT slots a draw). Two
// NFTs are minted in window 57's first draw and mine at once; window 58 is the end of
// chapter 1; after its meditation, windows 59-61. About 6 minutes.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import {
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { expect } from "chai";
import * as fs from "fs";
import { createHash } from "crypto";
import { execFileSync } from "child_process";
import { finishWindow, settle as settleSeat } from "./helpers";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const TEXT: string[] = Array.from(JSON.parse(fs.readFileSync("data/chapters.json", "utf8")).full_text);
const SOLVER = "tools/ziran-ticket/target/release/ziran-ticket";

const WINDOW_SECS = 60;
const MEDITATION_SECS = 30;
const DRAW_SECS = 10;
const FIRST = 57;
const RING = 8;
const BITS = 8;
const ALMANAC_SPACE = 8 + 5_288 * 88;
const ONE = 1_000_000_000;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const CORE = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

describe("ziran: seat proofs (piece 4)", function () {
  this.timeout(1_200_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const acct = program.account as any;
  const pda = (...seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const genesis = pda(Buffer.from("genesis"));
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
  const almanac = Keypair.generate();
  const alice = Keypair.generate();
  const bob = Keypair.generate();
  const carol = Keypair.generate();
  let start = 0;

  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const sha = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
  const position = (w: number, d: number) => (w * 6 + d) % RING;
  const drawRecord = (w: number, d: number) => pda(Buffer.from("draw"), Buffer.from([position(w, d)]));
  const ticketAddr = (w: number, d: number, owner: PublicKey, nonce: Buffer) =>
    pda(Buffer.from("ticket"), u32(w), Buffer.from([d]), owner.toBuffer(), nonce);
  const assetOf = (n: number) => pda(Buffer.from("nft"), u32(n));
  const recordOf = (n: number) => pda(Buffer.from("nft_record"), u32(n));
  const shardOf = (w: number, n: number) => {
    const part = assetOf(n).toBuffer()[0] % 16;
    return { ring: w % 4, part, address: pda(Buffer.from("shard"), Buffer.from([w % 4]), Buffer.from([part])) };
  };
  // Chapter 1 ends after character 58: one meditation before window 59.
  const windowStart = (w: number) => start + (w - FIRST) * WINDOW_SECS + (w >= 59 ? MEDITATION_SECS : 0);

  async function chainTime(): Promise<number> {
    const slot = await conn.getSlot("confirmed");
    return (await conn.getBlockTime(slot))!;
  }
  async function waitUntil(t: number) {
    while ((await chainTime()) < t) await new Promise((r) => setTimeout(r, 500));
  }
  async function waitSlots(n: number) {
    const s = await conn.getSlot("confirmed");
    while ((await conn.getSlot("confirmed")) < s + n) await new Promise((r) => setTimeout(r, 400));
  }
  async function errorOf(p: Promise<unknown>): Promise<string> {
    try {
      await p;
    } catch (e: any) {
      return e?.error?.errorCode?.code ?? String(e);
    }
    return "no error";
  }
  async function seedOf(w: number): Promise<Buffer> {
    return Buffer.from((await acct.almanac.fetch(almanac.publicKey)).entries[w].seed);
  }
  const openWindow = (w: number) => program.methods.openWindow(w).accounts({ genesis, almanac: almanac.publicKey }).rpc();

  // Seat proofs, as the program checks them (84A): the first 8 bits of the proof's hash
  // match the first 8 of the character's.
  function proofHash(seed: Buffer, asset: PublicKey, c: number): Buffer {
    return sha(Buffer.from("ziran-seat"), seed, asset.toBuffer(), u64(c));
  }
  function isProof(h: Buffer, target: Buffer): boolean {
    return h[0] === target[0]; // 8 bits
  }
  function findProofs(seed: Buffer, w: number, asset: PublicKey, count: number, from = 0): number[] {
    const target = sha(Buffer.from(TEXT[w], "utf8"));
    const out: number[] = [];
    for (let c = from; out.length < count; c++) if (isProof(proofHash(seed, asset, c), target)) out.push(c);
    return out;
  }
  function findNonProof(seed: Buffer, w: number, asset: PublicKey, from: number): number {
    const target = sha(Buffer.from(TEXT[w], "utf8"));
    for (let c = from; ; c++) if (!isProof(proofHash(seed, asset, c), target)) return c;
  }
  const submit = (who: Keypair, w: number, n: number, counters: number[], over: Partial<{ ring: number; part: number }> = {}) => {
    const s = shardOf(w, n);
    const ring = over.ring ?? s.ring;
    const part = over.part ?? s.part;
    return program.methods
      .submitProofs(w, n, ring, part, counters.map((c) => new BN(c)))
      .accounts({
        holder: who.publicKey,
        almanac: almanac.publicKey,
        nftRecord: recordOf(n),
        asset: assetOf(n),
        shard: pda(Buffer.from("shard"), Buffer.from([ring]), Buffer.from([part])),
      } as any)
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
      .signers([who])
      .rpc();
  };
  const seat = async (n: number) => (await acct.nftRecord.fetch(recordOf(n))).seat;

  // Core's TransferV1 (discriminator 14, no compression proof): the holder gives the NFT away.
  function transfer(from: Keypair, n: number, to: PublicKey) {
    const keys = [
      { pubkey: assetOf(n), isSigner: false, isWritable: true },
      { pubkey: pda(Buffer.from("collection")), isSigner: false, isWritable: false },
      { pubkey: from.publicKey, isSigner: true, isWritable: true },
      { pubkey: CORE, isSigner: false, isWritable: false },
      { pubkey: to, isSigner: false, isWritable: false },
      { pubkey: CORE, isSigner: false, isWritable: false },
      { pubkey: CORE, isSigner: false, isWritable: false },
    ];
    const ix = new TransactionInstruction({ programId: CORE, keys, data: Buffer.from([14, 0]) });
    return provider.sendAndConfirm(new Transaction().add(ix), [from]);
  }
  async function coreOwner(n: number): Promise<string> {
    return new PublicKey((await conn.getAccountInfo(assetOf(n)))!.data.subarray(1, 33)).toBase58();
  }

  const numberOf = new Map<string, number>();

  it("mints three NFTs in the first draw of window 57", async () => {
    for (const k of [alice, bob, carol])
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
    await waitUntil(windowStart(FIRST));
    await openWindow(FIRST);
    await program.methods.openDraw(FIRST, 0, position(FIRST, 0)).accounts({ almanac: almanac.publicKey, drawRecord: drawRecord(FIRST, 0) } as any).rpc(); // 102A
    const drawSeed = Buffer.from((await (program.account as any).drawRecord.fetch(drawRecord(FIRST, 0))).seed);
    const tickets: { who: Keypair; t: PublicKey }[] = [];
    for (const who of [alice, bob, carol]) {
      const ch = sha(Buffer.from("ziran-ticket"), drawSeed, u32(FIRST), Buffer.from([0]), who.publicKey.toBuffer()).toString("hex");
      const [nonceHex, digestHex] = execFileSync(SOLVER, [ch, "2", "1"], { encoding: "utf8" }).trim().split(" ");
      const nonce = Buffer.from(nonceHex, "hex");
      await program.methods
        .submitTicket(FIRST, 0, position(FIRST, 0), [...nonce], [...Buffer.from(digestHex, "hex")])
        .accounts({
          wallet: who.publicKey,
          drawRecord: drawRecord(FIRST, 0),
          ticket: ticketAddr(FIRST, 0, who.publicKey, nonce),
        } as any)
        .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 })])
        .signers([who])
        .rpc();
      tickets.push({ who, t: ticketAddr(FIRST, 0, who.publicKey, nonce) });
    }
    await waitUntil(start + DRAW_SECS);
    const step = { genesis, almanac: almanac.publicKey, drawRecord: drawRecord(FIRST, 0) } as any;
    await program.methods.closeDraw(FIRST, 0, position(FIRST, 0)).accounts(step).rpc();
    while ((await errorOf(program.methods.captureDrawRoll(FIRST, 0, position(FIRST, 0)).accounts(step).rpc())) !== "no error")
      await waitSlots(8);
    // Three tickets for 13 slots: all win (83E).
    let n = 1;
    for (const { who, t } of tickets) {
      await program.methods
        .mintNft(FIRST, 0, position(FIRST, 0), n)
        .accounts({ wallet: who.publicKey, ticket: t, drawRecord: drawRecord(FIRST, 0) } as any)
        .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
        .signers([who])
        .rpc();
      numberOf.set(who.publicKey.toBase58(), n++);
    }
    expect(await coreOwner(1)).to.equal(alice.publicKey.toBase58());
    expect(await coreOwner(2)).to.equal(bob.publicKey.toBase58());
    expect(await coreOwner(3)).to.equal(carol.publicKey.toBase58());
    expect((await seat(1)).window).to.equal(0xffffffff, "no seat yet");
  });

  it("mines from the moment it exists, in the window it was minted in (76L, 84E)", async () => {
    const seed = await seedOf(FIRST);
    const cs = findProofs(seed, FIRST, assetOf(3), 5);
    await submit(carol, FIRST, 3, cs);
    const s = await seat(3);
    expect(s.window).to.equal(FIRST);
    expect(s.holder.toBase58()).to.equal(carol.publicKey.toBase58());
    expect(s.proofs).to.equal(5);
    expect(s.nextCounter.toNumber()).to.equal(cs[4] + 1);
    // Each proof's win byte is the last byte of its hash (84C).
    expect(s.bytes.slice(0, 5)).to.deep.equal(cs.map((c) => proofHash(seed, assetOf(3), c)[31]));
    // Held for a few seconds of a 30-second test maturation: just over 50%.
    expect(s.maturation.toNumber()).to.be.within(ONE / 2, ONE);
    const sh = await acct.shard.fetch(shardOf(FIRST, 3).address);
    expect(sh.window).to.equal(FIRST);
    expect(sh.seats).to.be.at.least(1);
    expect(sh.proofs).to.be.at.least(5);
  });

  it("checks every proof, every counter and the cap (84A, 84B)", async () => {
    const w = 58;
    await waitUntil(windowStart(w));
    expect(await errorOf(submit(carol, FIRST, 3, [9_999_999]))).to.equal("WindowOver");
    expect(await errorOf(submit(alice, w, 1, findProofs(Buffer.alloc(32), w, assetOf(1), 1)))).to.equal("WindowNotOpen");
    await openWindow(w);
    const seed = await seedOf(w);
    const cs = findProofs(seed, w, assetOf(1), 51);
    // A seat of 20, then 30 more.
    await submit(alice, w, 1, cs.slice(0, 20));
    expect(await errorOf(submit(alice, w, 1, [cs[19]]))).to.equal("CounterTooLow");
    expect(await errorOf(submit(alice, w, 1, [cs[5]]))).to.equal("CounterTooLow");
    expect(await errorOf(submit(alice, w, 1, [findNonProof(seed, w, assetOf(1), cs[19] + 1)]))).to.equal("NotAProof");
    // A proof made for NFT #2 doesn't count for #1.
    const for2 = findProofs(seed, w, assetOf(2), 40, cs[19] + 1);
    const notFor1 = for2.find((c) => !isProof(proofHash(seed, assetOf(1), c), sha(Buffer.from(TEXT[w], "utf8"))))!;
    expect(await errorOf(submit(alice, w, 1, [notFor1]))).to.equal("NotAProof");
    expect(await errorOf(submit(alice, w, 1, []))).to.equal("NoProofs");
    expect(await errorOf(submit(alice, w, 1, cs.slice(20, 21), { part: (shardOf(w, 1).part + 1) % 16 }))).to.equal("WrongShard");
    expect(await errorOf(submit(alice, w, 1, cs.slice(20, 21), { ring: (w + 1) % 4 }))).to.equal("WrongShard");
    await submit(alice, w, 1, cs.slice(20, 50));
    expect((await seat(1)).proofs).to.equal(50);
    expect(await errorOf(submit(alice, w, 1, [cs[50]]))).to.equal("SeatFull");
    // Only the holder can mine with an NFT.
    expect(await errorOf(submit(bob, w, 1, [cs[50]]))).to.equal("NotTheHolder");
    // Bob's #2, topped up in two goes.
    const c2 = findProofs(seed, w, assetOf(2), 25);
    await submit(bob, w, 2, c2.slice(0, 10));
    await submit(bob, w, 2, c2.slice(10));
    expect((await seat(2)).proofs).to.equal(25);
  });

  it("keeps a sold NFT's seat with its seller for the rest of the window (76Q, 84F)", async () => {
    const w = 58;
    await transfer(alice, 1, bob.publicKey);
    expect(await coreOwner(1)).to.equal(bob.publicKey.toBase58());
    const seed = await seedOf(w);
    const more = findProofs(seed, w, assetOf(1), 1, (await seat(1)).nextCounter.toNumber());
    expect(await errorOf(submit(bob, w, 1, more))).to.equal("SeatTaken"); // the seat is alice's this window
    expect(await errorOf(submit(alice, w, 1, more))).to.equal("NotTheHolder");
    const s = await seat(1);
    expect(s.holder.toBase58()).to.equal(alice.publicKey.toBase58(), "her proofs stay hers");
    expect(s.proofs).to.equal(50);
  });

  it("starts the buyer's maturation at 50% in the next window (76E, 84D)", async () => {
    const w = 59;
    await waitUntil(windowStart(w));
    await openWindow(w);
    const seed = await seedOf(w);
    // Window 58's seats must be paid before #1 and #2 mine again (85F).
    expect(await errorOf(submit(bob, w, 2, findProofs(seed, w, assetOf(2), 1)))).to.equal("SettleFirst");
    await finishWindow(program, almanac.publicKey, 58);
    // #1 is Bob's now: he may open Alice's ZIRAN account to pay her last seat (120A); a
    // stranger couldn't.
    await settleSeat(program, almanac.publicKey, 1, alice.publicKey, bob);
    await settleSeat(program, almanac.publicKey, 2, bob.publicKey, bob);
    // A full seat of 50 in one transaction: what it costs, and that it fits.
    const sig = await submit(bob, w, 1, findProofs(seed, w, assetOf(1), 50));
    // The chain may take a moment to have a just-confirmed transaction's details.
    let tx = null;
    for (let i = 0; i < 20 && !tx; i++) {
      tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (!tx) await new Promise((r) => setTimeout(r, 500));
    }
    if (!tx) throw new Error("the transaction's details never arrived");
    const size = tx.transaction.message.serialize().length + 1 + 64;
    console.log(`      a full seat: ${tx.meta!.computeUnitsConsumed} compute units, ${size} bytes of 1,232`);
    expect(tx.meta!.computeUnitsConsumed!).to.be.below(200_000);
    expect(size).to.be.below(1_232);
    const r1 = await acct.nftRecord.fetch(recordOf(1));
    expect(r1.lastHolder.toBase58()).to.equal(bob.publicKey.toBase58());
    expect(r1.seat.holder.toBase58()).to.equal(bob.publicKey.toBase58());
    expect(r1.seat.proofs).to.equal(50);
    expect(r1.seat.maturation.toNumber()).to.equal(ONE / 2, "reset to 50% when the program saw the new holder");
    expect(r1.heldSince.toNumber()).to.be.at.least(windowStart(w));
    // Bob has held #2 since it was minted, over 30 seconds ago: fully matured.
    await submit(bob, w, 2, findProofs(seed, w, assetOf(2), 3));
    expect((await seat(2)).maturation.toNumber()).to.equal(ONE);
    // Alice no longer holds #1.
    expect(await errorOf(submit(alice, w, 1, findProofs(seed, w, assetOf(1), 1, 1_000_000)))).to.equal("NotTheHolder");
  });

  it("counts seats and proofs by shard, and reuses a shard four windows on (84G)", async () => {
    // Window 59's shards: #1's 50 and #2's 3 (in one shard or two).
    const a = shardOf(59, 1);
    const b = shardOf(59, 2);
    const sa = await acct.shard.fetch(a.address);
    if (a.part === b.part) {
      expect(sa.seats).to.equal(2);
      expect(sa.proofs).to.equal(53);
    } else {
      expect(sa.seats).to.equal(1);
      expect(sa.proofs).to.equal(50);
      const sb = await acct.shard.fetch(b.address);
      expect(sb.seats).to.equal(1);
      expect(sb.proofs).to.equal(3);
    }
    expect(sa.window).to.equal(59);
    // Window 61 uses the same ring position as window 57: #3's shard starts afresh.
    const w = 61;
    expect(w % 4).to.equal(FIRST % 4);
    await waitUntil(windowStart(w));
    await openWindow(w);
    const before = await acct.shard.fetch(shardOf(FIRST, 3).address);
    expect(before.window).to.equal(FIRST);
    // Carol's window-57 seat is paid first (85F).
    await finishWindow(program, almanac.publicKey, FIRST);
    await settleSeat(program, almanac.publicKey, 3, carol.publicKey, carol);
    await submit(carol, w, 3, findProofs(await seedOf(w), w, assetOf(3), 7));
    const after = await acct.shard.fetch(shardOf(w, 3).address);
    expect(after.window).to.equal(w);
    expect(after.seats).to.equal(1);
    expect(after.proofs).to.equal(7);
    expect((await seat(3)).place).to.equal(0);
  });
});
