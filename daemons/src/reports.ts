// What an indexer signs, and how a reader checks it (decisions 13K, 15A; dev 2026-10-06).
//
// An indexer signs every answer it gives, with its signing key:
//   - each report (one transaction it says a blessed wallet sent in a window), in the
//     exact bytes ziran-mining rebuilds on the chain (indexer_conduct.rs `report_message`),
//     so a false one can be put on the chain as evidence against the indexer that signed it;
//   - the answer as a whole - who is answering, for which window, when, and every report
//     in it - so a reader knows it reached the real indexer even when the answer is empty.
// A reader checks the whole answer's signature every time (one check, however many
// reports), and a single report's own signature only when it is about to be used as
// evidence. An answer that isn't properly signed is no answer at all (15A).
//
// Signing uses Node's own Ed25519 (the same kind of key a Solana keypair is): no library.

import { Keypair, PublicKey } from "@solana/web3.js";
import { createHash, createPrivateKey, createPublicKey, sign as nodeSign, verify as nodeVerify } from "crypto";
import { fetchJson } from "./chain";

export const REPORT_DOMAIN = Buffer.from("ZIRAN indexer report v1\n");
export const ANSWER_DOMAIN = Buffer.from("ZIRAN indexer answer v1\n");
export const HEALTH_DOMAIN = Buffer.from("ZIRAN indexer health v1\n");
/** 54I: follows the first bytes' length (24 since the rename; 142 in all before it). */
export const REPORT_MESSAGE_LEN = REPORT_DOMAIN.length + 8 + 8 + 32 + 64 + 8;
/** How old a signed answer may be, and how far ahead its clock may run: generous, since
 *  the two machines' clocks needn't agree; it only stops an old answer being replayed. */
export const ANSWER_MAX_AGE_SECS = 600;

const u64 = (v: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const i64 = (v: number | bigint) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };

export interface Report { wallet: string; signature: string; slot: number }
export interface SignedReport extends Report { found_at?: number | null; sig: string }
export interface SignedAnswer { v: 1; by: string; window: number; openedAtSlot: number; at: number; facts: SignedReport[]; sig: string }

/** Base58 to bytes, through PublicKey-free decoding (a transaction signature is 64 bytes). */
function b58(text: string): Buffer {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt(0);
  for (const ch of text) {
    const d = A.indexOf(ch);
    if (d < 0) throw new Error("not base58");
    n = n * BigInt(58) + BigInt(d);
  }
  const bytes: number[] = [];
  for (; n > BigInt(0); n >>= BigInt(8)) bytes.unshift(Number(n & BigInt(255)));
  for (const ch of text) { if (ch !== "1") break; bytes.unshift(0); }
  return Buffer.from(bytes);
}

/** A transaction signature's 64 bytes, or null if `text` isn't one. */
export function signatureBytes(text: string): Buffer | null {
  try {
    const b = b58(text);
    return b.length === 64 ? b : null;
  } catch {
    return null;
  }
}

/** The exact bytes an indexer signs for one report - the same as ziran-mining's
 *  `report_message` (the program's unit check and tests/reports.ts hold the two together). */
export function reportMessage(window: number, openedAtSlot: number, r: Report): Buffer {
  const sig = signatureBytes(r.signature);
  if (!sig) throw new Error("not a transaction signature");
  const m = Buffer.concat([REPORT_DOMAIN, u64(window), u64(openedAtSlot), new PublicKey(r.wallet).toBuffer(), sig, u64(r.slot)]);
  if (m.length !== REPORT_MESSAGE_LEN) throw new Error("report of the wrong length");
  return m;
}

/** The bytes signed for a whole answer: who, which window (and the slot it opened at, as
 *  the indexer knows it), when, how many reports, and a digest of every report with its
 *  own signature - so one check covers them all. */
export function answerMessage(by: string, window: number, openedAtSlot: number, at: number, facts: SignedReport[]): Buffer {
  const digest = createHash("sha256");
  for (const f of facts) {
    digest.update(reportMessage(window, openedAtSlot, f));
    digest.update(Buffer.from(f.sig, "base64"));
  }
  return Buffer.concat([ANSWER_DOMAIN, new PublicKey(by).toBuffer(), u64(window), u64(openedAtSlot), i64(at), u32(facts.length), digest.digest()]);
}

export function healthMessage(by: string, at: number): Buffer {
  return Buffer.concat([HEALTH_DOMAIN, new PublicKey(by).toBuffer(), i64(at)]);
}

const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI = Buffer.from("302a300506032b6570032100", "hex");

/** Signs `message` with a Solana keypair's own key. */
export function signWith(key: Keypair, message: Buffer): Buffer {
  const k = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(key.secretKey.slice(0, 32))]), format: "der", type: "pkcs8" });
  return nodeSign(null, message, k);
}

/** Whether `signature` is `signer`'s signature over `message`. Never throws. */
export function signedBy(signer: string, message: Buffer, signature: Buffer): boolean {
  try {
    if (signature.length !== 64) return false;
    const k = createPublicKey({ key: Buffer.concat([SPKI, new PublicKey(signer).toBuffer()]), format: "der", type: "spki" });
    return nodeVerify(null, message, k, signature);
  } catch {
    return false;
  }
}

/** One report, signed (the indexer does this once, when it finds the transaction). */
export function signReport(key: Keypair, window: number, openedAtSlot: number, r: Report): string {
  return signWith(key, reportMessage(window, openedAtSlot, r)).toString("base64");
}

/** A whole answer, signed. `facts` already carry their own signatures. */
export function signAnswer(key: Keypair, window: number, openedAtSlot: number, at: number, facts: SignedReport[]): SignedAnswer {
  const by = key.publicKey.toBase58();
  return { v: 1, by, window, openedAtSlot, at, facts, sig: signWith(key, answerMessage(by, window, openedAtSlot, at, facts)).toString("base64") };
}

export type Checked = { ok: true; openedAtSlot: number; facts: SignedReport[] } | { ok: false; why: string };

/** Checks an answer said to come from the indexer `signing`, for `window`, at `now`
 *  (unix seconds). Any fault makes the whole answer no answer (15A). */
export function checkAnswer(answer: any, signing: string, window: number, now: number): Checked {
  const no = (why: string): Checked => ({ ok: false, why });
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return no("its answer isn't signed");
  if (answer.v !== 1 || typeof answer.sig !== "string" || !Array.isArray(answer.facts)) return no("its answer isn't signed");
  if (answer.by !== signing) return no("its answer is signed by another key");
  if (answer.window !== window) return no("its answer is for another window");
  if (!Number.isSafeInteger(answer.openedAtSlot) || answer.openedAtSlot < 0 || !Number.isSafeInteger(answer.at)) return no("its answer is malformed");
  if (Math.abs(now - answer.at) > ANSWER_MAX_AGE_SECS) return no(`its answer is dated ${Math.abs(now - answer.at)} seconds from now`);
  for (const f of answer.facts) {
    if (typeof f?.wallet !== "string" || typeof f?.signature !== "string" || !Number.isSafeInteger(f?.slot) || f.slot < 0 || typeof f?.sig !== "string") return no("its answer holds a malformed report");
    if (!signatureBytes(f.signature)) return no("its answer holds a malformed report");
    try { new PublicKey(f.wallet); } catch { return no("its answer holds a malformed report"); }
  }
  let message: Buffer;
  try { message = answerMessage(signing, window, answer.openedAtSlot, answer.at, answer.facts); } catch { return no("its answer holds a malformed report"); }
  if (!signedBy(signing, message, Buffer.from(answer.sig, "base64"))) return no("its answer's signature isn't its own");
  return { ok: true, openedAtSlot: answer.openedAtSlot, facts: answer.facts };
}

/** Whether a report's own signature is the indexer's - checked before using it as evidence. */
export function reportSignedBy(signing: string, window: number, openedAtSlot: number, r: SignedReport): boolean {
  try {
    return signedBy(signing, reportMessage(window, openedAtSlot, r), Buffer.from(r.sig, "base64"));
  } catch {
    return false;
  }
}

/** Asks the indexer `signing` at `url` for window `window`'s reports and checks the answer.
 *  Throws if nothing (proper) answers; returns the checked answer otherwise. */
export async function readIndexer(url: string, signing: string, window: number, ms = 3000, maxBytes = 64 * 1024 * 1024): Promise<{ openedAtSlot: number; facts: SignedReport[] }> {
  const answer = await fetchJson(`${url.replace(/\/+$/, "")}/facts?window=${window}`, ms, maxBytes);
  const checked = checkAnswer(answer, signing, window, Math.floor(Date.now() / 1000));
  if (!checked.ok) throw new Error(checked.why);
  return checked;
}

/** Whether a `/health` answer is the indexer `signing`'s own, signed now-ish. */
export function healthIsFrom(health: any, signing: string, now: number): boolean {
  return !!health && health.signing === signing && Number.isSafeInteger(health.at) && Math.abs(now - health.at) <= ANSWER_MAX_AGE_SECS &&
    typeof health.sig === "string" && signedBy(signing, healthMessage(signing, health.at), Buffer.from(health.sig, "base64"));
}

/** Whether the indexer with signing address `signing` can be read at `url` from this
 *  machine right now, and if not, why (13C) - in words an operator can act on. What
 *  answers must prove it is that indexer, by signing its answer (15A). */
export async function readableAt(url: string, signing: string): Promise<{ ok: boolean; why: string }> {
  if (!url) return { ok: false, why: "it has recorded no address on the chain yet, so keepers can't find it" };
  try {
    const health = await fetchJson(`${url.replace(/\/+$/, "")}/health`, 3000, 65_536);
    if (healthIsFrom(health, signing, Math.floor(Date.now() / 1000))) return { ok: true, why: "" };
    return { ok: false, why: health?.signing === signing ? `what answers at ${url} doesn't sign as this indexer` : `something else answers at ${url}` };
  } catch (e: any) {
    return { ok: false, why: `it doesn't answer at ${url} (${String(e?.cause?.code ?? e?.cause?.message ?? e?.message ?? e).slice(0, 80)})` };
  }
}

// --- per-wallet tallies (66, 68D, 69A) ------------------------------------------------
// In a window confirmed by wallet tallies, an indexer signs one report per wallet: the
// window, the slot it opened at, the wallet, its counted attempts, their fingerprint and
// first and last slots - after its own first line, so it can never pass for a
// per-transaction report (ziran-mining indexer_conduct.rs `tally_report_message`). The
// list behind it travels with it, unsigned: its fingerprint is what the report signs.

export const TALLY_DOMAIN = Buffer.from("ZIRAN indexer tally v1\n");
export const TALLIES_ANSWER_DOMAIN = Buffer.from("ZIRAN indexer tallies v1\n");
export const TALLY_MESSAGE_LEN = TALLY_DOMAIN.length + 8 + 8 + 32 + 4 + 32 + 8 + 8;

export interface TallyReportView { wallet: string; attempts: number; root: string /* hex */; firstSlot: number; lastSlot: number }
/** A signed tally report and its list: [signature (base58), slot] in counted order. */
export interface SignedTally extends TallyReportView { entries: [string, number][]; sig: string }
export interface TalliesAnswer { v: 1; by: string; window: number; openedAtSlot: number; at: number; tallies: SignedTally[]; sig: string }

export function tallyMessage(window: number, openedAtSlot: number, r: TallyReportView): Buffer {
  const root = Buffer.from(r.root, "hex");
  if (root.length !== 32) throw new Error("not a fingerprint");
  const m = Buffer.concat([TALLY_DOMAIN, u64(window), u64(openedAtSlot), new PublicKey(r.wallet).toBuffer(), u32(r.attempts), root, u64(r.firstSlot), u64(r.lastSlot)]);
  if (m.length !== TALLY_MESSAGE_LEN) throw new Error("tally report of the wrong length");
  return m;
}

export function signTally(key: Keypair, window: number, openedAtSlot: number, r: TallyReportView): string {
  return signWith(key, tallyMessage(window, openedAtSlot, r)).toString("base64");
}

export function tallySignedBy(signing: string, window: number, openedAtSlot: number, r: SignedTally): boolean {
  try {
    return signedBy(signing, tallyMessage(window, openedAtSlot, r), Buffer.from(r.sig, "base64"));
  } catch {
    return false;
  }
}

function talliesMessage(by: string, window: number, openedAtSlot: number, at: number, tallies: SignedTally[]): Buffer {
  const digest = createHash("sha256");
  for (const t of tallies) {
    digest.update(tallyMessage(window, openedAtSlot, t));
    digest.update(Buffer.from(t.sig, "base64"));
  }
  return Buffer.concat([TALLIES_ANSWER_DOMAIN, new PublicKey(by).toBuffer(), u64(window), u64(openedAtSlot), i64(at), u32(tallies.length), digest.digest()]);
}

export function signTallies(key: Keypair, window: number, openedAtSlot: number, at: number, tallies: SignedTally[]): TalliesAnswer {
  const by = key.publicKey.toBase58();
  return { v: 1, by, window, openedAtSlot, at, tallies, sig: signWith(key, talliesMessage(by, window, openedAtSlot, at, tallies)).toString("base64") };
}

export type CheckedTallies = { ok: true; openedAtSlot: number; tallies: SignedTally[] } | { ok: false; why: string };

/** Checks a tallies answer said to come from `signing` for `window` (as checkAnswer). The
 *  lists aren't checked here - that each one's fingerprint is its report's is the reader's
 *  first check (tallywork.ts). */
export function checkTallies(answer: any, signing: string, window: number, now: number): CheckedTallies {
  const no = (why: string): CheckedTallies => ({ ok: false, why });
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return no("its answer isn't signed");
  if (answer.v !== 1 || typeof answer.sig !== "string" || !Array.isArray(answer.tallies)) return no("its answer isn't signed");
  if (answer.by !== signing) return no("its answer is signed by another key");
  if (answer.window !== window) return no("its answer is for another window");
  if (!Number.isSafeInteger(answer.openedAtSlot) || answer.openedAtSlot < 0 || !Number.isSafeInteger(answer.at)) return no("its answer is malformed");
  if (Math.abs(now - answer.at) > ANSWER_MAX_AGE_SECS) return no(`its answer is dated ${Math.abs(now - answer.at)} seconds from now`);
  for (const t of answer.tallies) {
    const ok = typeof t?.wallet === "string" && Number.isSafeInteger(t?.attempts) && typeof t?.root === "string" && /^[0-9a-f]{64}$/.test(t.root) &&
      Number.isSafeInteger(t?.firstSlot) && Number.isSafeInteger(t?.lastSlot) && typeof t?.sig === "string" && Array.isArray(t?.entries) &&
      t.entries.every((e: any) => Array.isArray(e) && typeof e[0] === "string" && !!signatureBytes(e[0]) && Number.isSafeInteger(e[1]) && e[1] >= 0);
    if (!ok) return no("its answer holds a malformed tally");
    try { new PublicKey(t.wallet); } catch { return no("its answer holds a malformed tally"); }
  }
  let message: Buffer;
  try { message = talliesMessage(signing, window, answer.openedAtSlot, answer.at, answer.tallies); } catch { return no("its answer holds a malformed tally"); }
  if (!signedBy(signing, message, Buffer.from(answer.sig, "base64"))) return no("its answer's signature isn't its own");
  return { ok: true, openedAtSlot: answer.openedAtSlot, tallies: answer.tallies };
}

/** Asks the indexer for window `window`'s tallies - every wallet's, or one wallet's. */
export async function readTallies(url: string, signing: string, window: number, wallet?: string, ms = 5000, maxBytes = 64 * 1024 * 1024): Promise<{ openedAtSlot: number; tallies: SignedTally[] }> {
  const answer = await fetchJson(`${url.replace(/\/+$/, "")}/tallies?window=${window}${wallet ? `&wallet=${wallet}` : ""}`, ms, maxBytes);
  const checked = checkTallies(answer, signing, window, Math.floor(Date.now() / 1000));
  if (!checked.ok) throw new Error(checked.why);
  return checked;
}
