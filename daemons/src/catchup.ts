// Catching up (57B, dev 2026-10-24): a keeper whose bookmarks are far behind - one that
// joins long after launch, a reinstalled machine (bookmarks back at 0), or one back from
// downtime - would otherwise read every window since its bookmark one by one, most of them
// long retired (closed, so they don't exist). Here it asks which exist, 100 to a request,
// and skips the ones that don't: a keeper joining at window 50,000 needs ~500 requests
// for that, not 50,000.
//
// Only when the gap is wider than CATCH_UP_GAP: a keeper keeping up reads its few windows
// from the round's batch for nothing, and this would cost it a request each round.

import type { Connection, PublicKey } from "@solana/web3.js";

/** Windows behind before a keeper asks which exist instead of reading each. */
export const CATCH_UP_GAP = 100;
/** Records per request: the node's own limit. */
const PER_REQUEST = 100;

/**
 * Which windows from `from` to `to` (both included) exist. With `firstOnly`, it stops at the
 * first request that finds one (what's beyond it isn't looked at, and isn't in the answer).
 */
export async function windowsThere(
  conn: Pick<Connection, "getMultipleAccountsInfo">,
  addressOf: (i: number) => PublicKey,
  from: number,
  to: number,
  firstOnly = false,
): Promise<Set<number>> {
  const there = new Set<number>();
  for (let start = from; start <= to; start += PER_REQUEST) {
    const end = Math.min(to, start + PER_REQUEST - 1);
    const idx = Array.from({ length: end - start + 1 }, (_, k) => start + k);
    const infos = await conn.getMultipleAccountsInfo(idx.map(addressOf));
    infos.forEach((info, k) => { if (info) there.add(idx[k]); });
    if (firstOnly && there.size) break;
  }
  return there;
}
