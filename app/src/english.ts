// The English meaning, unfolding with the characters (91A, 92F) - as the old site had it
// (v1-final; the old daemons' appviews, removed in 101A): a chapter's English is cut at a word in step with
// the share of its characters revealed, dots stand for the rest, and its English title
// appears once its first character is in. The translation is per chapter
// (data/chapters.json, a composite of public domain sources), not per character. Plain
// functions, so the checks run this very code (tests/app-english.ts).
import chapters from "../../data/chapters.json";
import titles from "./chapter-titles.json";

/** Each chapter's English title, from its own page (app/public/chapters). */
export const CHAPTER_TITLES: string[] = titles as string[];

export interface Unfolding {
  /** The English shown so far. */
  text: string;
  /** How many characters of English are still hidden. */
  hidden: number;
  /** The chapter's English title, once any of it is revealed ("" before). */
  title: string;
}

/** Chapter `chapter` (1..81) with `shown` of its characters revealed. */
export function englishSoFar(chapter: number, shown: number): Unfolding {
  const c = (chapters as any).chapters[chapter - 1];
  const length = c.length as number;
  const english = String(c.english ?? "");
  const n = Math.max(0, Math.min(length, shown));
  let cut = n >= length ? english.length : Math.floor((english.length * n) / length);
  if (cut < english.length) cut = Math.max(0, english.lastIndexOf(" ", cut));
  return { text: english.slice(0, cut), hidden: english.length - cut, title: n > 0 ? CHAPTER_TITLES[chapter - 1] ?? "" : "" };
}

/** Dots for the English still hidden: one for every four letters, at most 40. */
export const hiddenDots = (hidden: number): string => "·".repeat(Math.min(Math.ceil(hidden / 4), 40));
