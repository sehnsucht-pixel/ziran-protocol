// 172A-172E: one tab's lock always given back; refunds several to a transaction and never
// twice; a browser with a mining key waits to learn it's the wallet's before asking the wallet.
import { assert } from "chai";
import * as fs from "fs";
import { holdTab, type Locks } from "../app/src/onetab";
import { REFUNDS_A_PASS, REFUNDS_PER_TX, RefundBook, WALLET_REFUNDS_A_PASS, alreadyBack } from "../app/src/refundbook";

const read = (p: string) => fs.readFileSync(p, "utf8");
const soon = () => new Promise((r) => setTimeout(r, 2));

/** A browser's locks: one holder a name, the rest in line; `slow` delays telling the holder. */
function browser(slow = 0) {
  const line: { fn: () => any; signal?: AbortSignal; no: (e: any) => void; ok: () => void }[] = [];
  let held = false;
  const next = async () => {
    if (held) return;
    const x = line.shift();
    if (!x) return;
    held = true;
    if (slow) await new Promise((r) => setTimeout(r, slow));
    await x.fn();
    held = false; x.ok(); void next();
  };
  const locks: Locks = { request: (_n, o, fn) => new Promise<void>((ok, no) => {
    const x = { fn, signal: o.signal, ok, no };
    o.signal?.addEventListener("abort", () => { const i = line.indexOf(x); if (i >= 0) { line.splice(i, 1); no(new Error("aborted")); } });
    line.push(x); void next();
  }) };
  return { locks, held: () => held, waiting: () => line.length };
}

describe("172D: the lock between tabs", () => {
  it("one at a time; the next gets it when the first lets go", async () => {
    const b = browser(); const got: string[] = [];
    const one = holdTab("x", () => got.push("one"), b.locks), two = holdTab("x", () => got.push("two"), b.locks);
    await soon(); assert.deepEqual(got, ["one"]);
    one(); await soon(); assert.deepEqual(got, ["one", "two"]);
    two(); await soon(); assert.isFalse(b.held());
  });
  it("let go while it was still on its way: not kept, and the next one gets it", async () => {
    const b = browser(5); const got: string[] = [];
    const one = holdTab("x", () => got.push("one"), b.locks);
    one(); // before the browser has answered
    holdTab("x", () => got.push("two"), b.locks);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(got, ["two"], "the way it was before, nobody ever got it again");
  });
  it("let go while waiting in line: leaves the line; no locks in the browser: at once", async () => {
    const b = browser(); let two = false, now = false;
    const one = holdTab("x", () => {}, b.locks);
    await soon(); holdTab("x", () => { two = true; }, b.locks)(); await soon();
    assert.equal(b.waiting(), 0); one(); await soon(); assert.isFalse(two);
    holdTab("x", () => { now = true; }, undefined)(); assert.isTrue(now);
  });
  it("every lock in the site goes through it", () => {
    for (const f of fs.readdirSync("app/src").filter((x) => /\.tsx?$/.test(x) && x !== "onetab.ts")) assert.notMatch(read(`app/src/${f}`), /locks\??\.request\(/, f);
  });
});

describe("172B, 172C: refunds", () => {
  const k = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`), id = (x: string) => x;
  it("a key: five to a transaction, at most a pass's worth; a wallet: one each", () => {
    const b = new RefundBook();
    assert.deepEqual(b.next(k(12), id, true).map((g) => g.length), [5, 5, 2]);
    assert.equal(b.next(k(500), id, true).flat().length, REFUNDS_A_PASS);
    assert.isTrue(b.next(k(500), id, true).every((g) => g.length <= REFUNDS_PER_TX));
    assert.deepEqual(b.next(k(500), id, false).map((g) => g.length), Array(WALLET_REFUNDS_A_PASS).fill(1));
  });
  it("on their way or back: not asked for again, even if a node still shows them", () => {
    const b = new RefundBook();
    b.sent(k(5));
    assert.deepEqual(b.next(k(7), id, true), [["t5", "t6"]]);
    b.done(k(5));
    assert.deepEqual(b.next(k(7), id, true), [["t5", "t6"]]);
    assert.isFalse(b.open("t0")); assert.isTrue(b.open("t5"));
  });
  it("a refused five go again one at a time, so one bad ticket can't hold back four", () => {
    const b = new RefundBook();
    b.sent(k(5)); b.failed(k(5));
    assert.deepEqual(b.next(k(6), id, true), [["t5"], ["t0"], ["t1"], ["t2"], ["t3"], ["t4"]]);
  });
  it("'already back' is known in each form it comes in; other refusals aren't it", () => {
    assert.isTrue(alreadyBack(new Error('Transaction x failed ({"InstructionError":[1,{"Custom":3012}]})')));
    assert.isTrue(alreadyBack(new Error("custom program error: 0xbc4")));
    assert.isTrue(alreadyBack(Object.assign(new Error("Simulation failed"), { logs: ["Error Code: AccountNotInitialized"] })));
    assert.isFalse(alreadyBack(new Error('{"Custom":6018}')));
    assert.isFalse(alreadyBack(new Error("429 Too Many Requests")));
  });
});

describe("172E: whose signature, right after a reload", () => {
  it("nobody signs until it's known whether this browser's key is the wallet's", () => {
    assert.include(read("app/src/activity.tsx"), "(!wallet || mk.pending ? null : mk.signer ?? wallet)");
    assert.include(read("app/src/miningkey.tsx"), "named === undefined && !waited");
  });
});
