// The indexer's wallet scan (daemons/src/scan.ts; decision E of the 5f-ii-a follow-up):
// a stand-in chain that lists one transaction late, the way the first grassroots run
// lost 3 users' transactions. The old rule moved the wallet's bookmark to the newest
// transaction it saw, so a transaction listed after a newer one was never read; the
// bookmark now only moves past finalized blocks, and everything newer is re-read.

import { assert } from "chai";
import { ListedSignature, ScanChain, ScanView, scanWallet } from "../daemons/src/scan";

const W = "wallet111";

/** A stand-in chain: transactions listed newest first, some hidden until "revealed". */
class FakeChain implements ScanChain {
  txs: (ListedSignature & { hidden?: boolean; payer?: string; unfetchable?: boolean })[] = [];
  fetches: string[] = [];
  async signatures(_w: string, until: string | undefined) {
    const shown = this.txs.filter((t) => !t.hidden).sort((a, b) => b.slot - a.slot);
    const cut = until ? shown.findIndex((t) => t.signature === until) : -1;
    return (cut >= 0 ? shown.slice(0, cut) : shown).map(({ signature, slot, err }) => ({ signature, slot, err }));
  }
  async transaction(sig: string) {
    this.fetches.push(sig);
    const t = this.txs.find((x) => x.signature === sig)!;
    if (t.unfetchable) return null;
    return { succeeded: t.err === null, feePayer: t.payer ?? W };
  }
}

/** Runs passes like the indexer: remembers what it handled and keeps the bookmark. */
class Scanner {
  bookmark: string | undefined;
  handled = new Set<string>();
  reported: string[] = [];
  chain: FakeChain;
  constructor(chain: FakeChain) {
    this.chain = chain;
  }
  async pass(finalizedSlot: number, spansSlot = 1000) {
    const view: ScanView = {
      blessedAtSlot: 10, spansSlot, finalizedSlot,
      windowFor: (slot) => (slot > 100 && slot < 200 ? 0 : slot > 210 && slot < 300 ? 1 : null),
      known: (s) => this.handled.has(s),
    };
    const r = await scanWallet(this.chain, W, this.bookmark, view);
    r.candidates.forEach((c) => { this.reported.push(c.signature); this.handled.add(c.signature); });
    r.ruledOut.forEach((x) => this.handled.add(x.signature));
    if (r.bookmark) this.bookmark = r.bookmark;
    return r;
  }
}

describe("indexer wallet scan (5f-ii-a follow-up)", () => {
  it("a transaction the chain lists late is still reported", async () => {
    const chain = new FakeChain();
    chain.txs.push({ signature: "A", slot: 140, err: null, hidden: true }, { signature: "B", slot: 150, err: null });
    const s = new Scanner(chain);
    // Pass 1: only B is listed. (The old rule set the bookmark to B here and never saw A.)
    await s.pass(120);
    assert.deepEqual(s.reported, ["B"]);
    assert.isUndefined(s.bookmark, "B isn't finalized: the bookmark stays put");
    // Pass 2: A shows up late; it's reported, and B isn't fetched again.
    chain.txs[0].hidden = false;
    chain.fetches = [];
    await s.pass(130);
    assert.deepEqual(s.reported, ["B", "A"]);
    assert.deepEqual(chain.fetches, ["A"]);
    // Pass 3: both finalized - the bookmark moves to B, and nothing is fetched again.
    chain.fetches = [];
    await s.pass(160);
    assert.equal(s.bookmark, "B");
    assert.deepEqual(chain.fetches, []);
    const later = await s.pass(170);
    assert.equal(later.fetched, 0);
  });

  it("the bookmark never moves past a transaction it couldn't fetch yet", async () => {
    const chain = new FakeChain();
    chain.txs.push({ signature: "C", slot: 220, err: null, unfetchable: true }, { signature: "D", slot: 230, err: null });
    const s = new Scanner(chain);
    await s.pass(250); // both finalized, but C can't be fetched yet
    assert.deepEqual(s.reported, ["D"]);
    assert.isUndefined(s.bookmark);
    chain.txs[0].unfetchable = false;
    await s.pass(260);
    assert.deepEqual(s.reported, ["D", "C"]);
    assert.equal(s.bookmark, "D");
  });

  it("keeps the protocol's rules: succeeded, paid by the wallet, after the blessing, inside a window", async () => {
    const chain = new FakeChain();
    chain.txs.push(
      { signature: "before-blessing", slot: 5, err: null },
      { signature: "failed", slot: 120, err: { InstructionError: [0, "Custom"] } },
      { signature: "someone-else-paid", slot: 130, err: null, payer: "keeper1" },
      { signature: "between-windows", slot: 205, err: null },
      { signature: "ok", slot: 250, err: null },
      { signature: "too-new", slot: 400, err: null }
    );
    const s = new Scanner(chain);
    await s.pass(260, 350); // our view of the windows is from slot 350
    assert.deepEqual(s.reported, ["ok"]);
    assert.equal(s.bookmark, "ok", "the bookmark stops before the transaction newer than our view");
    await s.pass(500, 500);
    assert.deepEqual(s.reported, ["ok"], "slot 400 is in no window");
    assert.equal(s.bookmark, "too-new");
  });

  it("49A: a wallet's first 50 in a window are reported, oldest first; the rest aren't even fetched", async () => {
    const chain = new FakeChain();
    // 60 in window 0 (slots 101-160), listed newest first; 3 in window 1; one of the first 50 failed.
    for (let k = 0; k < 60; k++) chain.txs.push({ signature: `w0-${k}`, slot: 101 + k, err: k === 5 ? "failed" : null });
    for (let k = 0; k < 3; k++) chain.txs.push({ signature: `w1-${k}`, slot: 220 + k, err: null });
    const reported: string[] = [];
    let counted = 0;
    const view: ScanView = {
      blessedAtSlot: 10, spansSlot: 1000, finalizedSlot: 50,
      windowFor: (slot) => (slot > 100 && slot < 200 ? 0 : slot > 210 && slot < 300 ? 1 : null),
      known: () => false, cap: 50, reportedIn: (w) => (w === 0 ? counted : 0),
    };
    const r = await scanWallet(chain, W, undefined, view);
    r.candidates.forEach((c) => reported.push(c.signature));
    const w0 = r.candidates.filter((c) => c.window === 0);
    assert.equal(w0.length, 50, "50 succeeded ones from window 0");
    assert.deepEqual(w0.map((c) => c.slot), [...Array(51).keys()].map((k) => 101 + k).filter((x) => x !== 106), "the oldest 50, skipping the failed one");
    assert.equal(r.candidates.filter((c) => c.window === 1).length, 3, "another window has its own 50");
    assert.equal(r.overCap, 9, "the 9 after them are past the cap");
    assert.isFalse(chain.fetches.some((f) => ["w0-51", "w0-55", "w0-59"].includes(f)), "past the cap: never fetched");
    // A later pass that already has 48 reported for window 0 takes only 2 more.
    counted = 48;
    const again = await scanWallet(chain, W, undefined, view);
    assert.equal(again.candidates.filter((c) => c.window === 0).length, 2);
    // Without a cap (an older caller, or the test switch): all of them.
    const all = await scanWallet(chain, W, undefined, { ...view, cap: undefined });
    assert.equal(all.candidates.filter((c) => c.window === 0).length, 59);
  });

  it("66: in a tally window, the rest of the last counted slot is still fetched (ties go by signature)", async () => {
    const chain = new FakeChain();
    // 48 in slots 101-148, then 5 in slot 150 and 2 in slot 151.
    for (let k = 0; k < 48; k++) chain.txs.push({ signature: `a-${k}`, slot: 101 + k, err: null });
    for (let k = 0; k < 5; k++) chain.txs.push({ signature: `t-${k}`, slot: 150, err: null });
    for (let k = 0; k < 2; k++) chain.txs.push({ signature: `z-${k}`, slot: 151, err: null });
    const view: ScanView = {
      blessedAtSlot: 10, spansSlot: 1000, finalizedSlot: 50,
      windowFor: (slot) => (slot > 100 && slot < 200 ? 0 : null),
      known: () => false, cap: 50, reportedIn: () => 0,
    };
    const plain = await scanWallet(chain, W, undefined, view);
    assert.equal(plain.candidates.length, 50, "a per-transaction window: the cap as before");
    const tied = await scanWallet(chain, W, undefined, { ...view, tiesAtCap: () => true, lastReportedSlot: () => -1 });
    assert.equal(tied.candidates.length, 53, "a tally window: every one in slot 150 too, so the first 50 can be taken by signature");
    assert.isFalse(tied.candidates.some((c) => c.slot === 151), "nothing after the last counted slot");
  });
});
