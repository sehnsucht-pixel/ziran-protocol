// Transmuting (116A-116F): once an NFT's chapter is complete its holder burns 233.47 ZIRAN
// and its link moves to the chapter's opened art. Refused before the chapter is complete,
// for anyone but the holder, without the ZIRAN, twice, and for a burned NFT; mining and
// pay carry on as before.
//
// Its own fresh local chain, test build. Genesis starts at character 58, chapter 1's last:
// three NFTs minted in window 58's first draw; Alice mines it, is paid, and transmutes once
// the window - and so chapter 1 - ends; then mines window 59 (chapter 2) and is paid again.
// About 3 minutes.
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
import { createAssociatedTokenAccount, getAccount, getMint } from "@solana/spl-token";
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
const FIRST = 58;
const RING = 8;
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

describe("ziran: transmuting (116A-116F)", function () {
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
  const people = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const [alice, bob, carol] = people;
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
  const COST = 233_465_941_988n;
  // The link the program uses (links.rs): the file's once it's filled (116I), the test
  // stand-in only while it's empty - as the program picks it.
  const TEST_LINK = fs.readFileSync("deploy/nft/transmuted-uri.txt", "utf8").trim() || "https://arweave.net/ziran-test-transmuted";
  const ziranMint = () => pda(Buffer.from("ziran_mint"));
  /** The holder transmutes NFT `n` (116F). */
  const transmute = (who: Keypair, n: number) =>
    program.methods
      .transmute(n)
      .accounts({ holder: who.publicKey, nftRecord: recordOf(n), asset: assetOf(n), collection, holderZiran: ziranAccount(program, who.publicKey) } as any)
      .signers([who])
      .rpc();
  const linkOf = async (n: number) => (await conn.getAccountInfo(assetOf(n)))!.data.toString("utf8");
  const balance = async (who: PublicKey) => (await getAccount(conn, ziranAccount(program, who))).amount;
  const supply = async () => (await getMint(conn, (await acct.genesisRecord.fetch(genesis)).ziranMint)).supply;

  it("mints three NFTs in chapter 1's last window; Alice takes a seat", async () => {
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
    for (let i = 0; i < 3; i++)
      await program.methods
        .mintNft(FIRST, 0, position(FIRST, 0), i + 1)
        .accounts({ wallet: people[i].publicKey, ticket: tickets[i], drawRecord: drawRecord(FIRST, 0) } as any)
        .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
        .signers([people[i]])
        .rpc();
    await submit(alice, FIRST, 1, findProofs(await seedOf(FIRST), FIRST, 1, 50));
    const l = await ledgerNow();
    expect(l.nftCount).to.equal(3);
    expect([l.transmuted, l.transmuteBurned.toNumber()]).to.deep.equal([0, 0]);
  });

  it("refuses before chapter 1 is complete (116B)", async () => {
    await createAssociatedTokenAccount(conn, alice, (await acct.genesisRecord.fetch(genesis)).ziranMint, alice.publicKey);
    expect(await errorOf(transmute(alice, 1))).to.equal("ChapterNotComplete");
  });

  it("pays Alice's seat once window 58, the end of chapter 1, closes", async () => {
    await waitUntil(start + WINDOW_SECS);
    await finishWindow(program, almanac.publicKey, FIRST);
    // Alice opens her ZIRAN account with her first pay (120A).
    await settle(program, almanac.publicKey, 1, alice.publicKey, alice);
    expect((await balance(alice.publicKey)) > COST).to.equal(true, "enough to transmute");
  });

  it("refuses someone else, a holder without the ZIRAN, and a burned NFT", async () => {
    const mint = (await acct.genesisRecord.fetch(genesis)).ziranMint;
    for (const k of [stranger, bob, carol]) await createAssociatedTokenAccount(conn, k, mint, k.publicKey);
    expect(await errorOf(transmute(stranger, 1))).to.equal("NotTheHolder");
    expect(await errorOf(transmute(bob, 2))).to.not.equal("no error", "Bob has no ZIRAN to burn");
    expect(await linkOf(2)).to.not.include(TEST_LINK);
    await burnNft(carol, 3);
    expect(await errorOf(transmute(carol, 3))).to.equal("NftBurned");
    expect((await acct.nftRecord.fetch(recordOf(2))).transmutedAt.toNumber()).to.equal(0);
  });

  it("transmutes Alice's NFT: the cost burned to the base unit, its link moved, its name kept (116A, 116F)", async () => {
    const [b0, s0] = [await balance(alice.publicKey), await supply()];
    expect(await linkOf(1)).to.include("Ziran · Chapter 1 · #1");
    expect(await linkOf(1)).to.not.include(TEST_LINK);
    await transmute(alice, 1);
    expect(b0 - (await balance(alice.publicKey))).to.equal(COST);
    expect(s0 - (await supply())).to.equal(COST, "burned: the supply falls by it, nobody is paid");
    const link = await linkOf(1);
    expect(link).to.include(`${TEST_LINK}/1.json`);
    expect(link).to.include("Ziran · Chapter 1 · #1");
    expect((await acct.nftRecord.fetch(recordOf(1))).transmutedAt.toNumber()).to.be.greaterThan(0);
    const l = await ledgerNow();
    expect([l.transmuted, BigInt(l.transmuteBurned.toString())]).to.deep.equal([1, COST]);
  });

  it("refuses a second transmute", async () => {
    expect(await errorOf(transmute(alice, 1))).to.equal("AlreadyTransmuted");
    expect((await ledgerNow()).transmuted).to.equal(1);
  });

  it("mines and pays as before: Alice's transmuted NFT takes a seat in window 59 (chapter 2) and is paid", async () => {
    const w = FIRST + 1;
    const opens = start + WINDOW_SECS + 30; // chapter 1's meditation (test build: 30 s)
    await waitUntil(opens);
    await program.methods.openWindow(w).accounts({ genesis, almanac: almanac.publicKey }).rpc();
    await submit(alice, w, 1, findProofs(await seedOf(w), w, 1, 50));
    await waitUntil(opens + WINDOW_SECS);
    await finishWindow(program, almanac.publicKey, w);
    const before = await balance(alice.publicKey);
    await settle(program, almanac.publicKey, 1, alice.publicKey, stranger);
    const paid = (await balance(alice.publicKey)) - before;
    expect(paid > 0n).to.equal(true);
    expect(await linkOf(1)).to.include(`${TEST_LINK}/1.json`, "still transmuted");
    console.log(`      #1, transmuted: paid ${Number(paid) / 1e9} ZIRAN for window 59`);
  });
});
