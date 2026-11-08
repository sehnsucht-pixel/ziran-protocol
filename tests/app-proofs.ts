// Seat proofs kept on the device (117A-117C), the order a device works its NFTs in (117G) and
// another tab mining the same wallet (117H): app/src/proofstore.ts and app/src/othertab.ts.
import { assert } from "chai";
import {
  KEEP_PER_NFT,
  above,
  countKept,
  forget,
  miningWasOn,
  proofKey,
  rememberMining,
  restore,
  save,
  tidy,
  workOrder,
  type Store,
} from "../app/src/proofstore";
import { HEARD_WITHIN_MS, TabWatch } from "../app/src/othertab";

/** A browser's storage, in memory. */
function memory(): Store & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
}
const z = { program: { programId: { toBase58: () => "Prog111" } }, timing: { start: 1000 } };
const KEY = proofKey(z, "Wallet111");

describe("seat proofs kept on the device (117A-117C)", () => {
  it("keys by program, chain start and wallet, so a fresh chain or another wallet starts clean", () => {
    assert.equal(KEY, "ziran.proofs.Prog111.1000.Wallet111");
    assert.notEqual(proofKey({ ...z, timing: { start: 2000 } }, "Wallet111"), KEY);
    assert.notEqual(proofKey(z, "Wallet222"), KEY);
  });

  it("gives back what a closed tab found, for the same window", () => {
    const s = memory();
    save(s, KEY, 7, new Map([[3, [10, 42, 99]], [5, [4]]]));
    // The tab is closed and opened again: a new page, the same storage.
    const back = restore(s, KEY, 7);
    assert.deepEqual([...back.entries()], [[3, [10, 42, 99]], [5, [4]]]);
    assert.equal(countKept(s, KEY, 7), 4);
  });

  it("clears another window's proofs - they can't count any more", () => {
    const s = memory();
    save(s, KEY, 7, new Map([[3, [10, 42]]]));
    assert.equal(restore(s, KEY, 8).size, 0);
    assert.equal(restore(s, KEY, 7).size, 0, "window 7's are gone for good");
    assert.isFalse(s.data.has(KEY));
  });

  it("adds to what's kept rather than replacing it (two tabs, one storage)", () => {
    const s = memory();
    save(s, KEY, 7, new Map([[3, [10, 42]]]));
    save(s, KEY, 7, new Map([[3, [42, 77]], [9, [1]]]));
    assert.deepEqual([...restore(s, KEY, 7).entries()], [[3, [10, 42, 77]], [9, [1]]]);
  });

  it("takes sent proofs out by name", () => {
    const s = memory();
    save(s, KEY, 7, new Map([[3, [10, 42, 77]], [9, [1]]]));
    forget(s, KEY, 7, 3, [10, 42]);
    forget(s, KEY, 7, 9, [1]);
    assert.deepEqual([...restore(s, KEY, 7).entries()], [[3, [77]]]);
    forget(s, KEY, 7, 3, [77]);
    assert.isFalse(s.data.has(KEY), "nothing left, nothing stored");
  });

  it("drops proofs the chain already has past - another device sent them first", () => {
    // This device found 10, 42, 77 and 120; the laptop already sent up to 77 (next counter 78).
    assert.deepEqual(above([10, 42, 77, 120], 78), [120]);
    assert.deepEqual(above([10, 42], 0), [10, 42], "nothing on the chain yet: all kept");
  });

  it("tidies what it reads: in order, once each, whole numbers, at most a hundred", () => {
    assert.deepEqual(tidy([5, 3, 5, -1, 2.5, NaN, 9]), [3, 5, 9]);
    assert.lengthOf(tidy(Array.from({ length: 300 }, (_, i) => i)), KEEP_PER_NFT);
  });

  it("shrugs off damaged or missing storage", () => {
    const s = memory();
    s.setItem(KEY, "{not json");
    assert.equal(restore(s, KEY, 7).size, 0);
    s.setItem(KEY, JSON.stringify({ w: 7, n: { 3: "x" } }));
    assert.equal(restore(s, KEY, 7).size, 0);
    const broken: Store = { getItem: () => { throw new Error("off"); }, setItem: () => { throw new Error("full"); }, removeItem: () => {} };
    save(broken, KEY, 7, new Map([[3, [1]]])); // no throw
    assert.equal(restore(broken, KEY, 7).size, 0);
  });

  it("remembers the Mining switch (117C)", () => {
    const s = memory();
    assert.isFalse(miningWasOn(s));
    rememberMining(s, true);
    assert.isTrue(miningWasOn(s));
    rememberMining(s, false);
    assert.isFalse(miningWasOn(s));
    assert.isFalse(miningWasOn(null), "storage off: starts stopped, as before");
  });

  it("a whole visit: found, reloaded mid-window, partly sent by another device, the rest sent", () => {
    const s = memory();
    // Page 1 finds proofs for NFT 3 one at a time, saving each.
    const found = new Map<number, number[]>([[3, []]]);
    for (const c of [5, 18, 40, 61]) { found.get(3)!.push(c); save(s, KEY, 12, new Map([[3, found.get(3)!]])); }
    // The tab is discarded. Page 2 opens in the same window.
    const back = restore(s, KEY, 12);
    assert.deepEqual(back.get(3), [5, 18, 40, 61]);
    // Meanwhile the phone sent proofs up to 40: the chain's next counter is 41.
    const dropped = back.get(3)!.filter((c) => c < 41);
    forget(s, KEY, 12, 3, dropped);
    back.set(3, above(back.get(3)!, 41));
    assert.deepEqual(back.get(3), [61]);
    // Page 2 sends 61.
    forget(s, KEY, 12, 3, [61]);
    assert.equal(countKept(s, KEY, 12), 0);
  });
});

describe("the order a device works its NFTs in (117G)", () => {
  const job = (number: number, maturation: number) => ({ number, maturation });

  it("still works the most matured first (76I)", () => {
    for (const salt of [1, 99, 123456, 0xdeadbeef]) {
      const order = workOrder([job(1, 0.5), job(2, 1), job(3, 0.75)], salt).map((j) => j.number);
      assert.deepEqual(order, [2, 3, 1]);
    }
  });

  it("gives equally matured NFTs a different order on different devices", () => {
    const jobs = Array.from({ length: 8 }, (_, i) => job(i + 1, 1));
    const firsts = new Set<number>();
    for (let salt = 1; salt <= 50; salt++) firsts.add(workOrder(jobs, salt * 7919)[0].number);
    assert.isAtLeast(firsts.size, 5, `devices started on ${firsts.size} different NFTs of 8`);
  });

  it("keeps one device's order steady from pass to pass", () => {
    const jobs = Array.from({ length: 6 }, (_, i) => job(i + 1, 1));
    const a = workOrder(jobs, 42).map((j) => j.number);
    const b = workOrder([...jobs].reverse(), 42).map((j) => j.number);
    assert.deepEqual(a, b);
  });
});

describe("another tab mining the same wallet (117H)", () => {
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it("each tab hears the other; a tab for another wallet isn't counted", async () => {
    const seenA: number[] = [], seenB: number[] = [];
    const a = new TabWatch("W1", (n) => seenA.push(n));
    const b = new TabWatch("W1", (n) => seenB.push(n));
    const c = new TabWatch("W2", () => {});
    try {
      await settle();
      assert.equal(a.others(), 1);
      assert.equal(b.others(), 1, "the newer tab hears the older one at once, not at its next check-in");
      assert.equal(c.others(), 0);
      assert.include(seenA, 1);
      assert.include(seenB, 1);
      b.stop();
      await settle();
      assert.equal(a.others(), 0, "a stopped tab says goodbye");
    } finally {
      a.stop(); b.stop(); c.stop();
    }
  });

  it("forgets a tab it hasn't heard from lately (closed without a goodbye)", async () => {
    const a = new TabWatch("W1", () => {});
    const b = new TabWatch("W1", () => {});
    try {
      await settle();
      assert.equal(a.others(), 1);
      assert.equal(a.others(Date.now() + HEARD_WITHIN_MS + 1), 0);
    } finally {
      a.stop(); b.stop();
    }
  });
});
