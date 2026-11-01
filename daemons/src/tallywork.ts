// Wallet tallies as keepers check them (66C; piece 3 of 66: 69B-69E, dev 2026-10-30).
//
// A keeper never takes an indexer's word for a wallet's list. Before voting it checks:
//   - the list matches its signed report (the fingerprint, the count, the first and last
//     slots) and the tally's own shape (inside the window, after the blessing, 1 to 50);
//   - one lookup of the wallet's transactions on its own node: every entry is there, at
//     its slot, and didn't fail;
//   - a random 3 entries opened (all when 3 or fewer): the wallet paid for each (66C);
//   - where two indexers' lists differ, every entry they differ on opened too (69B);
//   - a wallet at the cap of 50: every successful transaction the node lists before the
//     last counted one but the list skipped is opened - if the wallet paid for one, the
//     list isn't the wallet's first 50 (Claude's call, recorded with 69A-69H).
// Jurors judging a whole-tally challenge (68A kind 2) check the same, opening every entry.
//
// "Can't tell yet" (a node behind, a transaction not final) is never "false".

import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import { Attempt, MAX_COUNTED, Tally, tallyOf } from "./tally";
import { SignedTally, signatureBytes } from "./reports";
import { inFlight } from "./batch";

/** 66C: entries opened per list, at random. */
export const SAMPLE = 3;

export interface Opened { slot: number; ok: boolean; feePayer: string }
export interface Listed { signature: string; slot: number; failed: boolean }

/** What the checks ask of the keeper's own node. */
export interface TallyChain {
  /** The wallet's transactions that landed after `afterSlot` and before `beforeSlot`. */
  listed(wallet: string, afterSlot: number, beforeSlot: number): Promise<Listed[]>;
  /** One transaction, at the keeper's vouching commitment (37G): null when the node has
   *  none, "not final" when it has it but it isn't final yet. */
  open(signature: string): Promise<Opened | null | "not final">;
}

export function chainOf(conn: Connection, commitment: "confirmed" | "finalized"): TallyChain {
  return {
    listed: async (wallet, afterSlot, beforeSlot) => {
      const out: Listed[] = [];
      for (let before: string | undefined; ; ) {
        const page = await conn.getSignaturesForAddress(new PublicKey(wallet), { before, limit: 1000 }, "confirmed");
        for (const x of page) if (x.slot > afterSlot && x.slot < beforeSlot) out.push({ signature: x.signature, slot: x.slot, failed: !!x.err });
        if (page.length < 1000 || page[page.length - 1].slot <= afterSlot) break;
        before = page[page.length - 1].signature;
      }
      return out;
    },
    open: async (signature) => {
      const tx = await conn.getTransaction(signature, { commitment, maxSupportedTransactionVersion: 0 });
      if (!tx) {
        if (commitment === "finalized" && (await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))) return "not final";
        return null;
      }
      return { slot: tx.slot, ok: !tx.meta?.err, feePayer: tx.transaction.message.staticAccountKeys[0].toBase58() };
    },
  };
}

/**
 * 72G (dev 2026-10-31): a keeper's node, remembering every transaction it has opened at its
 * vouching commitment - a transaction's slot, success and payer never change once final.
 * While a tally window is open the keeper opens the indexers' running list ahead of time
 * (`preOpen`), so after the close only what landed since, the one lookup per wallet, and the
 * votes are left. The random draw is unchanged: entries already opened cost nothing.
 * "Not final" and "none" are never remembered (a node behind may have it later).
 */
export interface CachingTallyChain extends TallyChain {
  /** Opens the ones not yet known, `concurrency` at once; returns how many were opened. */
  preOpen(signatures: string[], concurrency: number): Promise<number>;
  known(signature: string): boolean;
  size(): number;
}

export function cachingChain(inner: TallyChain, most = 200_000): CachingTallyChain {
  const known = new Map<string, Opened>();
  const keep = (signature: string, o: Opened) => {
    known.set(signature, o);
    if (known.size > most) known.delete(known.keys().next().value as string);
  };
  const open = async (signature: string) => {
    const have = known.get(signature);
    if (have) return have;
    const r = await inner.open(signature);
    if (r && r !== "not final") keep(signature, r);
    return r;
  };
  return {
    listed: (wallet, afterSlot, beforeSlot) => inner.listed(wallet, afterSlot, beforeSlot),
    open,
    preOpen: async (signatures, concurrency) => {
      const todo = [...new Set(signatures)].filter((x) => !known.has(x));
      const got = await inFlight(todo, Math.max(1, concurrency), async (x) => {
        try { const r = await open(x); return r && r !== "not final" ? 1 : 0; } catch { return 0; }
      });
      return got.reduce((a: number, b) => a + b, 0);
    },
    known: (signature) => known.has(signature),
    size: () => known.size,
  };
}

const b58 = (b: Buffer) => anchor.utils.bytes.bs58.encode(b);
const before = (x: Attempt, y: Attempt) => x.slot < y.slot || (x.slot === y.slot && Buffer.compare(x.signature, y.signature) < 0);

/** A signed tally's list as a tally - or null if the list isn't the one its report signs
 *  (its fingerprint, count or slots differ, or it isn't in counted order). */
export function tallyFromList(t: Pick<SignedTally, "entries" | "attempts" | "root" | "firstSlot" | "lastSlot">): Tally | null {
  if (!t.entries.length || t.entries.length > MAX_COUNTED) return null;
  const attempts: Attempt[] = [];
  for (const [sig, slot] of t.entries) {
    const b = signatureBytes(sig);
    if (!b) return null;
    attempts.push({ signature: b, slot });
  }
  const tally = tallyOf(attempts);
  // In counted order already, and nothing twice.
  if (tally.counted.some((a, k) => !a.signature.equals(attempts[k].signature))) return null;
  if (new Set(t.entries.map((e) => e[0])).size !== t.entries.length) return null;
  if (tally.attempts !== t.attempts || tally.root.toString("hex") !== t.root || tally.firstSlot !== t.firstSlot || tally.lastSlot !== t.lastSlot) return null;
  return tally;
}

export type Verdict =
  | { ok: true }
  /** `bad`: a false entry's position, when one is to blame; else the list as a whole. */
  | { ok: false; why: string; bad?: number }
  | { ok: null; why: string };

export interface WindowSpan { openedAtSlot: number; closedAtSlot: number }

/**
 * Checks one wallet's tally against this keeper's own node (see the top of the file).
 * `sample`: how many entries to open at random (Infinity: all). `alsoOpen`: entries to
 * open whatever the draw (69B: where lists differ).
 */
export async function checkTally(
  chain: TallyChain, wallet: string, w: WindowSpan, blessedAtSlot: number, t: Tally,
  sample: number, alsoOpen: Set<number> = new Set(), rand: () => number = Math.random
): Promise<Verdict> {
  if (t.attempts < 1 || t.attempts > MAX_COUNTED) return { ok: false, why: `${t.attempts} attempts` };
  if (t.firstSlot <= w.openedAtSlot || t.lastSlot >= w.closedAtSlot) return { ok: false, why: "an entry outside the window" };
  if (t.firstSlot <= blessedAtSlot) return { ok: false, why: "an entry from before the wallet's blessing" };
  const listed = await chain.listed(wallet, w.openedAtSlot, w.closedAtSlot);
  const bySig = new Map(listed.map((l) => [l.signature, l]));
  for (const [k, a] of t.counted.entries()) {
    const l = bySig.get(b58(a.signature));
    if (!l) return { ok: false, why: `entry ${k + 1} isn't among the wallet's transactions in the window`, bad: k };
    if (l.failed) return { ok: false, why: `entry ${k + 1} failed`, bad: k };
    if (l.slot !== a.slot) return { ok: false, why: `entry ${k + 1} landed at slot ${l.slot}, not ${a.slot}`, bad: k };
  }
  // The random draw (66C), and whatever must be opened besides.
  const picks = new Set(alsoOpen);
  const order = t.counted.map((_, k) => k);
  for (let k = order.length - 1; k > 0; k--) { const j = Math.floor(rand() * (k + 1)); [order[k], order[j]] = [order[j], order[k]]; }
  for (const k of order.slice(0, Math.min(sample, order.length))) picks.add(k);
  for (const k of [...picks].sort((x, y) => x - y)) {
    const a = t.counted[k];
    if (!a) continue;
    const tx = await chain.open(b58(a.signature));
    if (tx === "not final") return { ok: null, why: "not final yet" };
    if (!tx) return { ok: false, why: `entry ${k + 1}: no such transaction`, bad: k };
    if (!tx.ok) return { ok: false, why: `entry ${k + 1} failed`, bad: k };
    if (tx.feePayer !== wallet) return { ok: false, why: `entry ${k + 1}: another wallet paid for it`, bad: k };
    if (tx.slot !== a.slot) return { ok: false, why: `entry ${k + 1} landed at slot ${tx.slot}, not ${a.slot}`, bad: k };
  }
  // At the cap: nothing the wallet paid for comes before the last counted entry unlisted.
  if (t.attempts === MAX_COUNTED) {
    const last = t.counted[t.counted.length - 1];
    const counted = new Set(t.counted.map((a) => b58(a.signature)));
    for (const l of listed) {
      if (l.failed || counted.has(l.signature)) continue;
      const b = signatureBytes(l.signature);
      if (!b || !before({ signature: b, slot: l.slot }, last) || l.slot <= blessedAtSlot) continue;
      const tx = await chain.open(l.signature);
      if (tx === "not final") return { ok: null, why: "not final yet" };
      if (tx && tx.ok && tx.feePayer === wallet) return { ok: false, why: `not the wallet's first ${MAX_COUNTED}: it skips ${l.signature.slice(0, 8)} (slot ${l.slot})` };
    }
  }
  return { ok: true };
}

export interface Version { tally: Tally; from: string[]; signed: SignedTally[] }

/**
 * 69B: of the lists indexers gave for one wallet, the one to vote: each checked as 66C,
 * with every entry they differ on opened; of those that hold up, the longest (leaving
 * entries out only costs the wallet); ties go to the first. `pick` null with `wait` set:
 * look again later; null without: none holds up.
 */
export async function chooseVersion(
  chain: TallyChain, wallet: string, w: WindowSpan, blessedAtSlot: number, versions: Version[], rand: () => number = Math.random
): Promise<{ pick: number | null; wait: boolean; verdicts: Verdict[] }> {
  const everywhere = (sig: Buffer) => versions.every((v) => v.tally.counted.some((a) => a.signature.equals(sig)));
  const verdicts: Verdict[] = [];
  for (const v of versions) {
    const differ = new Set(versions.length > 1 ? v.tally.counted.flatMap((a, k) => (everywhere(a.signature) ? [] : [k])) : []);
    verdicts.push(await checkTally(chain, wallet, w, blessedAtSlot, v.tally, SAMPLE, differ, rand));
  }
  let pick: number | null = null;
  verdicts.forEach((x, k) => { if (x.ok === true && (pick === null || versions[k].tally.attempts > versions[pick].tally.attempts)) pick = k; });
  // A longer one still to be told: wait for it rather than lock in the shorter (only one
  // version of a wallet's tally is ever confirmed).
  const best = pick === null ? -1 : versions[pick].tally.attempts;
  const wait = verdicts.some((x, k) => x.ok === null && versions[k].tally.attempts > best);
  return { pick: wait ? null : pick, wait, verdicts };
}

export interface TallyTarget { wallet: PublicKey; windowIndex: number; attempts: number; root: Buffer; firstSlot: number; lastSlot: number }

/**
 * Whether a confirmed tally is true (69D; 68A kind 2): the wallet's list from any indexer
 * that hands over one matching the record, checked with every entry opened. `lists`: what
 * the indexers answered for this wallet (`reached`: how many answered at all). No matching
 * list from any indexer that answered is false (66E); none answering is "can't tell".
 */
export async function wholeTallyTruth(
  chain: TallyChain, t: TallyTarget, w: WindowSpan, blessedAtSlot: number, lists: SignedTally[], reached: number
): Promise<{ verdict: Verdict; tally: Tally | null }> {
  const match = lists.map(tallyFromList).find((x) => x && x.attempts === t.attempts && x.root.equals(t.root) && x.firstSlot === t.firstSlot && x.lastSlot === t.lastSlot) ?? null;
  if (!match) {
    if (reached === 0) return { verdict: { ok: null, why: "no indexer answers" }, tally: null };
    return { verdict: { ok: false, why: "no indexer hands over its list" }, tally: null };
  }
  return { verdict: await checkTally(chain, t.wallet.toBase58(), w, blessedAtSlot, match, Infinity), tally: match };
}

/** One entry of a tally as a challenge points at it (68A kind 1): on the chain, succeeded,
 *  paid by the wallet, at that slot. */
export async function entryTruth(chain: TallyChain, wallet: PublicKey, signature: Buffer, slot: number): Promise<Verdict> {
  const tx = await chain.open(b58(signature));
  if (tx === "not final") return { ok: null, why: "not final yet" };
  if (!tx) return { ok: false, why: "no such transaction" };
  if (!tx.ok) return { ok: false, why: "the transaction failed" };
  if (tx.feePayer !== wallet.toBase58()) return { ok: false, why: "another wallet paid for it" };
  if (tx.slot !== slot) return { ok: false, why: `it landed at slot ${tx.slot}, not ${slot}` };
  return { ok: true };
}

/** The accusation's landing slot that marks a per-wallet report (ziran-mining TALLY_ACCUSATION). */
export const TALLY_ACCUSATION = BigInt("18446744073709551615");

/** A per-wallet report as an accusation record carries it (indexer_conduct.rs `pack_tally`). */
export function unpackTally(packed: Buffer): { root: Buffer; attempts: number; firstSlot: number; lastSlot: number } {
  return {
    root: Buffer.from(packed.subarray(0, 32)),
    attempts: packed.readUInt32LE(32),
    firstSlot: Number(packed.readBigUInt64LE(36)),
    lastSlot: Number(packed.readBigUInt64LE(44)),
  };
}
