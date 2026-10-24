// What an indexer signs and how a keeper judges it (daemons/src/reports.ts, conduct.ts;
// decisions 13K-13M, 15A-15D). No chain: the programs' own unit checks hold the same
// figures (ziran-mining indexer_conduct.rs, ziran-indexer lib.rs), tests/ziran-mining.ts runs
// the instructions on one, and the main end-to-end check runs a lying indexer for real.

import { Keypair, PublicKey } from "@solana/web3.js";
import { assert } from "chai";
import * as anchor from "@coral-xyz/anchor";
import { BlockView, SPAN_SLOTS, TwoLooks, Verdict, judge } from "../daemons/src/conduct";
import {
  ANSWER_MAX_AGE_SECS, SignedReport, checkAnswer, healthIsFrom, healthMessage, reportMessage, reportSignedBy, signAnswer, signReport, signWith, signatureBytes, signedBy,
} from "../daemons/src/reports";
import { payPresence, presentIn } from "../daemons/src/timing";

const b58 = (bytes: Uint8Array) => anchor.utils.bytes.bs58.encode(Buffer.from(bytes));

describe("indexers' signed reports, and how a keeper judges them (13K-13M, 15A-15D)", () => {
  const indexer = Keypair.generate();
  const me = indexer.publicKey.toBase58();
  const wallet = Keypair.generate().publicKey.toBase58();
  const now = 1_800_000_000;
  const some = (n: number, window = 5, opened = 1_000): SignedReport[] => Array.from({ length: n }, (_, i) => {
    const r = { wallet, signature: b58(Keypair.generate().secretKey), slot: opened + 10 + i };
    return { ...r, found_at: now, sig: signReport(indexer, window, opened, r) };
  });

  it("a report's bytes are exactly the ones the program rebuilds", () => {
    // The same report as ziran-mining's unit check `the_report_an_indexer_signs`.
    const m = reportMessage(273, 59_710_000, { wallet: new PublicKey(Buffer.alloc(32, 7)).toBase58(), signature: b58(Buffer.alloc(64, 9)), slot: 59_710_509 });
    // 54I: the first bytes became 24 ("ZIRAN ..." instead of the old "TAO ..."), so 144 in all.
    assert.equal(m.length, 144);
    assert.equal(m.subarray(0, 24).toString(), "ZIRAN indexer report v1\n");
    assert.equal(m.readBigUInt64LE(24), BigInt(273));
    assert.equal(m.readBigUInt64LE(32), BigInt(59_710_000));
    assert.deepEqual(m.subarray(40, 72), Buffer.alloc(32, 7));
    assert.deepEqual(m.subarray(72, 136), Buffer.alloc(64, 9));
    assert.equal(m.readBigUInt64LE(136), BigInt(59_710_509));
    // A transaction signature is 64 bytes; anything else isn't one.
    assert.equal(signatureBytes(b58(Buffer.alloc(64, 9)))!.length, 64);
    assert.deepEqual(signatureBytes(b58(Buffer.concat([Buffer.alloc(3, 0), Buffer.alloc(61, 5)]))), Buffer.concat([Buffer.alloc(3, 0), Buffer.alloc(61, 5)]), "leading zero bytes are kept");
    for (const bad of ["", "abc", b58(Buffer.alloc(32, 1)), "0OIl", b58(Buffer.alloc(65, 1))]) assert.isNull(signatureBytes(bad), bad);
  });

  it("signing: the indexer's own key, and nobody else's", () => {
    const message = Buffer.from("anything");
    const sig = signWith(indexer, message);
    assert.equal(sig.length, 64);
    assert.isTrue(signedBy(me, message, sig));
    assert.isFalse(signedBy(Keypair.generate().publicKey.toBase58(), message, sig), "another key");
    assert.isFalse(signedBy(me, Buffer.from("anything else"), sig), "another message");
    assert.isFalse(signedBy(me, message, Buffer.alloc(64)), "no signature");
    assert.isFalse(signedBy("not a key", message, sig));
    assert.isFalse(signedBy(me, message, sig.subarray(0, 63)));
    // A report's own signature holds for that report in that window, as that window opened.
    const [r] = some(1);
    assert.isTrue(reportSignedBy(me, 5, 1_000, r));
    assert.isFalse(reportSignedBy(me, 6, 1_000, r), "another window");
    assert.isFalse(reportSignedBy(me, 5, 1_001, r), "the window as another chain has it");
    assert.isFalse(reportSignedBy(me, 5, 1_000, { ...r, slot: r.slot + 1 }), "another slot");
    assert.isFalse(reportSignedBy(Keypair.generate().publicKey.toBase58(), 5, 1_000, r));
  });

  it("an answer that isn't properly signed is no answer (15A)", () => {
    const facts = some(3);
    const good = signAnswer(indexer, 5, 1_000, now, facts);
    const read = checkAnswer(JSON.parse(JSON.stringify(good)), me, 5, now);
    assert.isTrue(read.ok);
    if (read.ok) { assert.equal(read.facts.length, 3); assert.equal(read.openedAtSlot, 1_000); }
    // An empty answer is signed too: the keeper knows it reached the real indexer.
    assert.isTrue(checkAnswer(signAnswer(indexer, 5, 1_000, now, []), me, 5, now).ok);
    assert.isTrue(checkAnswer(signAnswer(indexer, 9, 0, now, []), me, 9, now).ok, "a window it doesn't know yet");

    const why = (answer: any, signing = me, window = 5, at = now) => { const c = checkAnswer(answer, signing, window, at); return c.ok ? "ACCEPTED" : c.why; };
    // The old, unsigned way: a bare list.
    assert.match(why(facts.map(({ sig, ...r }) => r)), /isn't signed/);
    assert.match(why(null), /isn't signed/);
    assert.match(why({ ...good, sig: undefined }), /isn't signed/);
    // Signed by another key - or claiming to be this indexer with another's signature.
    const impostor = Keypair.generate();
    assert.match(why(signAnswer(impostor, 5, 1_000, now, [])), /another key/);
    assert.match(why({ ...signAnswer(impostor, 5, 1_000, now, []), by: me }), /signature isn't its own/);
    // Anything changed after signing: a report added, dropped or altered; the window; the time.
    assert.match(why({ ...good, facts: [...facts, ...some(1)] }), /signature isn't its own/);
    assert.match(why({ ...good, facts: facts.slice(1) }), /signature isn't its own/);
    assert.match(why({ ...good, facts: [{ ...facts[0], slot: facts[0].slot + 1 }, ...facts.slice(1)] }), /signature isn't its own/);
    assert.match(why({ ...good, openedAtSlot: 1_001 }), /signature isn't its own/);
    assert.match(why({ ...good, at: now + 1 }), /signature isn't its own/);
    assert.match(why(good, me, 6), /another window/);
    // An old answer played back, or one from a clock far ahead.
    assert.match(why(good, me, 5, now + ANSWER_MAX_AGE_SECS + 1), /dated/);
    assert.match(why(good, me, 5, now - ANSWER_MAX_AGE_SECS - 1), /dated/);
    assert.equal(why(good, me, 5, now + ANSWER_MAX_AGE_SECS), "ACCEPTED");
    // Reports that aren't reports.
    for (const bad of [{ wallet, signature: "nonsense", slot: 1, sig: "x" }, { wallet: "nonsense", signature: facts[0].signature, slot: 1, sig: "x" }, { wallet, signature: facts[0].signature, slot: -1, sig: "x" }, { wallet, signature: facts[0].signature, slot: 1 }, "text", null]) {
      assert.match(why({ ...good, facts: [bad] }), /malformed/);
    }
    // /health: signed the same way.
    const health = (k: Keypair, at: number) => ({ signing: k.publicKey.toBase58(), at, sig: signWith(k, healthMessage(k.publicKey.toBase58(), at)).toString("base64") });
    assert.isTrue(healthIsFrom(health(indexer, now), me, now));
    assert.isFalse(healthIsFrom({ ...health(impostor, now), signing: me }, me, now), "something else answering in its name");
    assert.isFalse(healthIsFrom({ signing: me }, me, now), "unsigned");
    assert.isFalse(healthIsFrom(health(indexer, now - ANSWER_MAX_AGE_SECS - 1), me, now), "played back");
    assert.isFalse(healthIsFrom([], me, now));
  });

  it("judging a report: an invention only when the chain shows it; never from a node that can't tell (15B, 15D)", async () => {
    const sig = b58(Keypair.generate().secretKey);
    const report = { wallet, signature: sig, slot: 500 };
    const chain = (o: { final?: number; blocks?: number[]; sigs?: string[] | null; payer?: string | null }): BlockView => ({
      finalizedSlot: async () => o.final ?? 1_000,
      blocks: async (from, to) => (o.blocks ?? []).filter((b) => b >= from && b <= to),
      signaturesIn: async () => (o.sigs === undefined ? [sig] : o.sigs),
      feePayer: async () => (o.payer === undefined ? wallet : o.payer),
    });
    const around = [498, 499, 500, 501, 502];
    const v = async (o: Parameters<typeof chain>[0], r = report) => { const x = await judge(chain(o), r); return x.verdict === "true" ? "true" : `${x.verdict}: ${x.why}`; };
    assert.equal(await v({ blocks: around }), "true");
    // Inventions: nothing at that slot; not in that block; another wallet paid.
    assert.match(await v({ blocks: [498, 499, 501, 502] }), /^invented: no block was made at slot 500/);
    assert.match(await v({ blocks: around, sigs: ["other"] }), /^invented: the block at slot 500 doesn't hold that transaction/);
    assert.match(await v({ blocks: around, payer: Keypair.generate().publicKey.toBase58() }), /^invented: another wallet paid/);
    // Can't tell - and so no accusation: not final yet; the node doesn't hold that stretch
    // (nothing below, nothing above, or nothing at all); the block or the transaction unreadable.
    assert.match(await v({ final: 499, blocks: around }), /^unsure: that slot isn't final/);
    assert.match(await v({ blocks: [] }), /^unsure: this node doesn't hold that stretch/);
    assert.match(await v({ blocks: [501, 502] }), /^unsure: this node doesn't hold that stretch/);
    assert.match(await v({ blocks: [498, 499] }), /^unsure: this node doesn't hold that stretch/);
    assert.match(await v({ blocks: [500 - SPAN_SLOTS - 1, 500 + SPAN_SLOTS + 1] }), /^unsure/, "blocks too far off prove nothing");
    assert.match(await v({ blocks: around, sigs: null }), /^unsure: the block at that slot couldn't be read/);
    assert.match(await v({ blocks: around, payer: null }), /^unsure: the transaction couldn't be read/);
    // The block itself is enough to believe the stretch is held.
    assert.equal(await v({ blocks: [500] }), "true");
    // A slot far in the future is never "final yet": it waits, and is never called false.
    assert.match(await v({ blocks: around }, { ...report, slot: 5_000_000 }), /^unsure/);
  });

  it("two looks, a while apart, before anything is called false (15D)", () => {
    const looks = new TwoLooks(60);
    const invented: Verdict = { verdict: "invented", why: "x" };
    const t0 = 1_000_000;
    assert.isFalse(looks.confirmed("a", invented, t0), "one look is never enough");
    assert.isFalse(looks.confirmed("a", invented, t0 + 59_000), "too soon");
    assert.isTrue(looks.confirmed("a", invented, t0 + 60_000));
    // A look that can't tell doesn't count for or against; a look that finds it true clears it.
    assert.isFalse(looks.confirmed("b", invented, t0));
    assert.isFalse(looks.confirmed("b", { verdict: "unsure", why: "y" }, t0 + 90_000));
    assert.isTrue(looks.confirmed("b", invented, t0 + 91_000));
    assert.isFalse(looks.confirmed("c", invented, t0));
    assert.isFalse(looks.confirmed("c", { verdict: "true" }, t0 + 30_000));
    assert.isFalse(looks.confirmed("c", invented, t0 + 90_000), "it starts again from here");
    assert.isTrue(looks.confirmed("c", invented, t0 + 150_000));
    looks.forget("a"); looks.forget("b"); looks.forget("c");
    assert.equal(looks.size, 0);
  });

  it("present for pay: a heartbeat AND reached by the keepers - the program's own figures (13M)", () => {
    const b = (n: number) => BigInt(n);
    // The same cases as ziran-indexer's unit check.
    assert.deepEqual(payPresence(b(0b1111), 10, b(0b10101), 10), { bits: b(0b0101), last: 10 });
    assert.deepEqual(payPresence(b(0b1111), 10, b(0b111), 12), { bits: b(0b0100), last: 12 });
    assert.deepEqual(payPresence(b(0b111), 12, b(0b11), 10), { bits: b(0b100), last: 12 });
    const all = (BigInt(1) << BigInt(64)) - BigInt(1);
    assert.equal(payPresence(all, 100, b(0), 40).bits, b(0), "never reached: never present");
    assert.equal(payPresence(all, 100, all, 100).bits, all);
    assert.equal(payPresence(all, 200, all, 100).bits, b(0), "records too far apart share no period");
    assert.isTrue(presentIn(b(0b101), 10, 10));
    assert.isFalse(presentIn(b(0b101), 10, 9));
    assert.isTrue(presentIn(b(0b101), 10, 8));
    assert.isFalse(presentIn(b(0b101), 10, 11), "a period after its newest");
    assert.isFalse(presentIn(all, 100, 30), "a period too old to be on record");
  });
});
