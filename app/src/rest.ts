// The meditation: the rest between chapters (step 6b-iii; decisions 10M, 10N).
//
// When a chapter's last character has been mined, the next window may not open until the
// meditation has passed (12 hours in production). The chain decides that when the
// chapter's last window closes; this works out, from what the results server reports,
// whether the protocol is resting now, which chapter was just completed, and until when.
// Nothing here touches the page or the network, so tests/relay.ts checks it directly.

/** The glyph shown in the ring during a meditation: 息 (rest, breath). It never appears in
 *  the Tao Te Ching, so it can't be taken for a revealed character (10M). */
export const REST_GLYPH = "息";

export interface Rest {
  /** The chapter just completed, 1 to 81. */
  chapter: number;
  /** When the meditation began (the chapter's last window closed) and when it ends. */
  from: number;
  until: number;
  /** What follows: the next chapter's number, or null after chapter 81 (Genesis is over: the
   *  Eternal Journey follows; in the Eternal Journey the text begins again at chapter 1). */
  next: number | null;
}

/**
 * The meditation in progress, or null.
 * `window` is the latest window (the results server's `current`), `chapters` each chapter's
 * first character's place in the whole text and its length, `nextWindowAt` the earliest
 * moment the next window may open.
 */
export function restOf(
  window: null | { status: string; chapter: number; characterIndex: number | null; closedAt: number },
  chapters: { chapter: number; start: number; length: number }[],
  windowOpen: boolean, nextWindowAt: number, now: number,
): Rest | null {
  if (!window || windowOpen || window.status === "open" || window.characterIndex === null) return null;
  const c = chapters[window.chapter - 1];
  if (!c) return null;
  const total = chapters.reduce((sum, x) => sum + x.length, 0);
  // In the Eternal Journey the text is walked again and again: the place in the text is
  // the window's character number, wrapped.
  const place = total > 0 ? window.characterIndex % total : window.characterIndex;
  if (place !== c.start + c.length - 1) return null; // not a chapter's last character
  if (now >= nextWindowAt) return null; // the meditation has passed; the next window is opening
  return { chapter: c.chapter, from: window.closedAt, until: nextWindowAt, next: c.chapter < chapters.length ? c.chapter + 1 : null };
}

/** How far through the meditation the chain is, 0 to 1. */
export const restElapsed = (r: Rest, now: number): number =>
  r.until <= r.from ? 1 : Math.max(0, Math.min(1, (now - r.from) / (r.until - r.from)));
