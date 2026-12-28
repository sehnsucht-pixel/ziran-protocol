// Start here's figures and its line about right now (177B). Pure, for the tests.
// Costs measured on mainnet, 2026-12-27: two mints, a day's tickets, and the chain's rent by size.

/** SOL to begin with: the mining key's 0.05 (142D) and a little in the wallet itself. */
export const START_SOL = 0.06;
export const COSTS: [string, string][] = [
  ["A ticket", "about 0.0006 SOL, back after its draw"],
  ["Each NFT you win", "about 0.0033 SOL, which stays with the NFT"],
  ["Once, the first time", "about 0.002 SOL, for your accounts on the chain"],
  ["Each transaction", "about 0.000006 SOL"],
];

/** Tries for one ticket at the 8-bit floor, and a laptop's browser on all its threads (both measured 2026-11-04). */
const TRIES_AT_8 = 123;
const BROWSER_TRIES = 20;

/** About how long `n` tickets take a laptop's browser, in words. */
export function browserTime(n: number, bits: number): string {
  const m = (n * TRIES_AT_8 * 2 ** (bits - 8)) / BROWSER_TRIES / 60;
  if (m < 1.5) return "a minute";
  return m < 90 ? `${Math.round(m)} minutes` : `${Math.round(m / 60)} hours`;
}

/** Right now, for someone deciding whether to begin. */
export function rightNow(s: { chapter: number | null; draw?: { tickets: number; bits: number; slots: number }; perNft: number }): string | null {
  if (s.chapter !== null) return `It's the pause between chapters: no draws until chapter ${s.chapter} begins. A good time to set up.`;
  if (!s.draw || s.draw.slots === 0) return null;
  const { tickets, bits } = s.draw;
  const who = tickets === 0 ? `Nobody has entered this draw yet. If it stays that way, ${s.perNft} tickets of your own win an NFT for certain.`
    : `${tickets.toLocaleString()} ticket${tickets === 1 ? " is" : "s are"} in this draw so far.`;
  return `${who} At today's difficulty, ${s.perNft} tickets take a laptop's browser about ${browserTime(s.perNft, bits)}.`;
}
