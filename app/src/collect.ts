// The plain rules behind the recap, the chapter grid and the share card (110A-110G), kept
// free of React and the chain so tests/app-collect.ts can check them.
import { CHAPTER_LENGTHS, chapterOf, type Clock } from "../../client/src";

/** The windows a recap may be about, newest first (110A, 110C): the last one closed, then
 *  the one before it while the last one's roll isn't in yet. None before Genesis's first. */
export function recapCandidates(clock: Clock | null, first: number): number[] {
  if (!clock) return [];
  const last = clock.kind === "window" ? clock.window - 1 : clock.kind === "meditation" ? clock.next - 1 : clock.kind === "complete" ? 5287 : -1;
  return [last, last - 1].filter((w) => w >= first);
}

/** Whether a window was its chapter's last character (110C). */
export function endsChapter(window: number): boolean {
  return !!chapterOf(window)?.last;
}

const startOf = (chapter: number) => CHAPTER_LENGTHS.slice(0, chapter - 1).reduce((a, b) => a + b, 0);

export type CellState = "held" | "drawn" | "locked";
export interface Cell { chapter: number; state: CellState; count: number }

/** The 81 chapters for the collection grid (110D): held (with how many), drawn on this chain
 *  but not held, or not drawn yet - a chapter is drawn once any of its windows from
 *  Genesis's first on has opened (`current` is the window open now, or the next one). */
export function chapterCells(heldChapters: number[], first: number, current: number): Cell[] {
  const counts = new Map<number, number>();
  for (const c of heldChapters) counts.set(c, (counts.get(c) ?? 0) + 1);
  return CHAPTER_LENGTHS.map((len, i) => {
    const chapter = i + 1;
    const from = Math.max(startOf(chapter), first), to = startOf(chapter) + len - 1;
    const count = counts.get(chapter) ?? 0;
    const state: CellState = count > 0 ? "held" : from <= to && from <= current ? "drawn" : "locked";
    return { chapter, state, count };
  });
}

/** A seat of yours in a window: from a seat your NFT still holds, or from its pay record. */
export interface MySeat { number: number; window: number; proofs: number }

/** Whether you helped reveal `window` (110G): one of your NFTs had a seat there with proofs,
 *  as its seat or its pay record shows. A seat with no proofs, or another window's, doesn't
 *  count - so a card can't claim what didn't happen. */
export function helpedReveal(window: number, seats: MySeat[]): { helped: boolean; seats: number; proofs: number; nfts: number[] } {
  const here = new Map<number, number>();
  for (const s of seats) if (s.window === window && s.proofs > 0) here.set(s.number, Math.max(here.get(s.number) ?? 0, s.proofs));
  const nfts = [...here.keys()].sort((a, b) => a - b);
  return { helped: nfts.length > 0, seats: nfts.length, proofs: [...here.values()].reduce((a, b) => a + b, 0), nfts };
}

/** The share card's words (110H, 110I): no price, no amounts, no wallet address. */
export function cardWords(o: { glyph: string; window: number; seatsInWindow: number; nft?: number; site: string }) {
  const n = o.window + 1;
  const ch = chapterOf(o.window)!;
  const inChapter = o.window - startOf(ch.chapter) + 1;
  return {
    headline: `I helped reveal ${o.glyph}`,
    place: `Character ${n.toLocaleString("en-US")} of 5,288 · Chapter ${ch.chapter}, character ${inChapter}`,
    together: `Revealed by ${o.seatsInWindow.toLocaleString("en-US")} seat${o.seatsInWindow === 1 ? "" : "s"}${o.nft ? ` · mine was NFT #${o.nft}` : ""}`,
    text: `I helped reveal ${o.glyph}, character ${n.toLocaleString("en-US")} of the Tao Te Ching's 5,288, on Ziran Protocol. ${o.site}/#/char/${n}`,
  };
}

/** The reveal line through Home's ring (111C, 111F): the last `n` characters revealed, oldest
 *  first - in a meditation, the chapter just completed - and how many dots stand for the
 *  characters still to come (none in a meditation or once Genesis is done). */
export function revealLine(clock: Clock | null, first: number, n: number, dots: number): { left: number[]; right: number } {
  if (!clock || clock.kind === "countdown") return { left: [], right: dots };
  if (clock.kind === "complete") return { left: range(5288 - n, 5288), right: 0 };
  if (clock.kind === "meditation") {
    const done = clock.next - 1;
    const ch = chapterOf(done)!.chapter;
    return { left: range(Math.max(startOf(ch), first, clock.next - n), clock.next), right: 0 };
  }
  const w = clock.window;
  return { left: range(Math.max(first, w - n), w), right: Math.min(dots, 5288 - w - 1) };
}
const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);

/** Links that open X's posting page, a new email and a new text message with the card's
 *  words filled in (111G). They carry words and the link, not the image. */
export function shareLinks(w: { headline: string; text: string }, url: string) {
  const line = w.text.replace(` ${url}`, "");
  const q = (s: string) => encodeURIComponent(s);
  return {
    x: `https://x.com/intent/post?text=${q(line)}&url=${q(url)}`,
    email: `mailto:?subject=${q(`${w.headline} · Ziran Protocol`)}&body=${q(w.text)}`,
    // "sms:?&body=" opens a new message with the text on both iPhone and Android.
    sms: `sms:?&body=${q(w.text)}`,
  };
}
