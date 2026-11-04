// The clock (81A) and the draws' times (78A), exactly as the program works them out
// (schedule.rs, draws.rs).
import { CHAPTER_LENGTHS, TOTAL_CHARACTERS } from "./text";
import { DRAWS_PER_WINDOW, NFT_SLOT_BASE } from "./constants";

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
  if (prevTickets >= 2 * prevTarget) d = Math.min(255, d + 1);
  else if (2 * prevTickets <= prevTarget) d = Math.max(0, d - 1);
  return Math.max(floor, d - Math.min(gap, 255));
}
