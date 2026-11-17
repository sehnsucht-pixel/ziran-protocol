// The protocol's rules as the chain's genesis record states them (81E, 146C), and the site's
// quick reference written from them - so the reference shows what is deployed, not what was
// typed into the page.

export interface Rules {
  /** The ceiling, in whole ZIRAN. */
  supplyCeiling: number;
  totalCharacters: number;
  totalChapters: number;
  windowSecs: number;
  meditationSecs: number;
  finalClaimSecs: number;
  nftSlotBase: number;
  totalNftSlots: number;
  drawsPerWindow: number;
  ticketsPerNft: number;
  ticketsPerSlotCap: number;
  walletMintsPerWindow: number;
  seatProofCap: number;
  seatBits: number;
  hashOdds: number;
  /** Hash wins, participation, lottery, in basis points. */
  paySplitBps: [number, number, number];
  /** Maturation's start, as a share (0.5), and its period in seconds. */
  maturationStart: number;
  maturationPeriodSecs: number;
  /** ZIRAN burned to transmute, whole ZIRAN. */
  transmuteCost: number;
}

/** Production's rules (the program's constants), for a page not yet connected to a chain. */
export const PRODUCTION_RULES: Rules = {
  supplyCeiling: 100_000_000,
  totalCharacters: 5_288,
  totalChapters: 81,
  windowSecs: 10_800,
  meditationSecs: 43_200,
  finalClaimSecs: 90 * 86_400,
  nftSlotBase: 82,
  totalNftSlots: 215_859,
  drawsPerWindow: 6,
  ticketsPerNft: 10,
  ticketsPerSlotCap: 81,
  walletMintsPerWindow: 1,
  seatProofCap: 50,
  seatBits: 25,
  hashOdds: 64,
  paySplitBps: [6_000, 3_500, 500],
  maturationStart: 0.5,
  maturationPeriodSecs: 70 * 86_400,
  transmuteCost: 233.465941988,
};

const num = (x: any): number => (typeof x === "number" ? x : Number(x?.toString?.() ?? x));

/** The rules from a genesis record as Anchor reads it. A record from before 146C (without the
 *  newer fields) keeps production's for those. */
export function rulesFromGenesis(g: any): Rules {
  const decimals = num(g.ziranDecimals ?? 9);
  const unit = 10 ** decimals;
  return {
    supplyCeiling: num(g.supplyCeilingUnits) / unit,
    totalCharacters: num(g.totalCharacters),
    totalChapters: num(g.totalChapters),
    windowSecs: num(g.windowSecs),
    meditationSecs: num(g.meditationSecs),
    finalClaimSecs: num(g.finalClaimSecs),
    nftSlotBase: num(g.nftSlotBase),
    totalNftSlots: g.totalNftSlots !== undefined ? num(g.totalNftSlots) : PRODUCTION_RULES.totalNftSlots,
    drawsPerWindow: num(g.drawsPerWindow),
    ticketsPerNft: num(g.ticketsPerNft),
    ticketsPerSlotCap: g.ticketsPerSlotCap !== undefined ? num(g.ticketsPerSlotCap) : PRODUCTION_RULES.ticketsPerSlotCap,
    walletMintsPerWindow: g.walletMintsPerWindow !== undefined ? num(g.walletMintsPerWindow) : PRODUCTION_RULES.walletMintsPerWindow,
    seatProofCap: num(g.seatProofCap),
    seatBits: num(g.seatDifficultyBits),
    hashOdds: num(g.hashOdds),
    paySplitBps: [num(g.paySplitBps[0]), num(g.paySplitBps[1]), num(g.paySplitBps[2])],
    maturationStart: num(g.maturationStart) / 1e9,
    maturationPeriodSecs: num(g.maturationPeriodSecs),
    transmuteCost: g.transmuteCostUnits !== undefined ? num(g.transmuteCostUnits) / unit : PRODUCTION_RULES.transmuteCost,
  };
}

const n = (x: number) => x.toLocaleString("en-US");
const pct = (bps: number) => `${bps / 100}%`;
/** A length of time in the reference's words: "3 hours", "12-hour", "6 minutes", "70 days". */
function span(secs: number): string {
  if (secs % 86_400 === 0) return `${secs / 86_400} day${secs === 86_400 ? "" : "s"}`;
  if (secs % 3_600 === 0) return `${secs / 3_600} hour${secs === 3_600 ? "" : "s"}`;
  if (secs % 60 === 0) return `${secs / 60} minute${secs === 60 ? "" : "s"}`;
  return `${secs} seconds`;
}
const hyphened = (s: string) => s.replace(/^(\d+) (\w+?)s?$/, "$1-$2");

/** The How it works quick reference (108), written from the rules. */
export function referenceLines(r: Rules): [string, string][] {
  const offer = r.supplyCeiling / r.totalCharacters;
  const days = Math.floor((r.totalCharacters * r.windowSecs + r.totalChapters * r.meditationSecs) / 86_400);
  const [hash, part, lottery] = r.paySplitBps;
  const startPct = Math.round(r.maturationStart * 100);
  const lastSlots = r.nftSlotBase - r.totalChapters;
  return [
    ["Supply", `at most ${n(r.supplyCeiling)} ZIRAN, all mined; the mint is closed after Genesis`],
    ["Text", `the Tao Te Ching (Wang Bi edition): ${r.totalChapters} chapters, ${n(r.totalCharacters)} characters`],
    ["Windows", `${span(r.windowSecs)} each, one character; a ${hyphened(span(r.meditationSecs))} meditation after each chapter; about ${n(days)} days in all`],
    ["Offered per window", `about ${offer.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ZIRAN`],
    ["NFTs", `at most ${n(r.totalNftSlots)}: ${r.nftSlotBase} − chapter per window, from ${r.nftSlotBase - 1} (chapter 1) to ${lastSlots} (chapter ${r.totalChapters})`],
    ["Draws", `${r.drawsPerWindow} draws a window; at most 1 NFT per ${r.ticketsPerNft} tickets; at most ${r.ticketsPerSlotCap} tickets per NFT slot; at most ${r.walletMintsPerWindow} NFT per wallet per window`],
    ["Seat", `up to ${r.seatProofCap} proofs per NFT per window; each proof's hash matches the character's in its first ${r.seatBits} bits`],
    ["Pay split", `${pct(hash)} hash wins (1 in ${r.hashOdds} per proof, a pool shared by the window's winning proofs), ${pct(part)} participation, ${pct(lottery)} lottery`],
    ["Maturation", `${startPct}% to 100% over ${span(r.maturationPeriodSecs)}, again from ${startPct}% with each new holder`],
    ["After Genesis", `${span(r.finalClaimSecs)} to claim, then the mint is closed for good`],
    ["Upgrades", "bug fixes only, by the dev, for 12 months after mainnet - each one waits 7 days in public before it can apply; then frozen"],
    ["The protocol holds", "nothing: no SOL, no pools, no treasury"],
  ];
}
