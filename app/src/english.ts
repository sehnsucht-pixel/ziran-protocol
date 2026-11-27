// The English meaning, unfolding with the characters (91A, 92F, 153): a chapter's English
// comes a clause at a time, each once every one of its characters is revealed - so it never
// runs ahead of them - with dots for the rest; its English title appears once its first
// character is in. The steps are app/src/english-align.json (153A-153C), one map a chapter;
// the translation is per chapter (data/chapters.json, a composite of public domain sources).
// Plain functions, so the checks run this very code (tests/app-english.ts, tests/app-153.ts).
import chapters from "../../data/chapters.json";
import titles from "./chapter-titles.json";
import align from "./english-align.json";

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

/** Each chapter's steps (153): after `chars` characters, the English runs to `cut`. */
export interface Step { chars: number; cut: number }
export const STEPS: Step[][] = (align.chapters as string[][][]).map((steps) => {
  let chars = 0, cut = 0;
  return steps.map(([zh, en]) => {
    chars += [...zh].length;
    if (en) cut += (cut > 0 ? 1 : 0) + en.length;
    return { chars, cut };
  });
});

/** Chapter `chapter` (1..81) with `shown` of its characters revealed. */
export function englishSoFar(chapter: number, shown: number): Unfolding {
  const c = (chapters as any).chapters[chapter - 1];
  const length = c.length as number;
  const english = String(c.english ?? "");
  const n = Math.max(0, Math.min(length, shown));
  let cut = 0;
  if (n >= length) cut = english.length;
  else for (const s of STEPS[chapter - 1] ?? []) { if (s.chars > n) break; cut = s.cut; }
  return { text: english.slice(0, cut), hidden: english.length - cut, title: n > 0 ? CHAPTER_TITLES[chapter - 1] ?? "" : "" };
}

/** Dots for the English still hidden: one for every four letters, at most 40. */
export const hiddenDots = (hidden: number): string => "·".repeat(Math.min(Math.ceil(hidden / 4), 40));
