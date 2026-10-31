// How the indexer reads one wallet's transactions (step 5b, re-read rule added after the
// first grassroots run, decision A of the 5f-ii-a follow-up).
//
// The indexer keeps a bookmark per wallet: "everything up to here has been read". The
// first version moved the bookmark to the newest transaction it saw. If the chain's
// lookup listed a newer transaction before an older one showed up, the bookmark went
// past the older one and it was never read - on the tower 3 of about 98 users'
// transactions were never reported. Now the bookmark only moves past transactions in
// finalized blocks (the chain won't change those; about 13 seconds behind); anything
// newer is re-read every pass, and transactions already handled are skipped without
// fetching them again.

export interface ListedSignature {
  signature: string;
  slot: number;
  err: unknown; // null = succeeded
}

export interface ScanChain {
  /** The wallet's signatures newer than `until` (all of them if undefined), newest first. */
  signatures(wallet: string, until: string | undefined): Promise<ListedSignature[]>;
  /** The transaction, or null if it can't be fetched yet. */
  transaction(signature: string): Promise<{ succeeded: boolean; feePayer: string } | null>;
}

export interface ScanView {
  /** The wallet's blessing slot: only transactions after it count. */
  blessedAtSlot: number;
  /** The slot our view of the windows is from: anything newer waits for the next pass. */
  spansSlot: number;
  /** The newest finalized slot. */
  finalizedSlot: number;
  /** The window a slot belongs to (strictly inside its open span), or null. */
  windowFor(slot: number): number | null;
  /** Already handled (reported or ruled out) - skip without fetching. */
  known(signature: string): boolean;
  /** 49A: how many of this wallet's transactions in `window` are already reported (the
   *  cap counts from there). Left out: no cap. */
  reportedIn?(window: number): number;
  /** 49A: the most that count in a window (ziran-mining's MAX_ATTEMPTS_PER_WINDOW). */
  cap?: number;
  /** 66: in a window confirmed by wallet tallies, a wallet's first `cap` are taken by slot
   *  and, in one slot, by signature (tally.ts tallyOf) - so once the window is full, the
   *  rest of the last counted slot are still fetched: one of them may come first by
   *  signature. The indexer then signs the first `cap` of them all (indexer.ts). */
  tiesAtCap?(window: number): boolean;
  /** The newest slot this wallet has reported in `window` before this pass. */
  lastReportedSlot?(window: number): number;
}

export interface ScanResult {
  /** New candidate facts: succeeded, paid for by the wallet, after its blessing, in a window. */
  candidates: { signature: string; window: number; slot: number }[];
  /** Transactions ruled out for good (failed, before the blessing, outside a window, not paid by the wallet,
   *  or past the wallet's cap in its window - 49A). */
  ruledOut: { signature: string; slot: number }[];
  /** 49A: how many of those were past the cap (never fetched). */
  overCap: number;
  /** The new bookmark, or undefined to keep the old one. */
  bookmark: string | undefined;
  /** How many transactions were fetched (to keep the work visible in tests). */
  fetched: number;
  /** 58C: transactions listed that hadn't been handled before - 0 means the wallet did
   *  nothing new since the last look (the indexer then looks at it less often). */
  unseen: number;
}

export async function scanWallet(chain: ScanChain, wallet: string, bookmark: string | undefined, v: ScanView): Promise<ScanResult> {
  const out: ScanResult = { candidates: [], ruledOut: [], bookmark: undefined, fetched: 0, overCap: 0, unseen: 0 };
  // 49A: per window, what this wallet has reported so far (before this pass, and in it).
  const reported = new Map<number, number>();
  const sofar = (w: number) => reported.get(w) ?? (v.reportedIn ? v.reportedIn(w) : 0);
  const lastSlot = new Map<number, number>();
  const lastOf = (w: number) => lastSlot.get(w) ?? (v.lastReportedSlot ? v.lastReportedSlot(w) : -1);
  const listed = await chain.signatures(wallet, bookmark);
  out.unseen = listed.filter((s) => !v.known(s.signature)).length;
  // Once something can't be settled this pass, the bookmark must not move past it.
  let held = false;
  for (const s of listed.reverse()) { // oldest first
    if (s.slot > v.spansSlot) break; // we don't know its window yet: next pass
    if (!v.known(s.signature)) {
      const window = s.err === null && s.slot > v.blessedAtSlot ? v.windowFor(s.slot) : null;
      if (window === null) {
        out.ruledOut.push({ signature: s.signature, slot: s.slot });
      } else if (v.cap !== undefined && sofar(window) >= v.cap && !(v.tiesAtCap?.(window) && s.slot === lastOf(window))) {
        // 49A: the wallet's window is full - taken oldest first, these come after its first
        // `cap`: not fetched, not reported.
        out.ruledOut.push({ signature: s.signature, slot: s.slot });
        out.overCap++;
      } else {
        out.fetched++;
        const tx = await chain.transaction(s.signature);
        if (!tx) {
          held = true; // not retrievable yet: read it again next pass
          continue;
        }
        // Only a transaction that succeeded and that the wallet paid for (EEEEE).
        if (tx.succeeded && tx.feePayer === wallet) {
          out.candidates.push({ signature: s.signature, window, slot: s.slot });
          reported.set(window, sofar(window) + 1);
          lastSlot.set(window, Math.max(lastOf(window), s.slot));
        }
        else out.ruledOut.push({ signature: s.signature, slot: s.slot });
      }
    }
    if (!held && s.slot <= v.finalizedSlot) out.bookmark = s.signature;
  }
  return out;
}
