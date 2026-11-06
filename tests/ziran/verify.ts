// Check it yourself (109A-109D, 109H): a window mined by two NFTs, its draw minting them,
// checked by the verifier from what the chain keeps - every check passing - with a browser-
// style witness working the rolls out again from the slots' hashes while they're kept
// (109B). Then planted faults - a doctored pay, winner count, seat count and roll - each
// turn the matching check to a failure. The command-line verifier passes the same window.
//
// Its own fresh local chain, test build (60-second windows, 10-second draws, one NFT per
// ticket). Genesis starts at character 100, mid-chapter 2. About 4 minutes.
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import BN from "bn.js";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { expect } from "chai";
import { execFileSync } from "child_process";
import * as fs from "fs";
import {
  BORN_DRAW_OFFSET, BORN_WINDOW_OFFSET, ChoreRunner, LOTTERY, Ziran, drawChecks, heldSeatCheck, settledSeatRange, tally, verifyPayHistory, verifyWindow,
  windowEnd, windowNumberChecks, witnessCheck, witnessChecks, witnessNow, windowStart, type Check, type Witnessed,
} from "../../client/src";
import { nodeSolver } from "../../client/src/node-solver";

const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
const FIRST = 100;
const ALMANAC_SPACE = 8 + 5_288 * 80;
const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

const failed = (cs: Check[]) => cs.filter((c) => c.ok === false);
const show = (cs: Check[]) => cs.map((c) => `${c.ok === true ? "✓" : c.ok === false ? "✗" : "-"} ${c.what}: ${c.detail}`).join("\n");

describe("ziran: check it yourself (109A-109H)", function () {
  this.timeout(1_200_000);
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
  const keeper = Keypair.generate();
  let runner: ChoreRunner;
  const seen: Witnessed[] = [];
  let watching = true;
  let watcher: Promise<void> = Promise.resolve();

  async function waitUntil(t: number) {
    while ((await z.chainTime()) < t) await new Promise((r) => setTimeout(r, 500));
  }
  async function until(what: string, secs: number, done: () => Promise<boolean>) {
    const end = (await z.chainTime()) + secs;
    while (!(await done())) {
      if ((await z.chainTime()) > end) throw new Error(`${what}: not within ${secs}s`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  after(async () => {
    watching = false;
    runner?.stop();
    await watcher;
  });

  it("starts Genesis, with a chore runner and a witness watching the rolls", async () => {
    for (const k of [alice, bob, keeper]) await conn.confirmTransaction(await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
    const start = (await conn.getBlockTime(await conn.getSlot("confirmed")))! + 6;
    const ix = await program.methods.initialize(new BN(start), FIRST).accounts({ deployer: provider.wallet.publicKey, almanac: almanac.publicKey, programData } as any).instruction();
    const create = SystemProgram.createAccount({
      fromPubkey: provider.wallet.publicKey, newAccountPubkey: almanac.publicKey,
      lamports: await conn.getMinimumBalanceForRentExemption(ALMANAC_SPACE), space: ALMANAC_SPACE, programId: program.programId,
    });
    await provider.sendAndConfirm(new Transaction().add(create, ix), [almanac]);
    await z.load();
    runner = new ChoreRunner(z, keeper, () => {}, { turnMs: 0, settleOthers: false });
    runner.start(1_000);
    // The witness, as the site runs it (109B): every second, the last two windows.
    watcher = (async () => {
      while (watching) {
        try {
          const now = await z.chainTime();
          const cur = Math.max(FIRST, Math.min(FIRST + 3, FIRST + Math.floor((now - start) / z.timing.windowSecs)));
          seen.push(...(await witnessNow(z, cur, (k, s) => seen.some((x) => x.key === k && x.closedSlot === s))));
        } catch { /* next time */ }
        await new Promise((r) => setTimeout(r, 1_000));
      }
    })();
    await waitUntil(start);
    await until("window 100 opened", 20, async () => (await z.entry(FIRST)).openedSlot !== 0);
  });

  it("Alice and Bob each mint an NFT from draw 1 and fill a seat", async () => {
    await until("draw 100.0 opened", 15, async () => !!(await z.openDraw(FIRST, 0)));
    const ta = await z.enterDraw(alice, FIRST, 0, solve);
    const tb = await z.enterDraw(bob, FIRST, 0, solve);
    await waitUntil(windowStart(z.timing, FIRST)! + z.timing.windowSecs / 6);
    await until("draw 100.0 rolled", 40, async () => (await z.ticketWon(ta)) !== null && (await z.ticketWon(tb)) !== null);
    expect(await z.mintFrom(alice, ta)).to.equal(1);
    expect(await z.mintFrom(bob, tb)).to.equal(2);
    await z.mine(alice, 1, FIRST, 30);
    await z.mine(bob, 2, FIRST, 20);
  });

  it("an NFT record's birth window and draw sit where the verifier looks", async () => {
    const raw = (await conn.getAccountInfo(z.addr.nftRecord(2), "confirmed"))!.data;
    expect(raw.readUInt32LE(BORN_WINDOW_OFFSET)).to.equal(FIRST);
    expect(raw[BORN_DRAW_OFFSET]).to.equal(0);
  });

  it("the window closes and rolls; Alice collects, Bob leaves his", async () => {
    await waitUntil(windowEnd(z.timing, FIRST)!);
    await until("window 100 rolled", 60, async () => (await z.entry(FIRST)).rollCaptured);
    await z.settle(alice, 1);
  });

  it("every check passes: the window's numbers, its draw, both seats, worked out again", async () => {
    const v = await verifyWindow(z, FIRST);
    expect(failed(v.checks), show(v.checks)).to.deep.equal([]);
    expect(v.born).to.deep.equal([1, 2]);
    // Draw 1: both tickets won (one NFT per ticket in the test build), and both NFTs are there.
    expect(v.winning[0]).to.deep.equal([0, 1]);
    const named = (w: string) => v.checks.find((c) => c.what === w);
    expect(named("Draw 1: its winners from the roll")?.ok).to.equal(true);
    expect(named("Draw 1: its NFTs are on the chain")?.ok).to.equal(true);
    // Alice's seat: paid, and her pay worked out to the base unit; Bob's: due, not paid.
    expect(named("NFT #1's seat")?.ok, show(v.checks)).to.equal(true);
    expect(named("NFT #2's seat")?.ok).to.equal(null);
    expect(named("NFT #2's seat")?.detail).to.match(/not paid yet/);
    expect(v.held.map((h) => [h.number, h.proofs, h.settled])).to.deep.equal([[1, 30, true], [2, 20, false]]);
    // Its lottery seat is one of the two.
    const e = v.entry;
    expect(e.lottery).to.equal(LOTTERY.drawn);
    expect(v.held.filter((h) => h.won).length).to.equal(1);
  });

  it("the witness worked out the window's and the draw's rolls from the slots, and they match", async () => {
    await until("both rolls witnessed", 30, async () => seen.some((w) => w.key === `w${FIRST}`) && seen.some((w) => w.key === `d${FIRST}.0`));
    const w = seen.find((x) => x.key === `w${FIRST}`)!;
    expect(w.lottery, "the lottery seat worked out from the shards too").to.not.equal(undefined);
    const cs = await witnessChecks(z, FIRST, seen);
    expect(cs.filter((c) => c.ok === true).map((c) => c.what)).to.include.members(["The window's roll, witnessed", "Draw 1's roll, witnessed"]);
    expect(failed(cs), show(cs)).to.deep.equal([]);
  });

  it("an NFT's pay history checks out", async () => {
    const cs = await verifyPayHistory(z, 1);
    expect(cs.length).to.equal(1);
    expect(cs[0].ok, show(cs)).to.equal(true);
  });

  it("planted faults each fail their check", async () => {
    const v = await verifyWindow(z, FIRST);
    const e = v.entry;
    // A pay one base unit off.
    const s1 = await z.seat(1);
    const paid = (await z.payHistory(1, { want: 1 })).payments[0];
    expect(heldSeatCheck(1, s1, e, { ...paid, paid: paid.paid + 1n }).check.ok).to.equal(false);
    expect(heldSeatCheck(1, s1, e, paid).check.ok).to.equal(true);
    // A pay far outside what any maturation gives.
    expect(settledSeatRange(1, { ...paid, paid: paid.paid * 3n }, e).ok).to.equal(false);
    expect(settledSeatRange(1, paid, e).ok).to.equal(true);
    // A draw recording one winner too many.
    const r: any = await z.drawRecord(FIRST, 0);
    const facts = { draw: 0, slots: r.slots, tickets: r.tickets, roll: Uint8Array.from(r.roll), rollCaptured: true, winners: r.winners + 1, minted: r.minted };
    expect(drawChecks(facts, 2, z.ticketsPerNft).checks.find((c) => c.what === "Draw 1: its winners from the roll")!.ok).to.equal(false);
    expect(drawChecks({ ...facts, winners: r.winners }, 1, z.ticketsPerNft).checks.find((c) => c.what === "Draw 1: its NFTs are on the chain")!.ok).to.equal(false);
    // More seats than NFTs.
    expect(failed(windowNumberChecks(FIRST, { ...e, seats: e.nftCount + 1 }, 2)).map((c) => c.what)).to.include("No more seats than NFTs");
    // A roll that isn't the one the slots give.
    const w = seen.find((x) => x.key === `d${FIRST}.0`)!;
    const bad = { ...w, roll: w.roll.map((b, i) => (i === 5 ? b ^ 1 : b)) };
    expect(witnessCheck(bad, { closedSlot: w.closedSlot, rollCaptured: true, roll: Uint8Array.from(r.roll) }).ok).to.equal(false);
    const ww = seen.find((x) => x.key === `w${FIRST}`)!;
    expect(witnessCheck({ ...ww, roll: ww.roll.map((b, i) => (i === 0 ? b ^ 0xff : b)) }, { closedSlot: e.closedSlot, rollCaptured: true, entry: e }).ok).to.equal(false);
  });

  it("the command-line verifier passes the same window (109D)", async () => {
    const out = execFileSync("npx", ["ts-node", "-P", "client/tsconfig.json", "client/bin/verify.ts", String(FIRST + 1), conn.rpcEndpoint, program.programId.toBase58()], { encoding: "utf8" });
    expect(out).to.match(/^Window 101: /);
    expect(out).to.match(/ 0 failed,/);
    expect(out).to.match(/✓ NFT #1's seat/);
    const t = tally((await verifyWindow(z, FIRST)).checks);
    expect(out).to.include(`${t.passed} passed`);
  });
});
