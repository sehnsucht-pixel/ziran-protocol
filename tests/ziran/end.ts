// Piece 5 (85H, 80G): the end of Genesis - the last windows, the final claim period, and
// retiring ZIRAN's mint.
//
// Its own fresh local chain, test build (120-second final claim period). Genesis starts
// at character 5285, three windows from the end; chapter 81 has one NFT slot a window, in
// its last draw. About 7 minutes.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { ComputeBudgetProgram, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { getMint } from "@solana/spl-token";
import { expect } from "chai";
import * as fs from "fs";
import { createHash } from "crypto";
import { execFileSync } from "child_process";
import { errorOf, finishWindow, pdaOf, settle, u32 } from "./helpers";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const TEXT: string[] = Array.from(JSON.parse(fs.readFileSync("data/chapters.json", "utf8")).full_text);
const SOLVER = "tools/ziran-ticket/target/release/ziran-ticket";
const WINDOW_SECS = 60;
const MEDITATION_SECS = 30;
const FINAL_CLAIM_SECS = 120;
const DRAW_SECS = 10;
const FIRST = 5285;
const RING = 8;
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

describe("ziran: the end of Genesis (piece 5)", function () {
  this.timeout(1_800_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const acct = program.account as any;
  const pda = (...seeds: (Buffer | Uint8Array)[]) => pdaOf(program, ...seeds);
  const genesis = pda(Buffer.from("genesis"));
  const ziranMint = pda(Buffer.from("ziran_mint"));
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
  const almanac = Keypair.generate();
  const alice = Keypair.generate();
  const bob = Keypair.generate();
  let start = 0;

  const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const sha = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
  const position = (w: number, d: number) => (w * 6 + d) % RING;
  const drawRecord = (w: number, d: number) => pda(Buffer.from("draw"), Buffer.from([position(w, d)]));
  const assetOf = (n: number) => pda(Buffer.from("nft"), u32(n));
  const recordOf = (n: number) => pda(Buffer.from("nft_record"), u32(n));
  const windowStart = (w: number) => start + (w - FIRST) * WINDOW_SECS;
  const genesisEnd = () => windowStart(5287) + WINDOW_SECS + MEDITATION_SECS;

  async function chainTime(): Promise<number> {
    const slot = await conn.getSlot("confirmed");
    return (await conn.getBlockTime(slot))!;
  }
  async function waitUntil(t: number) {
    while ((await chainTime()) < t) await new Promise((r) => setTimeout(r, 500));
  }
  const seedOf = async (w: number) => Buffer.from((await acct.almanac.fetch(almanac.publicKey)).entries[w].seed);
  const openWindow = (w: number) => program.methods.openWindow(w).accounts({ genesis, almanac: almanac.publicKey }).rpc();
  function findProofs(seed: Buffer, w: number, n: number, count: number): number[] {
    const target = sha(Buffer.from(TEXT[w], "utf8"));
    const out: number[] = [];
    for (let c = 0; out.length < count; c++)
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
  // Enter window w's last draw, then (after the window closes) mint its one NFT.
  async function ticketIn(who: Keypair, w: number): Promise<PublicKey> {
    await waitUntil(windowStart(w) + 5 * DRAW_SECS);
    await program.methods.openDraw(w, 5, position(w, 5)).accounts({ almanac: almanac.publicKey, drawRecord: drawRecord(w, 5) } as any).rpc(); // 102A
    const drawSeed = Buffer.from((await (program.account as any).drawRecord.fetch(drawRecord(w, 5))).seed);
    const ch = sha(Buffer.from("ziran-ticket"), drawSeed, u32(w), Buffer.from([5]), who.publicKey.toBuffer()).toString("hex");
    const [nh, dh] = execFileSync(SOLVER, [ch, "2", "1"], { encoding: "utf8" }).trim().split(" ");
    const nonce = Buffer.from(nh, "hex");
    const t = pda(Buffer.from("ticket"), u32(w), Buffer.from([5]), who.publicKey.toBuffer(), nonce);
    await program.methods
      .submitTicket(w, 5, position(w, 5), [...nonce], [...Buffer.from(dh, "hex")])
      .accounts({ wallet: who.publicKey, drawRecord: drawRecord(w, 5), ticket: t } as any)
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 })])
      .signers([who])
      .rpc();
    return t;
  }
  async function mintFrom(who: Keypair, w: number, t: PublicKey, n: number) {
    const step = { genesis, almanac: almanac.publicKey, drawRecord: drawRecord(w, 5) } as any;
    await program.methods.closeDraw(w, 5, position(w, 5)).accounts(step).rpc();
    while ((await errorOf(program.methods.captureDrawRoll(w, 5, position(w, 5)).accounts(step).rpc())) !== "no error")
      await new Promise((r) => setTimeout(r, 2000));
    await program.methods
      .mintNft(w, 5, position(w, 5), n)
      .accounts({ wallet: who.publicKey, ticket: t, drawRecord: drawRecord(w, 5) } as any)
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
      .signers([who])
      .rpc();
  }
  const retire = () => program.methods.retireMint().accounts({} as any).rpc();

  it("runs the last three windows with two NFTs", async () => {
    for (const k of [alice, bob])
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
    const g = await acct.genesisRecord.fetch(genesis);
    expect(g.genesisEndsAt.toNumber()).to.equal(genesisEnd());
    expect(g.claimsEndAt.toNumber()).to.equal(genesisEnd() + FINAL_CLAIM_SECS);

    // Window 5285: Alice's ticket; NFT #1 after the close.
    await waitUntil(windowStart(5285));
    await openWindow(5285);
    const t1 = await ticketIn(alice, 5285);
    await waitUntil(windowStart(5286));
    await openWindow(5286);
    await finishWindow(program, almanac.publicKey, 5285);
    await mintFrom(alice, 5285, t1, 1);
    // Window 5286: #1 mines; Bob's ticket; NFT #2 after the close.
    await submit(alice, 5286, 1, findProofs(await seedOf(5286), 5286, 1, 50));
    const t2 = await ticketIn(bob, 5286);
    await waitUntil(windowStart(5287));
    await openWindow(5287);
    await finishWindow(program, almanac.publicKey, 5286);
    await mintFrom(bob, 5286, t2, 2);
    // Window 5287, the last: #1 (after paying 5286) and #2 mine.
    await settle(program, almanac.publicKey, 1, alice.publicKey, alice);
    const seed = await seedOf(5287);
    await submit(alice, 5287, 1, findProofs(seed, 5287, 1, 50));
    await submit(bob, 5287, 2, findProofs(seed, 5287, 2, 50));
    await waitUntil(windowStart(5287) + WINDOW_SECS);
    await finishWindow(program, almanac.publicKey, 5287);
    expect((await acct.almanac.fetch(almanac.publicKey)).entries[5287].nftCount).to.equal(2);
  });

  it("has no window after the last character", async () => {
    expect(await errorOf(openWindow(5288))).to.not.equal("no error");
    expect(await errorOf(submit(alice, 5288, 1, [1]))).to.not.equal("no error");
  });

  it("still pays seats after Genesis ends, during the final claim period (80G)", async () => {
    await waitUntil(genesisEnd());
    expect(await errorOf(retire())).to.equal("ClaimsStillOpen");
    const before = (await getMint(conn, ziranMint)).supply;
    await settle(program, almanac.publicKey, 1, alice.publicKey, alice);
    expect((await getMint(conn, ziranMint)).supply > before).to.equal(true);
  });

  it("refuses pay after the final claim period, then retires the mint for good (85H)", async () => {
    await waitUntil(genesisEnd() + FINAL_CLAIM_SECS);
    const supply = (await getMint(conn, ziranMint)).supply;
    // Bob never settled his last seat: it is never minted.
    expect(await errorOf(settle(program, almanac.publicKey, 2, bob.publicKey))).to.equal("ClaimsOver");
    await retire();
    const m = await getMint(conn, ziranMint);
    expect(m.mintAuthority).to.equal(null, "nobody can ever mint ZIRAN again");
    expect(m.supply).to.equal(supply);
    expect(await errorOf(retire())).to.not.equal("no error");
    console.log(`      final supply in this run: ${Number(m.supply) / 1e9} ZIRAN`);
  });
});
