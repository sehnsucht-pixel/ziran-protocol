// Tickets this device has solved but not yet sent, kept in the browser (126G, 130B-130E), so a
// reload, a closed tab or a declined approval doesn't lose them. Only one draw's are kept: a
// ticket can only enter the draw it was solved for, so a new draw replaces the old. Nothing
// here is trusted - the chain checks every ticket - and any the chain already has are dropped
// before sending (130C).
//
// Several tabs of one browser share the store (130E): a save adds to what is there, and a
// sent ticket is taken out by its nonce.

import type { Store } from "./proofstore";

/** A solved ticket: its draw, its solution and how hard it came out. */
export interface HeldTicket { w: number; d: number; nonce: Uint8Array; digest: Uint8Array; bits: number }

/** At most this many kept (a draw takes at most 81 a slot; this is room enough for a device). */
export const KEEP_TICKETS = 400;

interface SavedTicket { w: number; d: number; n: string; g: string; b: number }
interface Saved { draw: number; t: SavedTicket[] }

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
/** A ticket's name in the store: its nonce (a wallet's tickets in a draw differ by nonce). */
export const nonceOf = (t: { nonce: Uint8Array }) => hex(t.nonce);

export function ticketKey(z: { program: { programId: { toBase58(): string } }; timing: { start: number } }, wallet: string) {
  // A fresh chain is a new game: its own key, as the proofs' (117A).
  return `ziran.tickets.${z.program.programId.toBase58()}.${z.timing.start}.${wallet}`;
}

function read(store: Store, key: string): Saved | null {
  try {
    const t = store.getItem(key);
    if (!t) return null;
    const s = JSON.parse(t) as Saved;
    if (typeof s?.draw !== "number" || !Array.isArray(s.t)) return null;
    // Only well-formed entries: an 8-byte nonce and a 16-byte digest, as hex.
    s.t = s.t.filter((x) => x && Number.isInteger(x.w) && Number.isInteger(x.d) && Number.isInteger(x.b)
      && typeof x.n === "string" && /^[0-9a-f]{16}$/.test(x.n) && typeof x.g === "string" && /^[0-9a-f]{32}$/.test(x.g));
    return s;
  } catch {
    return null;
  }
}

function write(store: Store, key: string, s: Saved) {
  try {
    if (s.t.length === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify(s));
  } catch { /* storage full or off: this visit's tickets still go out */ }
}

/** Keeps `list` (solved for draw `draw`, its index) with what is there; another draw's go. */
export function keepTickets(store: Store, key: string, draw: number, list: HeldTicket[]) {
  const s = read(store, key);
  const t: SavedTicket[] = s && s.draw === draw ? s.t : [];
  const have = new Set(t.map((x) => x.n));
  for (const x of list) {
    const n = nonceOf(x);
    if (have.has(n)) continue;
    have.add(n);
    t.push({ w: x.w, d: x.d, n, g: hex(x.digest), b: x.bits });
  }
  write(store, key, { draw, t: t.slice(0, KEEP_TICKETS) });
}

/** The tickets kept for draw `draw`; another draw's are cleared. */
export function keptTickets(store: Store, key: string, draw: number): HeldTicket[] {
  const s = read(store, key);
  if (!s) return [];
  if (s.draw !== draw) { write(store, key, { draw, t: [] }); return []; }
  return s.t.map((x) => ({ w: x.w, d: x.d, nonce: unhex(x.n), digest: unhex(x.g), bits: x.b }));
}

/** Takes tickets out by nonce: sent, refused by the chain, or found already in. */
export function forgetTickets(store: Store, key: string, nonces: string[]) {
  const s = read(store, key);
  if (!s) return;
  const drop = new Set(nonces);
  write(store, key, { draw: s.draw, t: s.t.filter((x) => !drop.has(x.n)) });
}

/** When held tickets go without the owner pressing Send (130A): the first of 8 being held,
 *  `waitMs` after the first was solved, and `flushSecs` before the draw ends. Returns the
 *  local clock's time for the second and third (the first isn't a time); `chainSkewMs` is the
 *  chain's clock minus this one's. */
export function sendBy(firstSolvedAt: number, waitMs: number, drawEnd: number, flushSecs: number, chainSkewMs: number): number {
  return Math.min(firstSolvedAt + waitMs, (drawEnd - flushSecs) * 1000 - chainSkewMs);
}

/** The Mint page's line about held tickets (130A), or null when there's nothing to say. */
export function heldLine(held: number, sendByMs: number | null, awaiting: boolean, batchMax: number, time: (ms: number) => string): string | null {
  if (awaiting) return "Sending your tickets - approve in your wallet if it's asking.";
  if (held <= 0) return null;
  const n = `${held} ticket${held === 1 ? "" : "s"} solved, waiting to send`;
  if (held >= batchMax) return `${n} - asking your wallet next.`;
  return sendByMs === null ? `${n}.` : `${n}: at ${batchMax}, or by ${time(sendByMs)}, whichever comes first.`;
}
