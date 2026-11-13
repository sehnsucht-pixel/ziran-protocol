// When the site scans the chain for your tickets (126J, 135B). A scan is the costliest kind of
// call (getProgramAccounts); the meter found it run after every ticket sent. Tickets this page
// sent are shown as waiting at once; the chain numbers them, and the numbers decide the draw,
// so the scan runs when their draw ends.

/** A ticket this page sent since the last scan: its address, its draw, and when the draw ends
 *  (chain seconds). */
export interface SentTicket { key: string; w: number; d: number; end: number }

/** Seconds after a draw's end before its tickets are scanned for. */
export const AFTER_DRAW_SECS = 5;
/** The backstop: a scan at least this often, for tickets from another tab or device. */
export const BACKSTOP_MS = 10 * 60_000;

/** Whether to scan now: something of ours changed (`dirty`), the backstop is due, or a draw
 *  we sent to has ended. */
export function scanDue(dirty: boolean, scannedAt: number, nowMs: number, sent: SentTicket[], chainSecs: number): boolean {
  return dirty || nowMs - scannedAt > BACKSTOP_MS || sent.some((s) => chainSecs >= s.end + AFTER_DRAW_SECS);
}

/** After a scan: the sent tickets still to show - not found yet, in a draw not yet ended. */
export function stillPending(sent: SentTicket[], found: Set<string>, chainSecs: number): SentTicket[] {
  return sent.filter((s) => !found.has(s.key) && chainSecs < s.end + AFTER_DRAW_SECS);
}

/** The sent tickets not in the last scan, as "Your tickets" shows them: waiting, not numbered yet. */
export function pendingTickets(sent: SentTicket[], found: Set<string>) {
  return sent.filter((s) => !found.has(s.key)).map((s) => ({ key: s.key, window: s.w, draw: s.d, number: -1, of: null, slots: null, state: "waiting" as const }));
}
