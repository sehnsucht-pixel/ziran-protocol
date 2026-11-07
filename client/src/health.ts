// Is the protocol moving? (107I, 107J) Read from what the chain keeps: whether windows and
// draws were opened, closed and rolled on time, seats waiting to be paid, burns not yet
// counted and rolls that aged out. It says what was done and how late - not who did it,
// which the chain doesn't record (107J).
import { SETTLE_LOOKBACK, unsettledSeatsIn } from "./chores";
import { readEntries } from "./community";
import { DRAWS_PER_WINDOW } from "./constants";
import { clockAt, drawIndex, drawTimes, windowEnd, windowStart } from "./schedule";
import { SETTLE_AFTER_WINDOWS } from "./turns";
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
  burnsUncounted: number;
}

/** How long a chore may wait past its moment before it counts as late: a tenth of a draw,
 *  at least 20 s and at most 2 minutes (helpers wait up to 15 s for their turn, 107C). */
export function graceSecs(windowSecs: number): number {
  return Math.round(Math.min(120, Math.max(20, windowSecs / DRAWS_PER_WINDOW / 10)));
}

/** A roll is past saving by its own blocks after about 3.4 minutes (32 of them); later it's
 *  re-armed on newer blocks (102B). */
export const ROLL_LIFE_SECS = 200;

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
      items.push({ what: `Window ${w + 1}'s roll`, level: e.rearms > 0 ? "stuck" : now - end > grace + ROLL_LIFE_SECS / 2 ? "late" : "good", detail: e.rearms > 0 ? `re-armed ${e.rearms}×, waiting` : "waiting to be captured" });
    } else {
      items.push({ what: `Window ${w + 1}`, level: e.rearms > 0 ? "late" : "good", detail: e.rearms > 0 ? `closed and rolled (re-armed ${e.rearms}×)` : "closed and rolled" });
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
        items.push({ what: name, level: mine.rearms > 0 ? "stuck" : now - dt.end > grace + ROLL_LIFE_SECS / 2 ? "late" : "good", detail: mine.rearms > 0 ? `roll re-armed ${mine.rearms}×` : "roll waiting" });
      }
    }
  }
  return { level: items.reduce<Level>((a, i) => worst(a, i.level), "good"), items };
}

/** The full check (107I): the quick one, the last `count` closed windows with how late each
 *  closed, seats waiting and burns not counted. */
export async function fullHealth(z: Ziran, now: number, count = 6): Promise<Health> {
  const t = z.timing;
  const quick = await quickHealth(z, now);
  const c = clockAt(t, now);
  const lastClosed = c.kind === "window" ? c.window - 1 : c.kind === "meditation" ? c.next - 1 : c.kind === "complete" ? 5_287 : t.first - 1;
  const grace = graceSecs(t.windowSecs);
  const windows: WindowHealth[] = [];
  let seatsWaiting = 0, seatsWaitingLong = 0;
  if (lastClosed >= t.first) {
    const from = Math.max(t.first, lastClosed - count + 1);
    const entries = await readEntries(z, from, lastClosed);
    for (const e of entries.reverse()) {
      let closedAfter: number | null = null;
      if (e.closedSlot) {
        const bt = await z.conn.getBlockTime(e.closedSlot).catch(() => null);
        if (bt) closedAfter = Math.max(0, bt - windowEnd(t, e.window)!);
      }
      // A roll still on its way in is late only past the same grace the quick check gives it.
      const since = now - windowEnd(t, e.window)!;
      const level: Level =
        !e.closedSlot ? (since > grace ? "late" : "good")
        : !e.rollCaptured ? (e.rearms > 0 ? "stuck" : since > grace + ROLL_LIFE_SECS / 2 ? "late" : "good")
        : e.rearms > 0 || (closedAfter !== null && closedAfter > grace) ? "late" : "good";
      windows.push({ window: e.window, closedAfter, rollCaptured: e.rollCaptured, rearms: e.rearms, level });
    }
    for (let w = lastClosed; w > lastClosed - SETTLE_LOOKBACK && w >= t.first; w--) {
      const n = (await unsettledSeatsIn(z, w)).length;
      seatsWaiting += n;
      if (w <= lastClosed - SETTLE_AFTER_WINDOWS) seatsWaitingLong += n;
    }
  }
  const burnsUncounted = (await z.uncountedBurns()).length;
  // A finished window that wasn't closed and rolled in good time is the newest item to worry about.
  let level = quick.level;
  if (windows[0] && windows[0].level !== "good") level = worst(level, windows[0].level);
  // Seats waiting don't change the level: helpers skip a holder with no ZIRAN account yet
  // (107E), so some can wait for their own holder however well the chores are kept.
  return { level, now: quick.items, windows, seatsWaiting, seatsWaitingLong, burnsUncounted };
}
