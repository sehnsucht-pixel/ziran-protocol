// What the results server (daemons/src/dashboard.ts) returns. Big numbers arrive as
// text so nothing is rounded on the way; format.ts turns them into readable values.

export interface Operator {
  name: string;
  kind: "keeper" | "indexer";
  address: string;
  status: string;
  stake: string;
  uptime: number;
  heartbeatAgo: number;
  balance: string;
  onDuty: boolean;
  watcher: { ok: boolean; problems: string[]; checkedAt: number; windowsCheckedUpTo: number } | null;
}

export interface Pool {
  name: string;
  open: boolean;
  taoReserve: string;
  quoteReserve: string;
  quoteDecimals: number;
  price: number | null;
  lpSupply: string;
  /** TAO's dollar price in this pool (TAO/SOL through SOL's Pyth price), or null. */
  priceUsd: number | null;
  /** Every swap fee ever charged, by the token paid in: quote = buys, TAO = sells. */
  feesQuote: string;
  feesTao: string;
  /** The protocol's operations share of fees, in the quote token (paid out + owed). */
  opsQuote: string;
}

/** Swaps by simulated user type (decision HHHHHHHH), in whole tokens. */
export interface TraderTotals {
  swaps: number;
  buys: number;
  sells: number;
  solSpent: number;
  taoBought: number;
  taoSold: number;
  solReceived: number;
  /** Trades in TAO/USDC (absent in runs from before simulated users traded it). */
  usdcSpent?: number;
  usdcReceived?: number;
}

/** A simulation's view of the two pools (piece 3): how far apart their dollar prices have
 *  been (0.05 = 5%), and what simulated arbitrage took out of the pools. */
export interface SimMarket {
  gapNow: number | null;
  gapMedian: number | null;
  gapRecent: number | null;
  gapSamples: number;
  arbitrage: { roundTrips: number; usdIn: number; profitUsd: number };
}

export interface State {
  now: number;
  slot: number;
  servedAt: number;
  build: { testTiming: boolean; windowSecs: number; meditationSecs: number; speed?: "production" | "sim-10x" | "test" };
  protocol: {
    phase: string;
    paused: boolean;
    pauseSignals: number;
    ammPaused: boolean;
    woundDown: boolean;
    windowOpen: boolean;
    nextWindowIndex: number;
    nextWindowEarliestAt: number;
    genesisStartsAt: number;
    windowsSettled: number;
    charactersRevealed: number;
    totalCharacters: number;
    blessedWallets: number;
    rotationSize: number;
    blessingSol: string;
    accelerationSol: string;
  };
  current: null | {
    index: number;
    status: string;
    chapter: number;
    ceremonial: boolean;
    openedAt: number;
    closesAt: number;
    closedAt: number;
    participants: number;
    blessingSlots: number;
    blessingsUsed: number;
    factsConfirmed: number;
    hashWinners: number;
    character: string;
    characterIndex: number | null;
  };
  supply: { supply: string; minted: string; cap: string; burns: { chapters: string; protocol: string; claims: string } };
  pools: Pool[];
  treasury: null | {
    pendingSol: string;
    solReserve: string;
    usdcReserve: string;
    waitingRoomTao: string;
    settlementsRecorded: number;
    settlementsPaired: number;
    conversionsDone: number;
    keeperRequiredStake: string;
    indexerRequiredStake: string;
    chaptersEnded: number;
    chaptersBurned: number;
    /** The deposit float (MMMMMMMM), or null before it's set up. */
    float: null | { balance: string; toppedUp: string; reimbursed: string; shortfalls: number };
  };
  feeBps: number;
  solUsd: number | null;
  sim: null | { scenario: string; label: string; note: string; seed: number; updatedAt: number; window: number; users: number; trades: Record<string, TraderTotals> | null; market?: SimMarket | null };
  keepers: Operator[];
  indexers: Operator[];
  proposals: {
    id: number;
    param: string;
    value: string;
    status: string;
    votesFor: string;
    votesAgainst: string;
    voters: number;
    eligible: number;
    votingEndsAt: number;
    executableAt: number;
    proposer: string;
  }[];
}

export interface WindowRow {
  idx: number;
  chapter: number;
  character: string;
  ceremonial: number;
  participants: number;
  hash_winners: number;
  facts: number;
  blessings: number;
  blessing_slots: number;
  minted: string;
  expected: string;
  lottery_winner: number;
  opened_at: number;
  closed_at: number;
}

export interface Snapshot {
  at: number;
  supply: string;
  minted: string;
  burned: string;
  sol_price: number | null;
  usdc_price: number | null;
  pending_sol: string;
  blessed: number;
  windows_settled: number;
  sol_usd: number | null;
}

/** Trading volume (decisions FFFFFFFF/GGGGGGGG), worked out from the pools' fee totals. */
export interface Trading {
  /** Base units, exact: TAO/SOL buys (SOL in) and sells (TAO in), and TAO/USDC the same. */
  totals: { solPoolQuoteIn: string; solPoolTaoIn: string; usdcPoolQuoteIn: string; usdcPoolTaoIn: string };
  since: number | null;
  /** Per settled window, in whole tokens; usd is null without a SOL price. */
  windows: { idx: number; solIn: number; solPoolTaoIn: number; usdcIn: number; usdcPoolTaoIn: number; usd: number | null }[];
}

export interface History {
  windows: WindowRow[];
  snapshots: Snapshot[];
  trading: Trading;
}

export interface Alert {
  at: number;
  from: string;
  key: string;
  title: string;
  priority: "default" | "high" | "urgent";
  message: string;
}

export async function get<T>(path: string): Promise<T> {
  const r = await fetch(path, { cache: "no-store" });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
  return (await r.json()) as T;
}
