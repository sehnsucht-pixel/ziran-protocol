// 126F and 126G (130A-130E): tickets solved and not yet sent are kept in the browser, one
// draw's at a time, and the Mint page says what they're waiting for.
import { assert } from "chai";
import { type Store } from "../app/src/proofstore";
import { KEEP_TICKETS, forgetTickets, heldLine, keepTickets, keptTickets, nonceOf, sendBy, ticketKey } from "../app/src/ticketstore";
import { TabWatch } from "../app/src/othertab";

function memStore(): Store & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: (k) => { data.delete(k); } };
}
const t = (i: number, w = 3, d = 2) => ({ w, d, nonce: Uint8Array.from([i, 0, 0, 0, 0, 0, 0, i]), digest: Uint8Array.from({ length: 16 }, (_, j) => (i + j) & 255), bits: 9 });
const K = "k";

describe("unsent tickets kept in the browser (126G, 130B-130E)", () => {
  it("a ticket kept comes back whole - draw, nonce, digest, bits", () => {
    const s = memStore();
    keepTickets(s, K, 20, [t(1), t(2)]);
    const back = keptTickets(s, K, 20);
    assert.lengthOf(back, 2);
    assert.deepEqual([...back[0].nonce], [...t(1).nonce]);
    assert.deepEqual([...back[1].digest], [...t(2).digest]);
    assert.deepEqual({ w: back[0].w, d: back[0].d, bits: back[0].bits }, { w: 3, d: 2, bits: 9 });
  });

  it("tabs add to what's there, each ticket once", () => {
    const s = memStore();
    keepTickets(s, K, 20, [t(1)]);
    keepTickets(s, K, 20, [t(1), t(2)]); // another tab, one the same
    assert.deepEqual(keptTickets(s, K, 20).map(nonceOf), [nonceOf(t(1)), nonceOf(t(2))]);
  });

  it("only one draw's are kept: a new draw replaces the old, and asking for it clears the old", () => {
    const s = memStore();
    keepTickets(s, K, 20, [t(1)]);
    keepTickets(s, K, 21, [t(2, 3, 3)]);
    assert.deepEqual(keptTickets(s, K, 21).map(nonceOf), [nonceOf(t(2))]);
    assert.lengthOf(keptTickets(s, K, 22), 0);
    assert.isFalse(s.data.has(K), "nothing left behind");
  });

  it("sent ones are taken out by nonce; the last out leaves nothing behind", () => {
    const s = memStore();
    keepTickets(s, K, 20, [t(1), t(2), t(3)]);
    forgetTickets(s, K, [nonceOf(t(2))]);
    assert.deepEqual(keptTickets(s, K, 20).map(nonceOf), [nonceOf(t(1)), nonceOf(t(3))]);
    forgetTickets(s, K, [nonceOf(t(1)), nonceOf(t(3))]);
    assert.isFalse(s.data.has(K));
  });

  it("damaged or edited storage is ignored, not trusted", () => {
    const s = memStore();
    s.setItem(K, "not json");
    assert.lengthOf(keptTickets(s, K, 20), 0);
    s.setItem(K, JSON.stringify({ draw: 20, t: [{ w: 3, d: 2, n: "zz", g: "00", b: 9 }, { w: 3, d: 2, n: "0102030405060708", g: "00".repeat(16), b: 9 }] }));
    assert.lengthOf(keptTickets(s, K, 20), 1, "only the well-formed one");
  });

  it("at most KEEP_TICKETS", () => {
    const s = memStore();
    keepTickets(s, K, 20, Array.from({ length: KEEP_TICKETS + 20 }, (_, i) => ({ ...t(0), nonce: Uint8Array.from([i & 255, i >> 8, 1, 1, 1, 1, 1, 1]) })));
    assert.lengthOf(keptTickets(s, K, 20), KEEP_TICKETS);
  });

  it("storage off or full: nothing breaks", () => {
    const broken: Store = { getItem: () => { throw new Error("off"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("off"); } };
    keepTickets(broken, K, 20, [t(1)]);
    forgetTickets(broken, K, ["x"]);
    assert.lengthOf(keptTickets(broken, K, 20), 0);
  });

  it("a fresh chain is a new key, per wallet", () => {
    const z = (id: string, start: number) => ({ program: { programId: { toBase58: () => id } }, timing: { start } });
    assert.notEqual(ticketKey(z("P", 1), "W"), ticketKey(z("P", 2), "W"));
    assert.notEqual(ticketKey(z("P", 1), "W"), ticketKey(z("P", 1), "V"));
    assert.match(ticketKey(z("P", 1), "W"), /^ziran\.tickets\./);
  });
});

describe("what the held tickets wait for (126F, 130A)", () => {
  it("the earlier of a third of the draw after the first and 90 s before the draw ends, on this device's clock", () => {
    // first solved at 1,000,000 ms; a 10-minute wait; the draw ends at chain second 2,000; 90 s flush; chain 5 s ahead.
    assert.equal(sendBy(1_000_000, 600_000, 2_000, 90, 5_000), 1_600_000);
    assert.equal(sendBy(1_500_000, 600_000, 2_000, 90, 5_000), (2_000 - 90) * 1000 - 5_000);
  });

  it("the line says how many, and when; at the batch size it's next; while the wallet asks, it says so", () => {
    const time = (ms: number) => `T${ms}`;
    assert.isNull(heldLine(0, null, false, 8, time));
    assert.equal(heldLine(1, 42, false, 8, time), "1 ticket solved, waiting to send: at 8, or by T42, whichever comes first.");
    assert.equal(heldLine(5, 42, false, 8, time), "5 tickets solved, waiting to send: at 8, or by T42, whichever comes first.");
    assert.equal(heldLine(8, 42, false, 8, time), "8 tickets solved, waiting to send - asking your wallet next.");
    assert.equal(heldLine(3, null, true, 8, time), "Sending your tickets - approve in your wallet if it's asking.");
  });
});

describe("tabs making tickets are watched apart from tabs mining (130E)", () => {
  it("each kind listens on its own channel", () => {
    const opened: string[] = [];
    const Real = (globalThis as any).BroadcastChannel;
    (globalThis as any).BroadcastChannel = class { constructor(name: string) { opened.push(name); } postMessage() {} close() {} onmessage: any };
    try {
      const a = new TabWatch("W", () => {});
      const b = new TabWatch("W", () => {}, undefined, "ziran.tickets");
      a.stop(); b.stop();
    } finally {
      (globalThis as any).BroadcastChannel = Real;
    }
    assert.deepEqual(opened, ["ziran.mining", "ziran.tickets"]);
  });
});

describe("signing with the wallet's account as it is now (131A)", () => {
  it("finds the wallet's current object for the address, not the one kept from connecting", async () => {
    const { accountNow } = await import("../app/src/asking");
    const old = { address: "A", label: "from connect" };
    const now = [{ address: "B" }, { address: "A", label: "after a refresh" }];
    const got = accountNow(now, old.address);
    assert.strictEqual(got, now[1], "the wallet's own object");
    assert.notStrictEqual(got as unknown, old);
    assert.isNull(accountNow(now, "C"), "no longer shared: nothing to sign with");
  });
});
