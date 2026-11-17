// Piece 1 (81A-81F): the genesis record, the clock, window seeds.
// Piece 2 (82A-82H): the ZIRAN mint and the NFTs' Core collection, created at initialize.
//
// Runs against a local chain with the test build (60-second windows, 30-second
// meditations), started by deploy/test-ziran.sh. Genesis starts at character 57, so
// the run covers the last two windows of chapter 1, the meditation after it, and the
// first window of chapter 2 - about three minutes.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { expect } from "chai";
import * as fs from "fs";
import { getMint } from "@solana/spl-token";

// Built by deploy/test-ziran.sh; the tests run from the repo root.
const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));

const WINDOW_SECS = 60;
const MEDITATION_SECS = 30;
const FIRST = 57; // chapter 1 is characters 0-58
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const CORE = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

describe("ziran: the clock (piece 1)", function () {
  this.timeout(600_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const [genesis] = PublicKey.findProgramAddressSync([Buffer.from("genesis")], program.programId);
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
  const almanac = Keypair.generate();
  let start = 0;

  // The chain's own clock, not this machine's.
  async function chainTime(): Promise<number> {
    const slot = await conn.getSlot("confirmed");
    return (await conn.getBlockTime(slot))!;
  }
  async function waitUntil(t: number) {
    while ((await chainTime()) < t) await new Promise((r) => setTimeout(r, 1000));
  }
  function windowStart(i: number): number {
    // Chapter 1 ends after character 58: one meditation before window 59.
    return start + (i - FIRST) * WINDOW_SECS + (i >= 59 ? MEDITATION_SECS : 0);
  }
  async function errorOf(p: Promise<unknown>): Promise<string> {
    try {
      await p;
    } catch (e: any) {
      return e?.error?.errorCode?.code ?? String(e);
    }
    return "no error";
  }
  async function makeAlmanac(owner: Keypair | null, space = ALMANAC_SPACE, kp = almanac) {
    const lamports = await conn.getMinimumBalanceForRentExemption(space);
    return SystemProgram.createAccount({
      fromPubkey: owner ? owner.publicKey : provider.wallet.publicKey,
      newAccountPubkey: kp.publicKey,
      lamports,
      space,
      programId: program.programId,
    });
  }
  const openWindow = (i: number) =>
    program.methods.openWindow(i).accounts({ genesis, almanac: almanac.publicKey }).rpc();
  const entry = async (i: number) => (await (program.account as any).almanac.fetch(almanac.publicKey)).entries[i];

  it("refuses anyone but the upgrade authority", async () => {
    const stranger = Keypair.generate();
    await conn.confirmTransaction(await conn.requestAirdrop(stranger.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
    const kp = Keypair.generate();
    const ix = await program.methods
      .initialize(new BN((await chainTime()) + 5), FIRST)
      .accounts({ deployer: stranger.publicKey, almanac: kp.publicKey, programData } as any)
      .instruction();
    const tx = new Transaction().add(await makeAlmanac(stranger, ALMANAC_SPACE, kp), ix);
    const err = await errorOf(provider.sendAndConfirm(tx, [stranger, kp]));
    expect(err).to.match(/NotUpgradeAuthority|0x1770/);
  });

  it("refuses an almanac of the wrong size", async () => {
    const kp = Keypair.generate();
    const ix = await program.methods
      .initialize(new BN((await chainTime()) + 5), FIRST)
      .accounts({ deployer: provider.wallet.publicKey, almanac: kp.publicKey, programData } as any)
      .instruction();
    const tx = new Transaction().add(await makeAlmanac(null, ALMANAC_SPACE - 48, kp), ix);
    const err = await errorOf(provider.sendAndConfirm(tx, [kp]));
    expect(err).to.match(/AlmanacWrongSize|0x1774/);
  });

  it("writes the genesis record (81E)", async () => {
    start = (await chainTime()) + 8;
    const ix = await program.methods
      .initialize(new BN(start), FIRST)
      .accounts({ deployer: provider.wallet.publicKey, almanac: almanac.publicKey, programData } as any)
      .instruction();
    await provider.sendAndConfirm(new Transaction().add(await makeAlmanac(null), ix), [almanac]);

    const g = await (program.account as any).genesisRecord.fetch(genesis);
    expect(g.deployer.toBase58()).to.equal(provider.wallet.publicKey.toBase58());
    expect(g.almanac.toBase58()).to.equal(almanac.publicKey.toBase58());
    expect(g.startTime.toNumber()).to.equal(start);
    expect(g.firstCharacter).to.equal(FIRST);
    expect(g.testBuild).to.equal(true);
    expect(g.windowSecs.toNumber()).to.equal(WINDOW_SECS);
    expect(g.meditationSecs.toNumber()).to.equal(MEDITATION_SECS);
    // From character 57: 5,231 windows and 81 meditations, the last after chapter 81 (81D).
    const ends = start + (5_288 - FIRST) * WINDOW_SECS + 81 * MEDITATION_SECS;
    expect(g.genesisEndsAt.toNumber()).to.equal(ends);
    expect(g.claimsEndAt.toNumber()).to.equal(ends + 120);
    expect(g.totalCharacters).to.equal(5_288);
    expect(Buffer.from(g.textSha256).toString("hex").slice(0, 16)).to.equal("3c1d63a867b88e50");
    expect(g.seatProofCap).to.equal(50);
    expect(g.hashOdds).to.equal(64);
    expect(g.drawsPerWindow).to.equal(6);
    expect(g.shards).to.equal(16);
    expect(g.paySplitBps).to.deep.equal([6_000, 3_500, 500]);
    expect(g.supplyCeilingUnits.toString()).to.equal("100000000000000000");
    // 146C: the rest of the rules.
    expect(g.ticketsPerSlotCap).to.equal(81);
    expect(g.retargetMaxClimb).to.equal(8);
    expect(g.rollSlots).to.equal(32);
    expect(g.hashMatchBits).to.equal(6);
    expect(g.walletMintsPerWindow).to.equal(1);
    expect(g.transmuteCostUnits.toString()).to.equal("233465941988");
    expect(g.totalNftSlots).to.equal(215_859);
    expect(g.minCountdownSecs.toNumber()).to.equal(0, "the test build's countdown");
    expect(g.shardRing).to.equal(4);
    // The record's size on the chain is what deploy/devnet.sh works out from the interface (146C):
    // 8 bytes of name, then its fixed-size fields.
    const prim: Record<string, number> = { pubkey: 32, i64: 8, u64: 8, i32: 4, u32: 4, i16: 2, u16: 2, u8: 1, i8: 1, bool: 1 };
    const size = (ty: any): number => (typeof ty === "string" ? prim[ty] : ty.array ? size(ty.array[0]) * ty.array[1] : NaN);
    const t = idl.types.find((x: any) => x.name === "GenesisRecord");
    const want = 8 + t.type.fields.reduce((a: number, f: any) => a + size(f.type), 0);
    expect((await conn.getAccountInfo(genesis))!.data.length).to.equal(want);
  });

  it("creates ZIRAN with nothing minted and no key that can mint it (82A)", async () => {
    const pda = (seed: string) => PublicKey.findProgramAddressSync([Buffer.from(seed)], program.programId)[0];
    const g = await (program.account as any).genesisRecord.fetch(genesis);
    expect(g.ziranMint.toBase58()).to.equal(pda("ziran_mint").toBase58());
    const mint = await getMint(conn, g.ziranMint);
    expect(mint.decimals).to.equal(9);
    expect(mint.supply.toString()).to.equal("0");
    expect(mint.mintAuthority!.toBase58()).to.equal(pda("mint_authority").toBase58());
    expect(mint.freezeAuthority).to.equal(null);
  });

  it("creates the collection: its name, link and authority, and no plugins (82D, 82G)", async () => {
    const pda = (seed: string) => PublicKey.findProgramAddressSync([Buffer.from(seed)], program.programId)[0];
    const g = await (program.account as any).genesisRecord.fetch(genesis);
    expect(g.collection.toBase58()).to.equal(pda("collection").toBase58());
    const acct = (await conn.getAccountInfo(g.collection))!;
    expect(acct.owner.toBase58()).to.equal(CORE.toBase58());
    // Core's collection record: kind, update authority, name, link, minted, current size.
    const d = acct.data;
    expect(d[0]).to.equal(5, "a Core collection");
    expect(new PublicKey(d.subarray(1, 33)).toBase58()).to.equal(pda("nft_authority").toBase58());
    let o = 33;
    const str = () => {
      const n = d.readUInt32LE(o);
      const v = d.subarray(o + 4, o + 4 + n).toString("utf8");
      o += 4 + n;
      return v;
    };
    expect(str()).to.equal("Ziran Protocol");
    // The uploaded link once deploy/nft/collection-uri.txt holds one; the test build's stand-in before (82H).
    const link = fs.readFileSync("deploy/nft/collection-uri.txt", "utf8").trim() || "https://arweave.net/ziran-test-collection.json";
    expect(str()).to.equal(link, "the collection's link (82H)");
    expect(d.readUInt32LE(o)).to.equal(0, "nothing minted yet");
    expect(d.readUInt32LE(o + 4)).to.equal(0);
    // Plugins would follow the base record; there are none.
    expect(d.length).to.equal(o + 8, "no plugins");
  });

  it("can't be initialized twice", async () => {
    const kp = Keypair.generate();
    const ix = await program.methods
      .initialize(new BN(start), FIRST)
      .accounts({ deployer: provider.wallet.publicKey, almanac: kp.publicKey, programData } as any)
      .instruction();
    const err = await errorOf(provider.sendAndConfirm(new Transaction().add(await makeAlmanac(null, ALMANAC_SPACE, kp), ix), [kp]));
    expect(err).to.not.equal("no error");
  });

  it("won't open a window before its time, or one that doesn't exist", async () => {
    expect(await errorOf(openWindow(FIRST))).to.equal("WindowNotStarted");
    expect(await errorOf(openWindow(FIRST - 1))).to.equal("NoSuchWindow");
    expect(await errorOf(openWindow(5_288))).to.equal("NoSuchWindow");
  });

  it("opens the first window once, with a seed (81B)", async () => {
    await waitUntil(windowStart(FIRST));
    await openWindow(FIRST);
    const e = await entry(FIRST);
    expect(Buffer.from(e.seed).equals(Buffer.alloc(32))).to.equal(false);
    expect(e.openedSlot.toNumber()).to.be.greaterThan(0);
    expect(e.openedAt.toNumber()).to.be.at.least(windowStart(FIRST));
    expect(await errorOf(openWindow(FIRST))).to.equal("WindowAlreadyOpen");
    expect(await errorOf(openWindow(FIRST + 1))).to.equal("WindowNotStarted");
  });

  it("moves to the next window by time alone, and a past window can't be opened", async () => {
    await waitUntil(windowStart(58));
    expect(await errorOf(openWindow(FIRST))).to.equal("WindowOver");
    await openWindow(58);
    const [a, b] = [await entry(FIRST), await entry(58)];
    expect(Buffer.from(a.seed).equals(Buffer.from(b.seed))).to.equal(false);
    expect(b.openedSlot.toNumber()).to.be.greaterThan(a.openedSlot.toNumber());
  });

  it("records the chain's pace at each opening (148A)", async () => {
    const pace = (e: any) => Buffer.from(e.pace).readUInt32LE(0);
    const [a, b] = [await entry(FIRST), await entry(58)];
    // The first window has nothing to measure from: the test build's first pace (400 ms).
    expect(pace(a)).to.equal(2_500);
    // The next measures from it: the local chain's own slots over the seconds between.
    const slots = b.openedSlot.toNumber() - a.openedSlot.toNumber();
    const secs = b.openedAt.toNumber() - a.openedAt.toNumber();
    expect(pace(b)).to.equal(Math.floor((slots * 1_000) / secs));
    expect(pace(b)).to.be.within(500, 20_000);
  });

  it("meditates after chapter 1, then opens chapter 2 (81A)", async () => {
    await waitUntil(windowStart(58) + WINDOW_SECS);
    // The meditation: window 58 is over and window 59 hasn't started.
    expect(await errorOf(openWindow(58))).to.equal("WindowOver");
    expect(await errorOf(openWindow(59))).to.equal("WindowNotStarted");
    await waitUntil(windowStart(59));
    await openWindow(59);
    expect((await entry(59)).openedSlot.toNumber()).to.be.greaterThan(0);
    // Nothing was written for windows that don't exist in this run.
    expect((await entry(FIRST - 1)).openedSlot.toNumber()).to.equal(0);
  });
});
