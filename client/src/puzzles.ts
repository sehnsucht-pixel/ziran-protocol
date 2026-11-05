// The two puzzles (83A, 84A) and the winner rule (83E), as the program checks them.
import { sha256 } from "@noble/hashes/sha256";
import { PublicKey } from "@solana/web3.js";
import { TEXT } from "./text";

const enc = new TextEncoder();
const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const u64 = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n, true); return b; };
function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** A ticket's puzzle: the window's seed, the window, the draw and the wallet (83A). */
export function ticketChallenge(seed: Uint8Array, window: number, draw: number, wallet: PublicKey): Uint8Array {
  return sha256(cat(enc.encode("ziran-ticket"), seed, u32(window), new Uint8Array([draw]), wallet.toBytes()));
}

/** The target a window's proofs must match: SHA-256 of its character (76F). */
export function characterHash(window: number): Uint8Array {
  return sha256(enc.encode(TEXT[window]));
}

/** A seat proof's hash (84A). */
export function proofHash(seed: Uint8Array, asset: PublicKey, counter: bigint): Uint8Array {
  return sha256(cat(enc.encode("ziran-seat"), seed, asset.toBytes(), u64(counter)));
}

export function firstBitsMatch(a: Uint8Array, b: Uint8Array, bits: number): boolean {
  const whole = Math.floor(bits / 8);
  for (let i = 0; i < whole; i++) if (a[i] !== b[i]) return false;
  const rest = bits % 8;
  if (rest === 0) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return (a[whole] & mask) === (b[whole] & mask);
}

/** Up to `count` proofs for an NFT's seat, counters from `from` up. Plain loop - a
 *  test and command-line helper; the site will hash in Web Workers. */
export function findProofs(seed: Uint8Array, window: number, asset: PublicKey, count: number, bits: number, from = 0n): bigint[] {
  const target = characterHash(window);
  const out: bigint[] = [];
  for (let c = from; out.length < count; c++) if (firstBitsMatch(proofHash(seed, asset, c), target, bits)) out.push(c);
  return out;
}

/** A proof's win byte (79F, 84C): the last byte of its hash. */
export function winByte(h: Uint8Array): number {
  return h[31];
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

/** How many of a draw's n tickets win (93E, 95A): one per `perNft`, the leftover fraction
 *  settled by the roll's third 8 bytes, never more than the draw's slots - the program's
 *  `winners_of`. The program stores it on the draw's record when the roll is captured. */
export function winnersOf(roll: Uint8Array | number[], n: number, slots: number, perNft: number): number {
  const per = BigInt(Math.max(1, perNft));
  const dv = new DataView(Uint8Array.from(roll).buffer);
  const N = BigInt(n);
  const extra = dv.getBigUint64(16, true) % per < N % per ? 1n : 0n;
  const w = N / per + extra;
  return Number(w < BigInt(slots) ? w : BigInt(slots));
}

/** Whether ticket i of n is one of a draw's k winners, for its roll (83E, 95C). */
export function isWinner(roll: Uint8Array | number[], n: number, k: number, i: number): boolean {
  if (i < 0 || i >= n) return false; // no such ticket (101), as the program
  if (k === 0) return false;
  if (n <= k) return i < n;
  const r = Uint8Array.from(roll);
  const dv = new DataView(r.buffer);
  const N = BigInt(n);
  let a = 1n + (dv.getBigUint64(0, true) % (N - 1n));
  while (gcd(a, N) !== 1n) a = (a % (N - 1n)) + 1n;
  const b = dv.getBigUint64(8, true) % N;
  return (a * BigInt(i) + b) % N < BigInt(k);
}
