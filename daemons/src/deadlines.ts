/**
 * Each closed window's own deadlines (72A-72D, dev 2026-10-31), as the program works them out
 * (ziran-mining timing.rs). A window confirmed by wallet tallies gets a reporting deadline that
 * grows with the wallets blessed when it closed, kept in its record (`reporting_deadline_slot`),
 * and a proof time that grows by a quarter as much. A window confirmed per transaction, or
 * closed before 72 (the field is 0), has the flat ones.
 */
import type { Timing } from "./timing";

const num = (x: any): number => (x === undefined || x === null ? 0 : Number(x.toString()));

/** The last slot a closed window accepts votes in. `cfg` is the protocol config record. */
export function reportingDeadline(w: any, cfg: any): number {
  const stored = num(w.reportingDeadlineSlot);
  return stored > 0 ? stored : num(w.closedAtSlot) + num(cfg.reportingGraceSlots);
}

/** How long the reporting deadline runs after the close, in slots. */
export function reportingGrace(w: any, cfg: any): number {
  return reportingDeadline(w, cfg) - num(w.closedAtSlot);
}

/** How long a closed window's winners can be proven after its roll is captured (67D, 72B). */
export function proofGrace(w: any, cfg: any, t: Pick<Timing, "proofGraceSlots" | "tallyProofCapSlots">): number {
  if (!w.tallies) return t.proofGraceSlots;
  const growth = Math.floor(Math.max(0, reportingGrace(w, cfg) - num(cfg.reportingGraceSlots)) / 4);
  return Math.min(t.proofGraceSlots + growth, Math.max(t.tallyProofCapSlots, t.proofGraceSlots));
}
