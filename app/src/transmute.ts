// Transmuting an NFT (116A-116L), the site's rules: whether its holder can now, what the
// page says, and where its opened art is. The program decides; this only says the same.
import { TRANSMUTE_COST_UNITS } from "../../client/src/constants";

/** The cost in ZIRAN, for words: about 233.47. */
export const TRANSMUTE_COST = Number(TRANSMUTE_COST_UNITS) / 1e9;
export const TRANSMUTE_COST_WORDS = `about ${TRANSMUTE_COST.toFixed(2)} ZIRAN`;

/** A transmuted NFT's still in the transmuted art folder (116I), or null before that
 *  folder is uploaded (the play build). The folder is `transmuteart.ts`'s. */
export function transmutedStill(chapter: number, art: string): string | null {
  return art ? `${art.trim().replace(/\/$/, "")}/${chapter}.jpg` : null;
}
/** Its opened page, the NFT's animated part. */
export function transmutedPage(chapter: number, art: string): string | null {
  return art ? `${art.trim().replace(/\/$/, "")}/${chapter}.html` : null;
}

export interface TransmuteFacts {
  chapter: number;
  transmuted: boolean;
  burned: boolean;
  /** The chapter's last window has ended (116J). */
  complete: boolean;
  /** The holder's ZIRAN, in base units. */
  balance: bigint;
}

/** Whether the holder can transmute now, and the line the page shows. */
export function transmuteState(f: TransmuteFacts): { can: boolean; line: string } {
  if (f.burned) return { can: false, line: "Burned: it can't be transmuted." };
  if (f.transmuted) return { can: false, line: "Transmuted: it shows its chapter opened." };
  if (!f.complete) return { can: false, line: `Can be transmuted after chapter ${f.chapter} is complete - once its last character is revealed.` };
  if (f.balance < TRANSMUTE_COST_UNITS) return { can: false, line: `Transmuting burns ${TRANSMUTE_COST_WORDS}; this wallet has less.` };
  return { can: true, line: `Chapter ${f.chapter} is complete: this NFT can be transmuted.` };
}
