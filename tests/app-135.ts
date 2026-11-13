// 126J, the trim (135A-135D): a batch's transactions confirm together, one status call a
// round for all of them, instead of each asking on its own.
import { assert } from "chai";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { Ziran, setConfirmEvery, type Signer } from "../client/src";
import { knownOrRead } from "../client/src/chores";
import * as scan from "../app/src/ticketscan";

setConfirmEvery(1);

describe("a batch confirmed together (135A)", () => {
  /** A stand-in chain: transactions land after `landsAfter` status rounds (Infinity: never);
   *  `fails` lists sends (by order) that fail on chain. */
  function chain(opts: { landsAfter?: number[]; fails?: number[]; heightAfter?: (round: number) => number } = {}) {
    const c = {
      sent: 0, statusCalls: 0, heightCalls: 0, round: 0,
      async getLatestBlockhash() { return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1_150 }; },
      async getBlockHeight() { c.heightCalls++; return opts.heightAfter ? opts.heightAfter(c.round) : 1_000; },
      async sendRawTransaction() { c.sent++; return `sig${c.sent}`; },
      async getSignatureStatuses(sigs: string[]) {
        c.statusCalls++;
        c.round++;
        return {
          value: sigs.map((s) => {
            const i = Number(s.slice(3)) - 1;
            if ((opts.landsAfter?.[i] ?? 1) > c.round) return null;
            return { confirmationStatus: "confirmed", err: opts.fails?.includes(i) ? { InstructionError: [2, { Custom: 6012 }] } : null };
          }),
        };
      },
      async confirmTransaction() { throw new Error("each transaction confirming on its own - the old way"); },
    };
    return c;
  }
  function wallet(): Signer {
    const k = Keypair.generate();
    return { publicKey: k.publicKey, kind: "wallet", async signAll(txs: Transaction[]) { for (const t of txs) t.partialSign(k); return txs; } };
  }
  const zOn = (c: unknown) => Object.assign(Object.create(Ziran.prototype), { program: { provider: { connection: c } } }) as Ziran;
  const items = (to: PublicKey, n: number) => Array.from({ length: n }, (_, i) => ({ ixs: [SystemProgram.transfer({ fromPubkey: to, toPubkey: to, lamports: i + 1 })] }));

  it("eight landing at once: one status call and one height check for all eight, not eight each", async () => {
    const c = chain();
    const w = wallet();
    const r = await zOn(c).sendBatch(w, items(w.publicKey, 8));
    assert.deepEqual(r.map((x) => x.ok), Array(8).fill(true));
    assert.equal(c.statusCalls, 1);
    assert.isAtMost(c.heightCalls, 2, "the stale check before sending, and none after when all landed");
  });

  it("landing over several rounds: a call a round, asking only for those still out", async () => {
    const c = chain({ landsAfter: [1, 1, 2, 3] });
    const w = wallet();
    const r = await zOn(c).sendBatch(w, items(w.publicKey, 4));
    assert.deepEqual(r.map((x) => x.ok), [true, true, true, true]);
    assert.equal(c.statusCalls, 3);
  });

  it("one failing on chain says why; the others still count", async () => {
    const c = chain({ fails: [1] });
    const w = wallet();
    const r = await zOn(c).sendBatch(w, items(w.publicKey, 3));
    assert.deepEqual(r.map((x) => x.ok), [true, false, true]);
    assert.include(String((r[1] as any).error.message), "6012");
  });

  it("one never seen, its block passed: expired, the rest kept", async () => {
    const c = chain({ landsAfter: [1, Infinity], heightAfter: (round) => (round >= 2 ? 1_151 : 1_000) });
    const w = wallet();
    const r = await zOn(c).sendBatch(w, items(w.publicKey, 2));
    assert.deepEqual(r.map((x) => x.ok), [true, false]);
    assert.include(String((r[1] as any).error.message), "expired");
  });

  it("a node that stops answering doesn't keep it waiting for ever", async () => {
    const c = chain();
    (c as any).getSignatureStatuses = async () => { throw new Error("node down"); };
    const w = wallet();
    const r = await zOn(c).sendBatch(w, items(w.publicKey, 2));
    assert.deepEqual(r.map((x) => x.ok), [false, false]);
    assert.include(String((r[0] as any).error.message), "in time");
  });
});

describe("your tickets scanned when a draw ends, not after every send (135B)", () => {
  const sent = (key: string, end: number) => ({ key, w: 3, d: 1, end });

  it("a send alone doesn't make a scan due; its draw ending does, and so does the 10-minute backstop", () => {
    const now = 1_000_000;
    assert.isFalse(scan.scanDue(false, now - 1_000, now, [sent("a", 500)], 400), "draw still running");
    assert.isTrue(scan.scanDue(false, now - 1_000, now, [sent("a", 500)], 500 + scan.AFTER_DRAW_SECS), "its draw ended");
    assert.isTrue(scan.scanDue(false, now - scan.BACKSTOP_MS - 1, now, [], 0), "the backstop");
    assert.isTrue(scan.scanDue(true, now, now, [], 0), "a mint or refund of ours");
  });

  it("after a scan: found ones and ended draws drop out; the rest stay to show", () => {
    const list = [sent("a", 500), sent("b", 500), sent("c", 900)];
    assert.deepEqual(scan.stillPending(list, new Set(["a"]), 400).map((s) => s.key), ["b", "c"]);
    assert.deepEqual(scan.stillPending(list, new Set(["a"]), 600).map((s) => s.key), ["c"]);
  });

  it("sent tickets not yet scanned show as waiting, without a number", () => {
    const shown = scan.pendingTickets([sent("a", 500), sent("b", 500)], new Set(["a"]));
    assert.deepEqual(shown, [{ key: "b", window: 3, draw: 1, number: -1, of: null, slots: null, state: "waiting" }]);
  });
});

describe("the chore runner trusts the view's 'not open' (135C)", () => {
  it("reads the chain only for what the view hasn't read", async () => {
    let reads = 0;
    const read = async () => { reads++; return { seed: new Uint8Array(), difficulty: 9 }; };
    assert.isNull(await knownOrRead(null, read));
    assert.equal(reads, 0, "the view said not open: no read");
    assert.deepEqual(await knownOrRead({ seed: new Uint8Array(), difficulty: 8 }, read), { seed: new Uint8Array(), difficulty: 8 });
    assert.equal(reads, 0);
    await knownOrRead(undefined, read);
    assert.equal(reads, 1, "not read by the view: read once");
  });
});
