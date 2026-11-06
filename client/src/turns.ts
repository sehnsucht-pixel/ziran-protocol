// Taking turns at the chores (107C, 107H): every helper - a browser that opted in, the
// command-line runner, the tower's backstop - waits its own time before doing a chore,
// worked out from the chore's name and the helper's own key. Nobody signs up anywhere: a
// helper whose turn comes first does the chore, and the others find it done when theirs
// comes. Two landing at once costs the later one a refused fee, nothing more.
//
// The waits aren't spread evenly over 0-15 s. With an even spread, the more helpers there
// are, the more of them land within a second of the first, and the wasted sends grow with
// their number (0.1 a chore with 2 helpers, over 3 with 50). Instead most waits sit near
// 15 s and fewer and fewer reach down toward 0: 15 s + 2 s × ln(u), u even in (0, 1]. Then
// about the same few helpers are near the first whether there are 2 or 1,000, and the
// waste stays near half a send a chore; the first is done in about 13 s with one helper,
// 9 s with 10, 5 s with 100 and 1 s with 1,000 (107C, the dev's choice of 0-15 s kept).
import { sha256 } from "@noble/hashes/sha256";
import type { PublicKey } from "@solana/web3.js";

/** The longest a helper waits before doing a chore nobody else has done (107C). */
export const TURN_MS = 15_000;
/** How quickly the waits thin out below the longest: 2 s (see above). The same whatever the
 *  longest wait, since it's what keeps two helpers' sends apart. */
export const TURN_SPREAD_MS = 2_000;

/** Seats waiting more than this many closed windows are settled by helpers (107E). */
export const SETTLE_AFTER_WINDOWS = 2;

const enc = new TextEncoder();

/** A number in (0, 1] from the chore and the helper: the same every time for the same pair,
 *  even across pairs. */
export function turnDraw(chore: string, helper: PublicKey): number {
  const name = enc.encode(`ziran-turn:${chore}`);
  const key = helper.toBytes();
  const both = new Uint8Array(name.length + key.length);
  both.set(name);
  both.set(key, name.length);
  const h = sha256(both);
  const n = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0;
  return (n + 1) / 2 ** 32;
}

/** How long `helper` waits, from first seeing a chore is needed, before doing it: 0 to
 *  `maxMs` milliseconds, most of them near `maxMs` (see above). */
export function turnDelayMs(chore: string, helper: PublicKey, maxMs = TURN_MS): number {
  if (maxMs <= 0) return 0;
  return Math.max(0, Math.round(maxMs + TURN_SPREAD_MS * Math.log(turnDraw(chore, helper))));
}
