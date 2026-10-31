// A wallet's window as keepers vote on it (66A, 67A): its counted attempts - the first
// 50 by slot order - and the fingerprint (Merkle root) of them. The same tree as
// programs/ziran-mining/src/merkle.rs, which pins it with a fixed root (tests/tally.ts
// checks this file builds the same one):
//   - a leaf is sha256(0x00 || signature || landing slot, little-endian);
//   - a node is sha256(0x01 || left || right);
//   - a level with an odd count carries its last hash up unchanged.

import { createHash } from "crypto";
import { PublicKey } from "@solana/web3.js";

export const MAX_COUNTED = 50;

export interface Attempt { signature: Buffer; slot: number }

const sha = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

export const leaf = (a: Attempt) => sha(Buffer.from([0]), a.signature, u64(a.slot));
const node = (l: Buffer, r: Buffer) => sha(Buffer.from([1]), l, r);

function up(level: Buffer[]): Buffer[] {
  const next: Buffer[] = [];
  for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? node(level[i], level[i + 1]) : level[i]);
  return next;
}

export function root(leaves: Buffer[]): Buffer {
  if (!leaves.length) throw new Error("a tally counts at least one attempt");
  let level = leaves;
  while (level.length > 1) level = up(level);
  return level[0];
}

/** The sibling hashes from entry `index` up to the root. */
export function proof(leaves: Buffer[], index: number): Buffer[] {
  const out: Buffer[] = [];
  let level = leaves, i = index;
  while (level.length > 1) {
    if (i % 2 === 1) out.push(level[i - 1]);
    else if (i + 1 < level.length) out.push(level[i + 1]);
    level = up(level);
    i = Math.floor(i / 2);
  }
  return out;
}

/** A wallet's tally from its paid, successful transactions in the window (any order):
 *  the first 50 by slot (ties by signature, so every keeper orders them alike). */
export function tallyOf(attempts: Attempt[]) {
  const counted = [...attempts].sort((x, y) => x.slot - y.slot || Buffer.compare(x.signature, y.signature)).slice(0, MAX_COUNTED);
  const leaves = counted.map(leaf);
  return {
    counted,
    leaves,
    attempts: counted.length,
    root: root(leaves),
    firstSlot: counted[0].slot,
    lastSlot: counted[counted.length - 1].slot,
  };
}
export type Tally = ReturnType<typeof tallyOf>;

/** The tally record's address seed (ziran-mining state.rs `tally_seed`). */
export const tallySeed = (wallet: PublicKey, t: Pick<Tally, "attempts" | "root" | "firstSlot" | "lastSlot">) =>
  sha(wallet.toBuffer(), u32(t.attempts), t.root, u64(t.firstSlot), u64(t.lastSlot));

/** An attempt's guess against a window's roll: the last hex digit of sha256(signature || roll). */
export const guessOf = (signature: Buffer, roll: Buffer) => sha(signature, roll)[31] & 0x0f;

/** The first counted attempt that matches the window's character, if any - what a keeper
 *  proves for a winning wallet (67D). */
export function winningEntry(t: Tally, roll: Buffer, expectedHex: number): number | null {
  const i = t.counted.findIndex((a) => guessOf(a.signature, roll) === expectedHex);
  return i < 0 ? null : i;
}

// --- reading a WalletTally record ------------------------------------------------------
// Read straight from the layout in programs/ziran-mining/src/state.rs (the 8-byte tag
// first, as for every Anchor record). The interface file has WalletTally too since piece 2
// (challenge_tally takes it); this reader needs no program client, and the checks hold
// the two to the same records.

export const WALLET_TALLY_TAG = createHash("sha256").update("account:WalletTally").digest().subarray(0, 8);

export interface WalletTallyRecord {
  initialized: boolean; windowIndex: number; wallet: PublicKey; attempts: number; root: Buffer;
  firstSlot: number; lastSlot: number; votes: PublicKey[]; consensusFinalized: boolean;
  committee: "inherited" | "drawn"; rentPayer: PublicKey; bump: number;
}

export function decodeWalletTally(data: Buffer): WalletTallyRecord {
  if (data.length < 8 || !data.subarray(0, 8).equals(WALLET_TALLY_TAG)) throw new Error("not a WalletTally record");
  let o = 8;
  const u8 = () => data[o++];
  const u32r = () => { const v = data.readUInt32LE(o); o += 4; return v; };
  const u64r = () => { const v = Number(data.readBigUInt64LE(o)); o += 8; return v; };
  const key = () => { const k = new PublicKey(data.subarray(o, o + 32)); o += 32; return k; };
  const initialized = u8() === 1, windowIndex = u64r(), wallet = key(), attempts = u32r();
  const root = Buffer.from(data.subarray(o, o + 32)); o += 32;
  const firstSlot = u64r(), lastSlot = u64r();
  const votes = Array.from({ length: u32r() }, key);
  const consensusFinalized = u8() === 1;
  const committee = u8() === 0 ? "inherited" : "drawn";
  return { initialized, windowIndex, wallet, attempts, root, firstSlot, lastSlot, votes, consensusFinalized, committee, rentPayer: key(), bump: u8() };
}

// --- the character each window mines -----------------------------------------------------
// The expected hex digit for character `i` of the text (ziran-mining character_hex_table.rs,
// generated from the same data/chapters.json). Bundled with the operator download (a static
// require, which the bundler inlines).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CHAPTERS = require("../../data/chapters.json");
const TEXT: string[] = [...(CHAPTERS.full_text as string)];
export function expectedHexAt(characterIndex: number): number | null {
  const ch = TEXT[characterIndex];
  const hex = ch === undefined ? undefined : CHAPTERS.hex_mappings[ch];
  return hex === undefined ? null : parseInt(hex, 16);
}
