// The clock (81A) and the draws' times (78A), exactly as the program works them out
// (schedule.rs, draws.rs).
import { CHAPTER_LENGTHS, TOTAL_CHARACTERS } from "./text";
import { DRAWS_PER_WINDOW, NFT_SLOT_BASE, RETARGET_MAX_CLIMB } from "./constants";

export interface Timing {
  start: number;
  first: number;
  windowSecs: number;
  meditationSecs: number;
}

/** Chapter (1..81) of character i, and whether i is its last; null past the text. */
export function chapterOf(i: number): { chapter: number; last: boolean } | null {
  let end = 0;
  for (let c = 0; c < CHAPTER_LENGTHS.length; c++) {
    end += CHAPTER_LENGTHS[c];
    if (i < end) return { chapter: c + 1, last: i + 1 === end };
  }
  return null;
}

/** The last character (window) of chapter 1..81; null for no such chapter. */
export function chapterLastWindow(chapter: number): number | null {
  if (!Number.isInteger(chapter) || chapter < 1 || chapter > CHAPTER_LENGTHS.length) return null;
  let end = 0;
  for (let c = 0; c < chapter; c++) end += CHAPTER_LENGTHS[c];
  return end - 1;
}

/** Whether a chapter is complete at `now` - its last window ended (116B, 116J) - as the
 *  program decides for transmuting. A chapter wholly before a test build's first window
 *  counts as complete. */
export function chapterComplete(t: Timing, chapter: number, now: number): boolean {
  const last = chapterLastWindow(chapter);
  if (last === null) return false;
  if (last < t.first) return true;
  const end = windowEnd(t, last);
  return end !== null && now >= end;
}

function chaptersFinishedBefore(i: number): number {
  const c = chapterOf(i);
  return c ? c.chapter - 1 : CHAPTER_LENGTHS.length;
}

export function windowStart(t: Timing, i: number): number | null {
  if (i < t.first || i >= TOTAL_CHARACTERS) return null;
  return (
    t.start +
    (i - t.first) * t.windowSecs +
    (chaptersFinishedBefore(i) - chaptersFinishedBefore(t.first)) * t.meditationSecs
  );
}

export function windowEnd(t: Timing, i: number): number | null {
  const s = windowStart(t, i);
  return s === null ? null : s + t.windowSecs;
}

export function genesisEnd(t: Timing): number {
  return windowEnd(t, TOTAL_CHARACTERS - 1)! + t.meditationSecs;
}

export type Clock =
  | { kind: "countdown" }
  | { kind: "window"; window: number }
  | { kind: "meditation"; next: number }
  | { kind: "complete" };

export function clockAt(t: Timing, now: number): Clock {
  if (now < t.start) return { kind: "countdown" };
  if (now >= genesisEnd(t)) return { kind: "complete" };
  let lo = t.first;
  let hi = TOTAL_CHARACTERS - 1;
  while (lo < hi) {
    const mid = lo + Math.ceil((hi - lo) / 2);
    if (windowStart(t, mid)! <= now) lo = mid;
    else hi = mid - 1;
  }
  return now < windowEnd(t, lo)! ? { kind: "window", window: lo } : { kind: "meditation", next: lo + 1 };
}

export function drawSecs(t: Timing): number {
  return t.windowSecs / DRAWS_PER_WINDOW;
}

export function drawIndex(window: number, draw: number): number {
  return window * DRAWS_PER_WINDOW + draw;
}

export function drawTimes(t: Timing, window: number, draw: number): { start: number; end: number } | null {
  const w = windowStart(t, window);
  if (w === null || draw >= DRAWS_PER_WINDOW) return null;
  const s = w + draw * drawSecs(t);
  return { start: s, end: s + drawSecs(t) };
}

export function nftSlotsForChapter(chapter: number): number {
  return NFT_SLOT_BASE - chapter;
}

/** NFT slots in a draw (83C). */
export function slotsInDraw(chapter: number, draw: number): number {
  const s = nftSlotsForChapter(chapter);
  const n = DRAWS_PER_WINDOW;
  return Math.floor(((draw + 1) * s) / n) - Math.floor((draw * s) / n);
}

/** The next draw's difficulty (83I). */
export function retarget(difficulty: number, prevTickets: number, prevTarget: number, gap: number, floor: number): number {
  let d = difficulty;
  const target = Math.max(1, prevTarget);
  if (prevTickets >= 2 * target) {
    // Climb by the overshoot: 2× one bit, 4× two... at most RETARGET_MAX_CLIMB (97B).
    let climb = 0;
    while (climb < RETARGET_MAX_CLIMB && prevTickets >= target * 2 ** (climb + 1)) climb++;
    d = Math.min(255, d + climb);
  } else if (2 * prevTickets <= prevTarget) d = Math.max(0, d - 1);
  return Math.max(floor, d - Math.min(gap, 255));
}

/** Draws strictly between draw indexes `from` and `to` that had NFT slots, up to `limit`
 *  - the quiet draws the retarget eases for (97A); the program's `slotted_between`. */
export function slottedBetween(from: number, to: number, limit: number): number {
  let n = 0;
  for (let idx = from + 1; idx < to && n < limit; idx++) {
    const w = Math.floor(idx / DRAWS_PER_WINDOW);
    const c = chapterOf(w);
    if (!c) break;
    if (slotsInDraw(c.chapter, idx % DRAWS_PER_WINDOW) > 0) n++;
  }
  return n;
}
