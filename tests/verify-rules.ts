// The verifier's copies of the program's rules (109H), against the cases the program's own
// Rust tests use (programs/ziran/src/draws.rs), and its checks against planted faults.
import { assert } from "chai";
import { sha256 } from "@noble/hashes/sha256";
import { LOTTERY, MATURATION_ONE, decodeSlotHashes, exactZiran, drawChecks, lotterySeatOf, rollFromSlotHashes, seatPay, settledSeatRange, windowNumberChecks, winnersOf, type SlotHash, type WindowEntry } from "../client/src";

/** draws.rs's `entries`: each slot's "hash" is the slot number in its first 8 bytes. */
const hashOf = (slot: number) => { const h = new Uint8Array(32); new DataView(h.buffer).setBigUint64(0, BigInt(slot), true); return h; };
const entries = (newestFirst: number[]): SlotHash[] => newestFirst.map((slot) => ({ slot, hash: hashOf(slot) }));
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const concat = (slots: number[]) => { const all = new Uint8Array(slots.length * 32); slots.forEach((s, k) => all.set(hashOf(s), k * 32)); return all; };

const entry = (over: Partial<WindowEntry> = {}): WindowEntry => ({
  seed: new Uint8Array(32), openedSlot: 1, openedAt: 1, closedSlot: 10, nftCount: 4, seats: 3, proofs: 120, lotteryPlace: 1, lotteryShard: 2,
  rollByte: 0, rollCaptured: true, lottery: LOTTERY.drawn, rearms: 0, maxDifficulty: 8, tickets: 40, ...over,
});

describe("the verifier's rules (109H)", () => {
  it("takes the roll from the 32 produced slots after the target, as draws.rs", () => {
    const all = range(90, 140).reverse();
    assert.deepEqual(rollFromSlotHashes(entries(all), 100), sha256(concat(range(100, 131))));
    // Skipped slots are passed over: 100-103 never produced.
    const produced = range(90, 150).reverse().filter((s) => s < 100 || s > 103);
    assert.deepEqual(rollFromSlotHashes(entries(produced), 100), sha256(concat(range(104, 135))));
    assert.equal(rollFromSlotHashes(entries(range(90, 130).reverse()), 100), "not yet");
    assert.equal(rollFromSlotHashes(entries(range(110, 200).reverse()), 100), "expired");
  });

  it("reads the SlotHashes sysvar's layout", () => {
    const list = entries([12, 11, 9]);
    const data = new Uint8Array(8 + list.length * 40);
    const dv = new DataView(data.buffer);
    dv.setBigUint64(0, BigInt(list.length), true);
    list.forEach((e, i) => { dv.setBigUint64(8 + i * 40, BigInt(e.slot), true); data.set(e.hash, 16 + i * 40); });
    assert.deepEqual(decodeSlotHashes(data), list);
  });

  it("works out a draw's winners as draws.rs", () => {
    const roll = new Uint8Array(32);
    assert.deepEqual([0, 1, 10, 23, 130, 1000].map((n) => winnersOf(roll, n, 13, 10)), [0, 1, 1, 3, 13, 13]);
    const high = new Uint8Array(32);
    new DataView(high.buffer).setBigUint64(16, 9n, true);
    assert.deepEqual([9, 10, 23, 29, 30].map((n) => winnersOf(high, n, 13, 10)), [0, 1, 2, 2, 3]);
    assert.equal(winnersOf(roll, 7, 13, 1), 7);
  });

  it("finds the window lottery's seat across the shards", () => {
    const roll = new Uint8Array(32);
    new DataView(roll.buffer).setBigUint64(8, 7n, true); // j = 7
    assert.deepEqual(lotterySeatOf(roll, [3, 0, 5, 2]), { shard: 2, place: 4 });
    assert.deepEqual(lotterySeatOf(roll, [10]), { shard: 0, place: 7 });
    assert.equal(lotterySeatOf(roll, [0, 0]), null);
  });

  it("a window's numbers: pass when they agree, fail each planted fault", () => {
    const ok = windowNumberChecks(100, entry(), 3);
    assert.isTrue(ok.every((c) => c.ok === true), JSON.stringify(ok));
    const fails = (e: Partial<WindowEntry>, born = 3) => windowNumberChecks(100, entry(e), born).filter((c) => c.ok === false).map((c) => c.what);
    assert.include(fails({ proofs: 151 }), "At most 50 proofs a seat");
    assert.include(fails({ seats: 5 }), "No more seats than NFTs");
    assert.include(fails({}, 81), "No more NFTs born than its slots"); // chapter 2 has 80
    assert.include(fails({ tickets: 81 * 80 + 1 }), "At most 81 tickets per NFT slot");
    assert.include(fails({ lotteryPlace: 3 }), "The lottery seat is one of the seats");
    assert.include(fails({ lottery: LOTTERY.none }), "No lottery when no seat mined");
    assert.equal(windowNumberChecks(100, entry({ closedSlot: 0 }), 0)[0].ok, null, "not closed: can't check");
  });

  it("a draw: its winners and NFTs, and a planted miscount fails", () => {
    const roll = new Uint8Array(32);
    const f = { draw: 2, slots: 13, tickets: 23, roll, rollCaptured: true, winners: 3, minted: 2 };
    const good = drawChecks(f, 2, 10);
    assert.isTrue(good.checks.every((c) => c.ok === true), JSON.stringify(good.checks));
    assert.equal(good.winning.length, 3);
    assert.isFalse(drawChecks({ ...f, winners: 4 }, 2, 10).checks[0].ok!);
    assert.isFalse(drawChecks({ ...f, minted: 4, winners: 3 }, 4, 10).checks.find((c) => /no more NFTs/.test(c.what))!.ok!);
    assert.isFalse(drawChecks(f, 1, 10).checks.find((c) => /on the chain/.test(c.what))!.ok!);
    assert.equal(drawChecks({ ...f, rollCaptured: false }, 0, 10).checks[0].ok, null);
  });

  it("an older seat's pay: inside the 50%-100% range passes, outside fails", () => {
    const e = entry();
    const at = (m: bigint) => seatPay(40, 1, 0, m, e.nftCount);
    const p = { window: 100, holder: null as any, proofs: 40, matches: 1, lottery: false, paid: at((MATURATION_ONE * 3n) / 4n), at: null, signature: "" };
    assert.isTrue(settledSeatRange(1, p, e).ok!);
    assert.isTrue(settledSeatRange(1, { ...p, paid: at(MATURATION_ONE / 2n) }, e).ok!);
    assert.isFalse(settledSeatRange(1, { ...p, paid: at(MATURATION_ONE) + 1n }, e).ok!);
    assert.isFalse(settledSeatRange(1, { ...p, paid: at(MATURATION_ONE / 2n) - 1n }, e).ok!);
    assert.isFalse(settledSeatRange(1, { ...p, matches: 41 }, e).ok!, "more matches than proofs");
  });

  it("writes pay as ZIRAN to the base unit", () => {
    assert.equal(exactZiran(8_822_806_342_624n), "8,822.806342624 ZIRAN");
    assert.equal(exactZiran(5n), "0.000000005 ZIRAN");
  });
});
