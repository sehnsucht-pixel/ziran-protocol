// Is the protocol moving? (107I, 107J) Read from what the chain keeps: whether windows and
// draws were opened, closed and rolled on time, seats waiting to be paid, burns not yet
// counted and rolls that aged out. It says what was done and how late - not who did it,
// which the chain doesn't record (107J).
import { SETTLE_LOOKBACK, countUnpaid, unsettledSeatsAll } from "./chores";
import { readEntries } from "./community";
import { DRAWS_PER_WINDOW, SLOT_HASHES_KEPT } from "./constants";
import { ROLL_READY_SLOTS, rollPace, rollTarget } from "./chores";
import { clockAt, drawIndex, drawTimes, windowEnd, windowStart } from "./schedule";
import { SETTLE_AFTER_WINDOWS } from "./turns";
import type { WindowEntry } from "./accounts";
import type { Reader } from "./view";
import type { Ziran } from "./ziran";

/** good: on time. late: past its grace, not done yet. stuck: a roll aged out, or long overdue. */
export type Level = "good" | "late" | "stuck";

export interface HealthItem { what: string; level: Level; detail: string }

export interface WindowHealth {
  window: number;
  /** Seconds from the window's end to its close, if the close's block time is known. */
  closedAfter: number | null;
  rollCaptured: boolean;
  rearms: number;
  level: Level;
  /** About how long after its end its roll could first be captured, in seconds (148C). */
  rollDueAfter: number | null;
}

export interface Health {
  level: Level;
  /** What's happening now: the window and draws under way, the last ones closed. */
  now: HealthItem[];
  /** The last few closed windows. */
  windows: WindowHealth[];
  /** Seats in recently closed windows not yet paid; and those waiting long enough for helpers (107E). */
  seatsWaiting: number;
  seatsWaitingLong: number;
  /** Seats unpaid in windows older than the look-back (138D). */
  seatsOlder: number;
  /** Those seats' windows, and what each waits for (139D): "closing", "its roll", or null - finished,
   *  the seats waiting for their NFT to mine again (85F). */
  olderWindows: OlderWindow[];
  burnsUncounted: number;
  /** The chain's pace the newest opened window measured, in ms a block (148C); null if none. */
  paceMs: number | null;
  /** Whether the seats and burns above were searched for (164C): a public node refuses the
   *  program-wide searches, so there they're 0 and unsearched. */
  searched: boolean;
}
export interface OlderWindow { window: number; seats: number; waiting: "closing" | "its roll" | null }

/** How long a chore may wait past its moment before it counts as late: a tenth of a draw,
 *  at least 20 s and at most 2 minutes (helpers wait up to 15 s for their turn, 107C). */
export function graceSecs(windowSecs: number): number {
  return Math.round(Math.min(120, Math.max(20, windowSecs / DRAWS_PER_WINDOW / 10)));
}

/** How long a roll can be captured, in seconds, at its window's pace (148B): the chain keeps
 *  512 blocks' hashes - about 1.7 minutes at 200 ms a block (3.4 at the old 400 ms).
 *  Uncaptured by then, it ages out with no second roll (115A). */
export function rollLifeSecs(entryPace: number): number {
  return (SLOT_HASHES_KEPT * 1_000) / rollPace(entryPace);
}

/** Milliseconds a block at a pace (slots per 1,000 s), as the site shows it (148C). */
export const msPerBlock = (entryPace: number): number => 1_000_000 / rollPace(entryPace);

/** About how long after its end a window's roll could first be captured (148C), in seconds:
 *  its fixed slot (counted at its pace from its opening) plus the 34 blocks a roll needs. Only
 *  for a window opened at its start; `null` if it wasn't opened. */
export function rollDueSecs(openedSlot: number, openedAt: number, windowEnd: number, windowSecs: number, entryPace: number): number | null {
  if (!openedSlot) return null;
  const slots = rollTarget(openedSlot, 0, windowSecs, entryPace) - openedSlot + ROLL_READY_SLOTS;
  return openedAt + (slots * 1_000) / rollPace(entryPace) - windowEnd;
}

const worst = (a: Level, b: Level): Level => (a === "stuck" || b === "stuck" ? "stuck" : a === "late" || b === "late" ? "late" : "good");
const ago = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);

/** The quick check: the window and draws near now. A few reads; the site's nav runs it,
 *  answered from its shared view of the chain with no reads of its own (114F). */
export async function quickHealth(z: Ziran, now: number, r: Reader = z): Promise<{ level: Level; items: HealthItem[] }> {
  const t = z.timing;
  const c = clockAt(t, now);
  const items: HealthItem[] = [];
  if (c.kind === "countdown") return { level: "good", items: [{ what: "Genesis", level: "good", detail: "hasn't begun" }] };
  const grace = graceSecs(t.windowSecs);
  const current = c.kind === "window" ? c.window : c.kind === "meditation" ? c.next - 1 : 5_287;
  for (let w = Math.max(t.first, current - 1); w <= current; w++) {
    const e = await r.entry(w);
    const start = windowStart(t, w)!, end = windowEnd(t, w)!;
    if (now < end) {
      const late = e.openedSlot === 0 && now - start > grace;
      items.push({ what: `Window ${w + 1}`, level: late ? "late" : "good", detail: e.openedSlot !== 0 ? "open" : late ? `not opened, ${ago(now - start)} after it began` : "opening" });
    } else if (e.closedSlot === 0) {
      items.push({ what: `Window ${w + 1}`, level: now - end > grace ? "late" : "good", detail: `ended ${ago(now - end)} ago, not closed yet` });
    } else if (!e.rollCaptured) {
      // How long since the close is known only roughly here; the full check reads it.
      items.push({ what: `Window ${w + 1}'s roll`, level: now - end > grace + rollLifeSecs(e.pace) / 2 ? "late" : "good", detail: "waiting to be captured" });
    } else {
      items.push({ what: `Window ${w + 1}`, level: e.agedOut ? "stuck" : "good", detail: e.agedOut ? "its roll aged out uncaptured: hash and lottery pay void" : "closed and rolled" });
    }
    for (let d = 0; d < DRAWS_PER_WINDOW; d++) {
      if (z.slotsIn(w, d) === 0) continue;
      const dt = drawTimes(t, w, d)!;
      if (now < dt.start) continue;
      const rec = await r.drawRecord(w, d);
      // Records are reused in rotation (83H): one already holding a later draw says nothing
      // about this one, which has had its day.
      if (rec && rec.inUse && rec.draw.toNumber() > drawIndex(w, d)) continue;
      const mine = rec && rec.inUse && rec.draw.toNumber() === drawIndex(w, d) ? rec : null;
      const name = `Window ${w + 1}, draw ${d + 1}`;
      if (now < dt.end) {
        const late = !mine && e.openedSlot !== 0 && now - dt.start > grace;
        items.push({ what: name, level: late ? "late" : "good", detail: mine ? "open" : late ? "not opened yet" : "opening" });
      } else if (!mine) {
        // Never opened: no tickets could come in. Nothing left to do for it now.
        items.push({ what: name, level: "late", detail: "was never opened, so it took no tickets" });
      } else if (mine.closedSlot.toNumber() === 0) {
        items.push({ what: name, level: now - dt.end > grace ? "late" : "good", detail: `ended ${ago(now - dt.end)} ago, not closed yet` });
      } else if (!mine.rollCaptured) {
        items.push({ what: name, level: now - dt.end > grace + rollLifeSecs(e.pace) / 2 ? "late" : "good", detail: "roll waiting" });
      } else if (mine.rearms > 0) {
        items.push({ what: name, level: "stuck", detail: "its roll aged out uncaptured: no winners, tickets refunded" });
      }
    }
  }
  return { level: items.reduce<Level>((a, i) => worst(a, i.level), "good"), items };
}

/** What the full check keeps between runs (137C): a closed window's close time never changes,
 *  and the scans for seats waiting and burns not counted move slowly. */
export interface HealthCache {
  closeTimes: Map<number, number | null>;
  scannedAt: number;
  seatsWaiting: number;
  seatsWaitingLong: number;
  seatsOlder: number;
  olderWindows: OlderWindow[];
  burnsUncounted: number;
  /** The last windows' entries as last read, and when (152H-C). */
  entries: Map<number, WindowEntry & { window: number }>;
  entriesAt: number;
}
export const newHealthCache = (): HealthCache => ({ closeTimes: new Map(), scannedAt: 0, seatsWaiting: 0, seatsWaitingLong: 0, seatsOlder: 0, olderWindows: [], burnsUncounted: 0, entries: new Map(), entriesAt: 0 });
/** How often the last windows are read again, given a cache (152H-C): the newest come from the
 *  shared view every time; the older ones were closed and rolled long ago and rarely change. */
export const HEALTH_ENTRIES_MS = 10 * 60_000;

/** The last windows' entries (152H-C): with a cache, those the reader already holds (no call),
 *  the rest as last read - read again together every HEALTH_ENTRIES_MS, or when one is missing. */
async function lastEntries(z: Ziran, from: number, to: number, r: Reader, cache: HealthCache | null, nowMs: number): Promise<(WindowEntry & { window: number })[]> {
  if (!cache) return readEntries(z, from, to);
  const held = (w: number) => r.held?.(w);
  let missing = false;
  for (let w = from; w <= to; w++) if (!held(w) && !cache.entries.has(w)) missing = true;
  if (missing || nowMs - cache.entriesAt >= HEALTH_ENTRIES_MS) {
    cache.entries = new Map((await readEntries(z, from, to)).map((e) => [e.window, e]));
    cache.entriesAt = nowMs;
  }
  const out: (WindowEntry & { window: number })[] = [];
  for (let w = from; w <= to; w++) { const h = held(w); out.push(h ? { ...h, window: w } : cache.entries.get(w)!); }
  return out;
}
/** How often the full check scans for seats waiting and burns not counted, given a cache (137C). */
export const HEALTH_SCAN_MS = 5 * 60_000;

/** The full check (107I): the quick one, the last `count` closed windows with how late each
 *  closed, seats waiting and burns not counted. With a reader (the site's shared view) and a
 *  cache, it asks the chain only for what the view doesn't hold and what may have changed
 *  (137C); without them, it reads everything, as before. */
export async function fullHealth(z: Ziran, now: number, count = 6, r: Reader = z, cache: HealthCache | null = null, nowMs = Date.now(), search = true): Promise<Health> {
  const t = z.timing;
  const quick = await quickHealth(z, now, r);
  const c = clockAt(t, now);
  const lastClosed = c.kind === "window" ? c.window - 1 : c.kind === "meditation" ? c.next - 1 : c.kind === "complete" ? 5_287 : t.first - 1;
  const grace = graceSecs(t.windowSecs);
  const windows: WindowHealth[] = [];
  let seatsWaiting = 0, seatsWaitingLong = 0, seatsOlder = 0;
  let olderWindows: OlderWindow[] = [];
  if (lastClosed >= t.first) {
    const from = Math.max(t.first, lastClosed - count + 1);
    const entries = await lastEntries(z, from, lastClosed, r, cache, nowMs);
    for (const e of entries.reverse()) {
      let closedAfter: number | null = null;
      if (e.closedSlot) {
        // A close's block time never changes: asked once (137C).
        const known = cache?.closeTimes.get(e.closedSlot);
        const bt = known !== undefined && known !== null ? known : await z.conn.getBlockTime(e.closedSlot).catch(() => null);
        if (cache && bt) cache.closeTimes.set(e.closedSlot, bt);
        if (bt) closedAfter = Math.max(0, bt - windowEnd(t, e.window)!);
      }
      // A roll still on its way in is late only past the same grace the quick check gives it.
      const since = now - windowEnd(t, e.window)!;
      const level: Level =
        !e.closedSlot ? (since > grace ? "late" : "good")
        : !e.rollCaptured ? (since > grace + rollLifeSecs(e.pace) / 2 ? "late" : "good")
        : e.agedOut ? "stuck" : closedAfter !== null && closedAfter > grace ? "late" : "good";
      windows.push({ window: e.window, closedAfter, rollCaptured: e.rollCaptured, rearms: e.rearms, level, rollDueAfter: rollDueSecs(e.openedSlot, e.openedAt, windowEnd(t, e.window)!, t.windowSecs, e.pace) });
    }
    if (!search) {
      seatsWaiting = 0; seatsWaitingLong = 0; seatsOlder = 0; olderWindows = [];
    } else if (!cache || nowMs - cache.scannedAt >= HEALTH_SCAN_MS) {
      // One scan of every unpaid seat (138D), counted by how long each has waited - the
      // look-back's windows as before, and the older ones it used to miss.
      const unpaid = await unsettledSeatsAll(z);
      const u = countUnpaid(unpaid, lastClosed, SETTLE_LOOKBACK, SETTLE_AFTER_WINDOWS);
      seatsWaiting = u.waiting;
      seatsWaitingLong = u.waitingLong;
      seatsOlder = u.older;
      // Which windows they're in, and what each waits for (139D).
      const counts = new Map<number, number>();
      for (const s of unpaid) if (s.window <= lastClosed - SETTLE_LOOKBACK) counts.set(s.window, (counts.get(s.window) ?? 0) + 1);
      olderWindows = [];
      for (const [w, n] of [...counts].sort((a, b) => a[0] - b[0])) {
        const e = await r.entry(w);
        olderWindows.push({ window: w, seats: n, waiting: e.closedSlot === 0 ? "closing" : !e.rollCaptured ? "its roll" : null });
      }
    } else {
      seatsWaiting = cache.seatsWaiting;
      seatsWaitingLong = cache.seatsWaitingLong;
      seatsOlder = cache.seatsOlder;
      olderWindows = cache.olderWindows;
    }
  }
  // The scans run every HEALTH_SCAN_MS with a cache (137C), every time without one.
  let burnsUncounted: number;
  if (!search) {
    burnsUncounted = 0;
  } else if (!cache || nowMs - cache.scannedAt >= HEALTH_SCAN_MS) {
    // 154G: no reads of its own when the shared reading shows none can be waiting.
    burnsUncounted = r.noBurnsWaiting?.() === true ? 0 : (await z.uncountedBurns()).length;
    if (cache) Object.assign(cache, { scannedAt: nowMs, seatsWaiting, seatsWaitingLong, seatsOlder, olderWindows, burnsUncounted });
  } else {
    burnsUncounted = cache.burnsUncounted;
  }
  // A finished window that wasn't closed and rolled in good time is the newest item to worry about.
  let level = quick.level;
  if (windows[0] && windows[0].level !== "good") level = worst(level, windows[0].level);
  // Seats waiting don't change the level: helpers skip a holder with no ZIRAN account yet
  // (107E), so some can wait for their own holder however well the chores are kept.
  // The pace the newest opened window measured (148C): the current one, else the last closed.
  let paceMs: number | null = null;
  for (const w of [c.kind === "window" ? c.window : -1, lastClosed]) {
    if (w < t.first || paceMs !== null) continue;
    const e = await r.entry(w);
    if (e.openedSlot && e.pace) paceMs = msPerBlock(e.pace);
  }
  return { level, now: quick.items, windows, seatsWaiting, seatsWaitingLong, seatsOlder, olderWindows, burnsUncounted, paceMs, searched: search };
}
