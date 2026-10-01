// The stall alarm (decision JJJJJJJJ, dev 2026-10-01).
//
// On the tower's stress run the keepers ran out of SOL, window 5 sat "closing" for nine
// hours, and every watcher still said "all clear": the watcher checks the accounting of
// windows that have settled, so a window that never closes raised nothing. This module
// looks for the clock stopping instead:
//   - a window open past its closing time by more than `stallCloseSecs` (or the next
//     window not opened that long after it may open);
//   - a closed window not settled `settleAfterSecs` after it closed (its reporting
//     deadline plus one window-length);
//   - pairing waiting for more than one window-length (LLLLLLLL: the old price guard
//     could refuse it for hours).
// The test build (60-second windows) uses roomier limits for settling and pairing (4
// minutes): its checks load the machine heavily, and a minute-and-a-half settle there is
// normal (found in the main end-to-end check).
// Each finding is a high-priority phone alert. None of them is a safety breach, so none
// counts toward an automatic pause - people look and act (usually: top up a keeper).
// Reading the chain is free, so this works even when every keeper is out of SOL.

import { Timing } from "./timing";

export interface StallInput {
  now: number;
  windowSecs: number;
  /** The newest window: open (and its closing time), or closed. */
  windowOpen: boolean;
  newestIndex: number;
  closesAt: number;
  /** When the next window may open (when no window is open). */
  nextWindowEarliestAt: number;
  /** The oldest window that hasn't settled yet, if any: closed (not open) and when. */
  unsettled: { index: number; closedAt: number } | null;
  /** Since when pairing has been waiting (a settlement recorded but not paired), or null. */
  pairingWaitingSince: number | null;
}

export interface Stall {
  key: string;
  detail: string;
}

const mins = (s: number) => (s >= 120 ? `${Math.round(s / 60)} minutes` : `${Math.round(s)} seconds`);

export function stalls(x: StallInput, t: Timing): Stall[] {
  const out: Stall[] = [];
  if (x.windowOpen && x.closesAt > 0 && x.now - x.closesAt > t.stallCloseSecs) {
    out.push({ key: `stall-close-${x.newestIndex}`, detail: `window ${x.newestIndex} is ${mins(x.now - x.closesAt)} past its closing time and still open - keepers may be out of SOL or offline` });
  }
  if (!x.windowOpen && x.nextWindowEarliestAt > 0 && x.now - x.nextWindowEarliestAt > t.stallCloseSecs) {
    out.push({ key: `stall-open-${x.newestIndex + 1}`, detail: `window ${x.newestIndex + 1} could have opened ${mins(x.now - x.nextWindowEarliestAt)} ago and hasn't - keepers may be out of SOL or offline` });
  }
  if (x.unsettled && x.now - x.unsettled.closedAt > t.settleAfterSecs) {
    out.push({ key: `stall-settle-${x.unsettled.index}`, detail: `window ${x.unsettled.index} closed ${mins(x.now - x.unsettled.closedAt)} ago and hasn't settled - payouts and deposit refunds are waiting` });
  }
  if (x.pairingWaitingSince !== null && x.now - x.pairingWaitingSince > t.pairingWaitSecs) {
    out.push({ key: "stall-pairing", detail: `pairing has been waiting ${mins(x.now - x.pairingWaitingSince)} (more than a window) - see the keepers' logs for why it's refused` });
  }
  return out;
}
