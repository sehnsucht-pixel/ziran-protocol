// The text and chapters, from data/chapters.json - the same data the program's
// text_table.rs is generated from.
import chapters from "../../data/chapters.json";

export const TEXT: string[] = Array.from((chapters as any).full_text as string);
export const CHAPTER_LENGTHS: number[] = (chapters as any).chapter_lengths;
export const TOTAL_CHARACTERS = 5_288;
