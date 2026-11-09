// Chore helpers alone keep the protocol moving (107A-107K): two helpers taking turns
// (107C), nobody else running chores. They open, close and roll every window and draw,
// settle a seat its holder left waiting once two more windows have closed (107E) - and
// skip one whose holder has no ZIRAN account yet. The health check (107I) reads it all as
// on time, then as late once the helpers stop, and on time again when one comes back.
//
// Its own fresh local chain, test build (60-second windows, 10-second draws). Genesis
// starts at character 100, mid-chapter 2, so no meditation interrupts. About 7 minutes.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import { expect } from "chai";
import * as fs from "fs";
import {
  BORN_DRAW_OFFSET, BORN_WINDOW_OFFSET, ChoreRunner, LOTTERY, SEAT_SETTLED_OFFSET, SEAT_WINDOW_OFFSET, bornIn, Ziran, fullHealth, matchesOf, quickHealth, seatPay, windowEnd, windowStart,
} from "../../client/src";
import { nodeSolver } from "../../client/src/node-solver";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const FIRST = 100;
const ALMANAC_SPACE = 8 + 5_288 * 88;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
// Turns scaled to the test build's 10-second draws: up to 4 s instead of 15, with the same
// 2-second spread (turns.ts), so a helper opens a draw with time left to enter it.
const TURN = 4_000;

describe("ziran: chore helpers alone keep it moving (107A-107K)", function () {
  this.timeout(1_800_000);
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const z = new Ziran(program);
  const solve = nodeSolver();
  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], UPGRADEABLE_LOADER);
  const almanac = Keypair.generate();
  const alice = Keypair.generate();
  const bob = Keypair.generate();
  const helperKeys = [Keypair.generate(), Keypair.generate()];
  const logs: string[] = [];
  let helpers: ChoreRunner[] = [];

  async function waitUntil(t: number) {
    while ((await z.chainTime()) < t) await new Promise((r) => setTimeout(r, 500));
  }
  /** Poll `done` until true; fail with the helpers' log after `secs` of chain time. */
  async function until(what: string, secs: number, done: () => Promise<boolean>) {
    const end = (await z.chainTime()) + secs;
    while (!(await done())) {
      if ((await z.chainTime()) > end) throw new Error(`${what}: not within ${secs}s. Helpers did: ${allDone().slice(-12).join(", ")}. Log: ${logs.slice(-8).join(" | ")}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  async function opened(w: number) {
    while ((await z.entry(w)).openedSlot === 0) await new Promise((r) => setTimeout(r, 500));
  }
  async function balance(k: PublicKey): Promise<bigint> {
    try {
      return (await getAccount(conn, z.ziranAccount(k), "confirmed")).amount;
    } catch {
      return 0n;
    }
  }
  const makeHelpers = () =>
    helperKeys.map((k, i) => new ChoreRunner(z, k, (s) => logs.push(`helper ${i + 1}: ${s}`), { turnMs: TURN }));
  const allDone = () => helpers.flatMap((h) => h.done);

  it("starts Genesis with only the two helpers doing chores", async () => {
    for (const k of [alice, bob, ...helperKeys])
      await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
    const slot = await conn.getSlot("confirmed");
    const start = (await conn.getBlockTime(slot))! + 6;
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
    await z.load();
    helpers = makeHelpers();
    for (const h of helpers) h.start(1_000);
    await waitUntil(start);
    await opened(FIRST);
    expect(allDone()).to.include(`open ${FIRST}`, "a helper opened the first window");
  });

  it("a helper opens the draw; Alice and Bob each mint an NFT from it", async () => {
    const d0 = windowStart(z.timing, FIRST)!;
    await until("a helper opening draw 100.0", 10, async () => !!(await z.openDraw(FIRST, 0)));
    expect(allDone()).to.include(`open draw ${FIRST}.0`);
    const ta = await z.enterDraw(alice, FIRST, 0, solve);
    const tb = await z.enterDraw(bob, FIRST, 0, solve);
    await waitUntil(d0 + z.timing.windowSecs / 6);
    await until("draw 100.0 closed and rolled", 40, async () => (await z.ticketWon(ta)) !== null && (await z.ticketWon(tb)) !== null);
    expect(allDone()).to.include.members([`close draw ${FIRST}.0`, `roll draw ${FIRST}.0`]);
    expect(await z.mintFrom(alice, ta)).to.equal(1);
    expect(await z.mintFrom(bob, tb)).to.equal(2);
  });

  it("the NFT record's seat and birth fields sit where the searches look for them", async () => {
    await z.mine(alice, 1, FIRST, 10);
    const raw = (await conn.getAccountInfo(z.addr.nftRecord(1), "confirmed"))!.data;
    const rec = await z.acct.nftRecord.fetch(z.addr.nftRecord(1));
    expect(raw.readUInt32LE(SEAT_WINDOW_OFFSET)).to.equal(rec.seat.window).and.to.equal(FIRST);
    expect(raw[SEAT_SETTLED_OFFSET]).to.equal(rec.seat.settled ? 1 : 0).and.to.equal(0);
    // And the birth window and draw the character pages look NFTs up by (113B).
    expect(raw.readUInt32LE(BORN_WINDOW_OFFSET)).to.equal(rec.window).and.to.equal(FIRST);
    expect(raw[BORN_DRAW_OFFSET]).to.equal(rec.draw).and.to.equal(0);
    expect(await bornIn(z, FIRST)).to.deep.equal([1, 2]);
    expect(await bornIn(z, FIRST, 1)).to.deep.equal([]);
    await z.mine(bob, 2, FIRST, 10);
  });

  it("window 100 closes and rolls; Alice collects her pay, Bob leaves his", async () => {
    await waitUntil(windowEnd(z.timing, FIRST)!);
    await until("window 100 closed and rolled", 60, async () => (await z.entry(FIRST)).rollCaptured);
    expect(allDone()).to.include.members([`close ${FIRST}`, `roll ${FIRST}`]);
    await z.settle(alice, 1);
    expect((await balance(alice.publicKey)) > 0n).to.equal(true, "Alice was paid");
    expect(await balance(bob.publicKey)).to.equal(0n, "Bob has no ZIRAN account");
  });

  let aliceBefore = 0n;
  it("Alice mines window 101 and doesn't collect it", async () => {
    await opened(FIRST + 1);
    await z.mine(alice, 1, FIRST + 1, 20);
    aliceBefore = await balance(alice.publicKey);
  });

  it("two windows later a helper settles Alice's seat, paying her exactly; Bob's is skipped (107E)", async () => {
    // Window 101 has waited two more closed windows once window 103 has closed.
    await waitUntil(windowEnd(z.timing, FIRST + 3)!);
    await until("window 103 closed and rolled", 60, async () => (await z.entry(FIRST + 3)).rollCaptured);
    await until("a helper settling #1", 90, async () => (await z.seat(1)).settled);
    expect(allDone()).to.include("settle #1");
    const s = await z.seat(1);
    const e = await z.entry(FIRST + 1);
    const won = e.lottery === LOTTERY.drawn && e.lotteryShard === s.shard && e.lotteryPlace === s.place;
    const expected = seatPay(s.proofs, matchesOf(Array.from(s.bytes).slice(0, s.proofs) as number[], e.rollByte), won ? e.seats : 0, s.maturation, e.nftCount, e.proofs, e.matches);
    expect((await balance(alice.publicKey)) - aliceBefore).to.equal(expected, "the pay went to Alice, to the base unit");
    expect((await z.seat(2)).settled).to.equal(false, "Bob's seat waits for Bob");
    expect(helpers.flatMap((h) => h.sent.map((x) => x.name))).to.not.include("settle #2");
  });

  it("every window and draw was kept by the helpers, both of them, with few wasted sends", async () => {
    // The last window's last draws may still be rolling.
    for (let d = 0; d < 6; d++) {
      if (z.slotsIn(FIRST + 3, d) === 0) continue;
      // The chain can show the roll a moment before the helper that sent it hears back and
      // counts it, so wait for both.
      await until(`draw 103.${d} rolled`, 60, async () => { const r = await z.drawRecord(FIRST + 3, d); return !!r && r.rollCaptured && allDone().includes(`roll draw ${FIRST + 3}.${d}`); });
    }
    for (let w = FIRST; w <= FIRST + 3; w++) {
      const e = await z.entry(w);
      expect(e.closedSlot, `window ${w} closed`).to.not.equal(0);
      expect(e.rollCaptured, `window ${w} rolled`).to.equal(true);
      expect(e.rearms, `window ${w}'s roll on time`).to.equal(0);
      expect(allDone()).to.include.members([`close ${w}`, `roll ${w}`]);
      for (let d = 0; d < 6; d++) {
        if (z.slotsIn(w, d) === 0) continue;
        expect(allDone(), `draw ${w}.${d}`).to.include.members([`open draw ${w}.${d}`, `close draw ${w}.${d}`, `roll draw ${w}.${d}`]);
      }
    }
    const [a, b] = helpers;
    expect(a.done.length, "helper 1 did some").to.be.greaterThan(0);
    expect(b.done.length, "helper 2 did some").to.be.greaterThan(0);
    const done = a.done.length + b.done.length;
    const refused = helpers.flatMap((h) => h.sent).filter((x) => !x.ok).length;
    const skipped = a.othersFirst + b.othersFirst;
    const why: Record<string, number> = {};
    for (const x of helpers.flatMap((h) => h.sent).filter((x) => !x.ok)) why[x.why ?? "?"] = (why[x.why ?? "?"] ?? 0) + 1;
    console.log(`      chores done ${done} (helper 1: ${a.done.length}, helper 2: ${b.done.length}); refused ${refused} ${JSON.stringify(why)}; found done before their turn ${skipped}`);
    // Only two helpers landing together should be refused - nothing sent before its time.
    expect(Object.keys(why).filter((k) => !/Already/.test(k)), `refused for being early; the helpers said: ${logs.filter((l) => /^helper \d: .+: /.test(l)).join(" | ")}`).to.deep.equal([]);
    expect(refused / done, "wasted sends a chore").to.be.lessThan(0.6);
    // A refusal that isn't just "someone got there first" is logged as "<chore>: <reason>".
    expect(logs.filter((l) => /^helper \d: .+: /.test(l)), "no unexpected refusals").to.deep.equal([]);
  });

  it("the health check reads it as on time (107I)", async () => {
    const h = await fullHealth(z, await z.chainTime());
    expect(h.level, JSON.stringify(h, null, 1)).to.equal("good");
    expect(h.windows.length).to.be.greaterThan(2);
    expect(h.windows.every((w) => w.rollCaptured && w.rearms === 0)).to.equal(true);
    expect(h.seatsWaitingLong).to.equal(1, "Bob's seat");
    expect(h.burnsUncounted).to.equal(0);
  });

  it("with the helpers stopped, the next window's close reads as late", async () => {
    for (const h of helpers) h.stop();
    const now = await z.chainTime();
    const w = FIRST + Math.floor((now - windowStart(z.timing, FIRST)!) / z.timing.windowSecs);
    await waitUntil(windowEnd(z.timing, w)! + 25);
    const q = await quickHealth(z, await z.chainTime());
    expect(q.level).to.equal("late");
    expect(q.items.map((i) => `${i.what}: ${i.detail}`).join("; ")).to.match(new RegExp(`Window ${w + 1}: ended .* not closed yet`));
  });

  it("one helper back, and it's on time again", async () => {
    helpers = [makeHelpers()[0]];
    helpers[0].start(1_000);
    await until("health back to on time", 180, async () => (await quickHealth(z, await z.chainTime())).level === "good");
    helpers[0].stop();
  });
});
