// Burns (106B-106E): an NFT burned through the program or from its wallet stops counting
// in the windows closed after it; one in an open window's seat counts only once that
// window closes; its last seat can still be paid; it can never mine again.
//
// Its own fresh local chain, test build. Genesis starts at character 57: four NFTs minted
// in window 57's first draw. Alice mines window 57; Carol burns hers through the program;
// Bob burns his from his wallet and anyone counts it; window 57 closes on 2 NFTs; Alice
// burns hers afterwards and is still paid; window 58 closes on 1. About 4 minutes.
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
import { getAccount } from "@solana/spl-token";
import { expect } from "chai";
import * as fs from "fs";
import { createHash } from "crypto";
import { execFileSync } from "child_process";
import { closeWindow, errorOf, finishWindow, pdaOf, seatPay, settle, u32, ziranAccount } from "./helpers";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const TEXT: string[] = Array.from(JSON.parse(fs.readFileSync("data/chapters.json", "utf8")).full_text);
const SOLVER = "tools/ziran-ticket/target/release/ziran-ticket";
const CORE = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
const WINDOW_SECS = 60;
const DRAW_SECS = 10;
const FIRST = 57;
const RING = 8;
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

describe("ziran: burns (106B-106E)", function () {
  this.timeout(1_200_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const acct = program.account as any;
  const pda = (...seeds: (Buffer | Uint8Array)[]) => pdaOf(program, ...seeds);
  const genesis = pda(Buffer.from("genesis"));
  const ledger = pda(Buffer.from("ledger"));
  const collection = pda(Buffer.from("collection"));
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
  const almanac = Keypair.generate();
  const people = [Keypair.generate(), Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const [alice, bob, carol, dave] = people;
  const stranger = Keypair.generate();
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
  const ledgerNow = async () => await acct.ledger.fetch(ledger);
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
  /** The holder burns NFT `n` through the program (106C). */
  const burnNft = (who: Keypair, n: number) =>
    program.methods
      .burnNft(n)
      .accounts({
        holder: who.publicKey,
        almanac: almanac.publicKey,
        nftRecord: recordOf(n),
        asset: assetOf(n),
        collection,
      } as any)
      .signers([who])
      .rpc();
  /** Anyone counts NFT `n`'s wallet burn (106D). */
  const recordBurn = (who: Keypair, n: number) =>
    program.methods
      .recordBurn(n)
      .accounts({ payer: who.publicKey, almanac: almanac.publicKey, nftRecord: recordOf(n), asset: assetOf(n) } as any)
      .signers([who])
      .rpc();
  /** Core's own BurnV1, sent straight from the holder's wallet - the program isn't involved. */
  async function walletBurn(who: Keypair, n: number) {
    const ix = new TransactionInstruction({
      programId: CORE,
      keys: [
        { pubkey: assetOf(n), isSigner: false, isWritable: true },
        { pubkey: collection, isSigner: false, isWritable: true },
        { pubkey: who.publicKey, isSigner: true, isWritable: true }, // payer
        { pubkey: CORE, isSigner: false, isWritable: false }, // authority: none (the payer)
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: CORE, isSigner: false, isWritable: false }, // log wrapper: none
      ],
      data: Buffer.from([12, 0]), // BurnV1, no compression proof
    });
    await provider.sendAndConfirm(new Transaction().add(ix), [who]);
  }

  it("mints four NFTs; Alice takes a seat in window 57", async () => {
    for (const k of [...people, stranger])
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
    expect((await ledgerNow()).burned).to.equal(0);
    await waitUntil(start);
    await program.methods.openWindow(FIRST).accounts({ genesis, almanac: almanac.publicKey }).rpc();
    await program.methods.openDraw(FIRST, 0, position(FIRST, 0)).accounts({ almanac: almanac.publicKey, drawRecord: drawRecord(FIRST, 0) } as any).rpc();
    const drawSeed = Buffer.from((await acct.drawRecord.fetch(drawRecord(FIRST, 0))).seed);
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
    for (let i = 0; i < 4; i++)
      await program.methods
        .mintNft(FIRST, 0, position(FIRST, 0), i + 1)
        .accounts({ wallet: people[i].publicKey, ticket: tickets[i], drawRecord: drawRecord(FIRST, 0) } as any)
        .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
        .signers([people[i]])
        .rpc();
    await submit(alice, FIRST, 1, findProofs(await seedOf(FIRST), FIRST, 1, 50));
    const l = await ledgerNow();
    expect([l.nftCount, l.burned]).to.deep.equal([4, 0]);
  });

  it("burns Carol's NFT through the program: the asset is gone, counted at once, its rent back to her (106C)", async () => {
    const before = await conn.getBalance(carol.publicKey);
    await burnNft(carol, 3);
    const after = await conn.getBalance(carol.publicKey);
    expect(after).to.be.greaterThan(before, "the asset's rent, less one byte's, comes back (more than the fee)");
    const a = await conn.getAccountInfo(assetOf(3));
    expect(a!.data.length).to.equal(1, "Core's one-byte remains");
    expect(a!.data[0]).to.equal(0, "marked burned");
    const r = await acct.nftRecord.fetch(recordOf(3));
    expect(r.burnedAt.toNumber()).to.be.greaterThan(0);
    expect(r.number).to.equal(3, "the record stays");
    const l = await ledgerNow();
    expect([l.nftCount, l.burned]).to.deep.equal([4, 1], "mint numbers don't change");
  });

  it("refuses: a burn twice, a burn by someone else, and counting an NFT that still exists", async () => {
    expect(await errorOf(burnNft(carol, 3))).to.equal("NftBurned");
    expect(await errorOf(recordBurn(stranger, 3))).to.equal("NftBurned");
    expect(await errorOf(burnNft(stranger, 4))).to.equal("NotTheHolder");
    expect(await errorOf(recordBurn(stranger, 4))).to.equal("NotBurned");
    expect((await ledgerNow()).burned).to.equal(1);
  });

  it("burns Bob's NFT from his wallet; anyone counts it, once (106D)", async () => {
    await walletBurn(bob, 2);
    expect((await ledgerNow()).burned).to.equal(1, "the program hasn't been told yet");
    await recordBurn(stranger, 2);
    expect((await ledgerNow()).burned).to.equal(2);
    expect((await acct.nftRecord.fetch(recordOf(2))).burnedAt.toNumber()).to.be.greaterThan(0);
    expect(await errorOf(recordBurn(stranger, 2))).to.equal("NftBurned");
  });

  it("won't count Alice's burn while her seat's window is open (106E)", async () => {
    expect(await errorOf(burnNft(alice, 1))).to.equal("SeatStillOpen");
    expect((await ledgerNow()).burned).to.equal(2);
  });

  it("closes window 57 on the 2 NFTs that exist (106B)", async () => {
    await waitUntil(start + WINDOW_SECS);
    await finishWindow(program, almanac.publicKey, FIRST);
    const e = await entry(FIRST);
    expect(e.nftCount).to.equal(2, "#1 and #4; the two burned left out");
    expect(e.seats).to.equal(1);
  });

  it("lets Alice burn once her window has closed, and still pays her seat to the base unit (106E)", async () => {
    await burnNft(alice, 1);
    expect((await ledgerNow()).burned).to.equal(3);
    const e = await entry(FIRST);
    const s = (await acct.nftRecord.fetch(recordOf(1))).seat;
    const m = s.bytes.slice(0, s.proofs).filter((x: number) => ((x ^ e.rollByte) & 0xff) >> 2 === 0).length;
    const won = s.shard === e.lotteryShard && s.place === e.lotteryPlace;
    const expected = seatPay(s.proofs, m, won ? e.seats : 0, BigInt(s.maturation.toString()), e.nftCount, e.proofs, e.matches);
    // The NFT is gone, so only Alice can open her ZIRAN account (120A); a stranger can't.
    expect(await errorOf(settle(program, almanac.publicKey, 1, alice.publicKey, stranger))).to.equal("HolderHasNoZiranAccount");
    await settle(program, almanac.publicKey, 1, alice.publicKey, alice);
    const paid = (await getAccount(conn, ziranAccount(program, alice.publicKey))).amount;
    expect(paid).to.equal(expected);
    expect(paid > 0n).to.equal(true);
    console.log(`      #1, burned after its window closed: paid ${Number(paid) / 1e9} ZIRAN (window split 2 ways, not 4)`);
  });

  it("never lets a burned NFT mine again", async () => {
    await program.methods.openWindow(FIRST + 1).accounts({ genesis, almanac: almanac.publicKey }).rpc();
    const w = FIRST + 1;
    expect(await errorOf(submit(alice, w, 1, findProofs(await seedOf(w), w, 1, 1)))).to.equal("NftBurned");
  });

  it("closes window 58 on the one NFT left", async () => {
    await waitUntil(start + 2 * WINDOW_SECS);
    await closeWindow(program, almanac.publicKey, FIRST + 1);
    expect((await entry(FIRST + 1)).nftCount).to.equal(1);
    const l = await ledgerNow();
    expect([l.nftCount, l.burned]).to.deep.equal([4, 3]);
  });
});
