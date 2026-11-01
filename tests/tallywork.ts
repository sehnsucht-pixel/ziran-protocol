// Wallet tallies as the daemons check, sign and serve them (piece 3 of 66: 69A-69H).
// No chain needed: a made-up node stands in for the keeper's own.

import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import * as anchor from "@coral-xyz/anchor";
import { Keypair } from "@solana/web3.js";
import { Attempt, MAX_COUNTED, expectedHexAt, tallyOf } from "../daemons/src/tally";
import { TALLY_DOMAIN, TALLY_MESSAGE_LEN, checkTallies, signTallies, signTally, tallyMessage, tallySignedBy } from "../daemons/src/reports";
import { fitBatches, inFlight } from "../daemons/src/batch";
import { proofGrace, reportingDeadline, reportingGrace } from "../daemons/src/deadlines";
import { timingFor } from "../daemons/src/timing";
import { Opened, TallyChain, cachingChain, checkTally, chooseVersion, entryTruth, tallyFromList, unpackTally, wholeTallyTruth } from "../daemons/src/tallywork";

const b58 = (b: Buffer) => anchor.utils.bytes.bs58.encode(b);
const sig = (k: number) => { const s = Buffer.alloc(64); s[0] = k; s[1] = 0xab; s[63] = (k * 7) & 0xff; return s; };
const W = { openedAtSlot: 100, closedAtSlot: 200 };
const wallet = Keypair.generate().publicKey.toBase58();
const other = Keypair.generate().publicKey.toBase58();

/** A node that knows these transactions: each with its slot, whether it failed, who paid. */
function node(txs: { s: Buffer; slot: number; failed?: boolean; payer?: string; listed?: boolean }[], opened: string[] = []): TallyChain {
  return {
    listed: async (_w, after, before) => txs.filter((t) => t.listed !== false && t.slot > after && t.slot < before).map((t) => ({ signature: b58(t.s), slot: t.slot, failed: !!t.failed })),
    open: async (signature): Promise<Opened | null> => {
      opened.push(signature);
      const t = txs.find((x) => b58(x.s) === signature);
      return t ? { slot: t.slot, ok: !t.failed, feePayer: t.payer ?? wallet } : null;
    },
  };
}
const attempts = (ks: number[]): Attempt[] => ks.map((k) => ({ signature: sig(k), slot: 110 + k }));

describe("wallet tallies: what keepers check (66C, 69B)", () => {
  it("a true list holds up, with 3 of its entries opened at random", async () => {
    const xs = attempts([0, 1, 2, 3, 4, 5]);
    const opened: string[] = [];
    const v = await checkTally(node(xs.map((a) => ({ s: a.signature, slot: a.slot })), opened), wallet, W, 50, tallyOf(xs), 3);
    assert.deepEqual(v, { ok: true });
    assert.equal(opened.length, 3);
  });

  it("an entry the node doesn't list is false, and to blame", async () => {
    const xs = attempts([0, 1, 2]);
    const made = { signature: Buffer.alloc(64, 7), slot: 111 };
    const t = tallyOf([...xs, made]);
    const v = await checkTally(node(xs.map((a) => ({ s: a.signature, slot: a.slot }))), wallet, W, 50, t, 3);
    assert.equal(v.ok, false);
    assert.equal((v as any).bad, t.counted.findIndex((a) => a.signature.equals(made.signature)));
  });

  it("a failed entry, one at another slot, and one another wallet paid for are false", async () => {
    const xs = attempts([0, 1]);
    const failed = await checkTally(node([{ s: sig(0), slot: 110, failed: true }, { s: sig(1), slot: 111 }]), wallet, W, 50, tallyOf(xs), 3);
    assert.match((failed as any).why, /failed/);
    const moved = await checkTally(node([{ s: sig(0), slot: 112 }, { s: sig(1), slot: 111 }]), wallet, W, 50, tallyOf(xs), 3);
    assert.match((moved as any).why, /landed at slot 112/);
    const paid = await checkTally(node([{ s: sig(0), slot: 110, payer: other }, { s: sig(1), slot: 111 }]), wallet, W, 50, tallyOf(xs), 3);
    assert.match((paid as any).why, /another wallet paid/);
  });

  it("entries outside the window or before the blessing are refused before anything is read", async () => {
    const opened: string[] = [];
    const early = await checkTally(node([], opened), wallet, W, 50, tallyOf([{ signature: sig(0), slot: 100 }]), 3);
    assert.match((early as any).why, /outside the window/);
    const unblessed = await checkTally(node([], opened), wallet, W, 115, tallyOf(attempts([0, 1, 9])), 3);
    assert.match((unblessed as any).why, /before the wallet's blessing/);
    assert.equal(opened.length, 0);
  });

  it("at the cap, a skipped transaction the wallet paid for makes the list false (Claude's call)", async () => {
    const all = Array.from({ length: 52 }, (_, k) => ({ signature: sig(k), slot: 110 + Math.floor(k / 2) }));
    const chain = node(all.map((a) => ({ s: a.signature, slot: a.slot })));
    assert.deepEqual(await checkTally(chain, wallet, W, 50, tallyOf(all), 3), { ok: true });
    // Leave out an early one and take a later one instead: still 50, but not the first 50.
    const skipping = tallyOf(all.filter((_, k) => k !== 3));
    assert.equal(skipping.attempts, MAX_COUNTED);
    const v = await checkTally(chain, wallet, W, 50, skipping, 3);
    assert.match((v as any).why, /not the wallet's first 50/);
    // One the wallet didn't pay for may be skipped.
    const chain2 = node(all.map((a, k) => ({ s: a.signature, slot: a.slot, payer: k === 3 ? other : wallet })));
    assert.deepEqual(await checkTally(chain2, wallet, W, 50, skipping, 3), { ok: true });
  });

  it("69B: of two lists that both hold up, the longer; every entry they differ on is opened", async () => {
    const xs = attempts([0, 1, 2, 3, 4]);
    const opened: string[] = [];
    const chain = node(xs.map((a) => ({ s: a.signature, slot: a.slot })), opened);
    const short = tallyOf(xs.slice(0, 3)), long = tallyOf(xs);
    const r = await chooseVersion(chain, wallet, W, 50, [{ tally: short, from: ["a"], signed: [] }, { tally: long, from: ["b"], signed: [] }], () => 0.99);
    assert.equal(r.pick, 1);
    for (const k of [3, 4]) assert.include(opened, b58(sig(k)));
  });

  it("69B: a list with a made-up entry loses to the true one", async () => {
    const xs = attempts([0, 1, 2]);
    const chain = node(xs.map((a) => ({ s: a.signature, slot: a.slot })));
    const lie = tallyOf([...xs, { signature: Buffer.alloc(64, 9), slot: 115 }]);
    const r = await chooseVersion(chain, wallet, W, 50, [{ tally: lie, from: ["a"], signed: [] }, { tally: tallyOf(xs), from: ["b"], signed: [] }]);
    assert.equal(r.pick, 1);
    assert.equal(r.verdicts[0].ok, false);
  });

  it("a list must be the one its report signs", () => {
    const t = tallyOf(attempts([0, 1, 2]));
    const shape = { attempts: t.attempts, root: t.root.toString("hex"), firstSlot: t.firstSlot, lastSlot: t.lastSlot };
    const entries = t.counted.map((a): [string, number] => [b58(a.signature), a.slot]);
    assert.isNotNull(tallyFromList({ ...shape, entries }));
    assert.isNull(tallyFromList({ ...shape, entries: entries.slice(0, 2) }));
    assert.isNull(tallyFromList({ ...shape, entries: [entries[1], entries[0], entries[2]] }));
    assert.isNull(tallyFromList({ ...shape, root: "00".repeat(32), entries }));
  });

  it("69D: a whole tally with no list handed over is false - unless nobody answered at all", async () => {
    const t = tallyOf(attempts([0, 1]));
    const target = { wallet: Keypair.generate().publicKey, windowIndex: 4, attempts: t.attempts, root: t.root, firstSlot: t.firstSlot, lastSlot: t.lastSlot };
    assert.equal((await wholeTallyTruth(node([]), target, W, 50, [], 1)).verdict.ok, false);
    assert.equal((await wholeTallyTruth(node([]), target, W, 50, [], 0)).verdict.ok, null);
  });

  it("68A kind 1: one entry, looked up by itself", async () => {
    const chain = node([{ s: sig(0), slot: 110 }]);
    const pk = new (require("@solana/web3.js").PublicKey)(wallet);
    assert.equal((await entryTruth(chain, pk, sig(0), 110)).ok, true);
    assert.equal((await entryTruth(chain, pk, sig(5), 110)).ok, false);
    assert.equal((await entryTruth(chain, pk, sig(0), 111)).ok, false);
  });
});

describe("wallet tallies: what indexers sign (68D, 69A)", () => {
  const key = Keypair.generate();
  const t = tallyOf(attempts([0, 1, 2]));
  const view = { wallet, attempts: t.attempts, root: t.root.toString("hex"), firstSlot: t.firstSlot, lastSlot: t.lastSlot };

  it("the message is ziran-mining's tally_report_message: its own first line, then the report", () => {
    const m = tallyMessage(9, 77, view);
    assert.equal(m.length, TALLY_MESSAGE_LEN);
    assert.isTrue(m.subarray(0, TALLY_DOMAIN.length).equals(Buffer.from("ZIRAN indexer tally v1\n")));
    const o = TALLY_DOMAIN.length;
    assert.equal(Number(m.readBigUInt64LE(o)), 9);
    assert.equal(Number(m.readBigUInt64LE(o + 8)), 77);
    assert.equal(m.readUInt32LE(o + 48), 3);
    assert.isTrue(m.subarray(o + 52, o + 84).equals(t.root));
  });

  it("a signed tally checks out; a changed one doesn't; a signed answer is checked whole", () => {
    const signed = { ...view, entries: t.counted.map((a): [string, number] => [b58(a.signature), a.slot]), sig: signTally(key, 9, 77, view) };
    assert.isTrue(tallySignedBy(key.publicKey.toBase58(), 9, 77, signed));
    assert.isFalse(tallySignedBy(key.publicKey.toBase58(), 9, 77, { ...signed, attempts: 4 }));
    const now = Math.floor(Date.now() / 1000);
    const answer = signTallies(key, 9, 77, now, [signed]);
    assert.isTrue(checkTallies(answer, key.publicKey.toBase58(), 9, now).ok);
    assert.isFalse(checkTallies({ ...answer, tallies: [{ ...signed, attempts: 4 }] }, key.publicKey.toBase58(), 9, now).ok);
    assert.isFalse(checkTallies(answer, Keypair.generate().publicKey.toBase58(), 9, now).ok);
  });

  it("an accusation's packed report reads back (indexer_conduct.rs pack_tally)", () => {
    const b = Buffer.alloc(64);
    t.root.copy(b, 0);
    b.writeUInt32LE(3, 32);
    b.writeBigUInt64LE(BigInt(t.firstSlot), 36);
    b.writeBigUInt64LE(BigInt(t.lastSlot), 44);
    const u = unpackTally(b);
    assert.isTrue(u.root.equals(t.root));
    assert.deepEqual([u.attempts, u.firstSlot, u.lastSlot], [3, t.firstSlot, t.lastSlot]);
  });
});

describe("wallet tallies: the character table the keepers prove wins with (66D)", () => {
  it("agrees with ziran-mining's CHARACTER_HEX at every character", () => {
    const rs = fs.readFileSync(path.join(__dirname, "..", "programs", "ziran-mining", "src", "character_hex_table.rs"), "utf8");
    const start = rs.indexOf("= [") + 3;
    const body = rs.slice(start, rs.indexOf("];", start));
    const table = body.split(",").map((x) => x.replace(/\/\/.*$/gm, "").trim()).filter((x) => x.length).map((x) => Number(x));
    assert.equal(table.length, 5288);
    for (let i = 0; i < table.length; i++) assert.equal(expectedHexAt(i), table[i], `character ${i}`);
    assert.isNull(expectedHexAt(table.length));
  });
});

describe("wallet tallies: votes kept in flight (71A)", () => {
  it("runs at most the limit at once, every item once, results in order", async () => {
    let running = 0, most = 0;
    const ran: number[] = [];
    const out = await inFlight(Array.from({ length: 23 }, (_, k) => k), 4, async (x) => {
      running++; most = Math.max(most, running); ran.push(x);
      await new Promise((r) => setTimeout(r, 5 + (x % 3) * 5));
      running--;
      return x * 2;
    });
    assert.equal(most, 4);
    assert.deepEqual(ran.slice().sort((x, y) => x - y), Array.from({ length: 23 }, (_, k) => k));
    assert.deepEqual(out, Array.from({ length: 23 }, (_, k) => k * 2));
    assert.deepEqual(await inFlight([], 4, async () => 1), []);
  });
});

describe("batches whose instruction can't be encoded (found in piece 4)", () => {
  it("a group too big to encode is treated as too big, not as an error", async () => {
    const payer = Keypair.generate().publicKey;
    // Stand-in: building more than 3 throws, as Anchor's 1,000-byte encoder does for 4+ win proofs.
    const groups = await fitBatches([1, 2, 3, 4, 5, 6, 7], 12, payer, async (g) => {
      if (g.length > 3) throw new RangeError('The value of "offset" is out of range. It must be >= 0 and <= 999. Received 1000');
      return [new (require("@solana/web3.js").TransactionInstruction)({ programId: payer, keys: [], data: Buffer.alloc(10 * g.length) })];
    });
    assert.deepEqual(groups, [[1, 2, 3], [4, 5, 6], [7]]);
  });
});

describe("72G: keepers open a tally window's transactions ahead", () => {
  it("a transaction opened ahead isn't opened again when the list is checked", async () => {
    const xs = attempts([0, 1, 2, 3, 4, 5]);
    const opened: string[] = [];
    const chain = cachingChain(node(xs.map((a) => ({ s: a.signature, slot: a.slot })), opened));
    assert.equal(await chain.preOpen(xs.map((a) => b58(a.signature)), 2), 6);
    assert.equal(opened.length, 6);
    assert.deepEqual(await checkTally(chain, wallet, W, 50, tallyOf(xs), Infinity), { ok: true });
    assert.equal(opened.length, 6, "nothing opened twice");
    assert.equal(await chain.preOpen(xs.map((a) => b58(a.signature)), 2), 0);
  });
  it("'none' and 'not final' aren't remembered - the node may have it later", async () => {
    let calls = 0, answer: Opened | null | "not final" = null;
    const chain = cachingChain({ listed: async () => [], open: async () => { calls++; return answer; } });
    assert.equal(await chain.open("x"), null);
    answer = "not final";
    assert.equal(await chain.open("x"), "not final");
    answer = { slot: 5, ok: true, feePayer: wallet };
    assert.deepEqual(await chain.open("x"), answer);
    assert.deepEqual(await chain.open("x"), answer);
    assert.equal(calls, 3);
    assert.isTrue(chain.known("x"));
  });
  it("what it remembers is bounded, oldest out first", async () => {
    const chain = cachingChain({ listed: async () => [], open: async (x) => ({ slot: Number(x), ok: true, feePayer: wallet }) }, 3);
    await chain.preOpen(["1", "2", "3", "4"], 1);
    assert.equal(chain.size(), 3);
    assert.isFalse(chain.known("1"));
    assert.isTrue(chain.known("4"));
  });
});

describe("72A-72D: each window's own deadlines, as the daemons read them", () => {
  const prod = timingFor(3 * 60 * 60), test = timingFor(60), cfg = { reportingGraceSlots: new anchor.BN(4_500) };
  const win = (tallies: boolean, closed: number, stored: number) => ({ tallies, closedAtSlot: new anchor.BN(closed), reportingDeadlineSlot: new anchor.BN(stored) });
  it("a window's recorded deadline is the one used; one closed before 72 (0) gets the flat one", () => {
    assert.equal(reportingDeadline(win(true, 1_000, 15_500), cfg), 15_500);
    assert.equal(reportingGrace(win(true, 1_000, 15_500), cfg), 14_500);
    assert.equal(reportingDeadline(win(true, 1_000, 0), cfg), 5_500);
    assert.equal(reportingDeadline({ closedAtSlot: new anchor.BN(1_000) }, cfg), 5_500, "an interface file without the field");
  });
  it("the proof time grows by a quarter as much, to the cap - the program's table (timing.rs)", () => {
    assert.equal(prod.tallyProofCapSlots, 6_750);
    assert.equal(prod.tallyGraceCapSlots, 18_000);
    assert.equal(proofGrace(win(true, 1_000, 1_000 + 5_500), cfg, prod), 4_750); // 1,000 wallets
    assert.equal(proofGrace(win(true, 1_000, 1_000 + 14_500), cfg, prod), 6_750); // 10,000: the cap
    assert.equal(proofGrace(win(true, 1_000, 0), cfg, prod), 4_500);
    assert.equal(proofGrace(win(false, 1_000, 1_000 + 14_500), cfg, prod), 4_500, "per transaction: flat (72E)");
    assert.equal(proofGrace(win(true, 1_000, 1_015), { reportingGraceSlots: new anchor.BN(15) }, test), 15, "the test build: flat (71B)");
  });
  it("no daemon adds the flat deadline to a close by hand any more (72H)", () => {
    const dirs = ["daemons/src", "daemons/scripts", "sim/src"];
    const found: string[] = [];
    for (const d of dirs) for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".ts") && x !== "deadlines.ts")) {
      const text = fs.readFileSync(path.join(d, f), "utf8");
      if (/closedAtSlot[^\n;]*\+[^\n;]*reportingGraceSlots/.test(text) || /timing\.proofGraceSlots/.test(text)) found.push(`${d}/${f}`);
    }
    assert.deepEqual(found, []);
  });
});
