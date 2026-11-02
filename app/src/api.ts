// What the results server (daemons/src/dashboard.ts) returns. Big numbers arrive as
// text so nothing is rounded on the way; format.ts turns them into readable values.
import { apiUrl } from "./site";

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
  /** A keeper (28B): on the duty list - a founding keeper, or one that has served its 14
   *  days of seasoning. If not, the seconds until those 14 days are up (0: they are, and
   *  it joins once its uptime is at 90%). */
  seasoned?: boolean;
  seasonsIn?: number;
  /** A keeper (30B): taken off the duty list after a day without heartbeats; it goes
   *  back on with its next one. */
  stoodDown?: boolean;
  watcher: { ok: boolean; problems: string[]; checkedAt: number; windowsCheckedUpTo: number } | null;
  /** The wallet named as its withdrawal address: the only one that can leave and withdraw. */
  owner: string;
  /** Once it has left: when its stake can be withdrawn (chain time); 0 otherwise. */
  unlocksAt: number;
  /** 75A/75B: when the program marked its stake short of the requirement (chain time; 0:
   *  not marked), and when its pay stops unless it is topped up (0: not marked). */
  underfundedSince?: number;
  payStopsAt?: number;
  /** An indexer: the address it has recorded on the chain for keepers to read it at
   *  ("" if none yet), and whether it answers there when the site asks (null: not asked yet). */
  endpoint?: string;
  readable?: { ok: boolean; why: string; at: number } | null;
  /** An indexer (13K-13M). `uptime` is its uptime FOR PAY: periods with its heartbeat sent
   *  and reached by a majority of the keepers on duty; this is by heartbeats alone. */
  heartbeatUptime?: number;
  /** Reached by a majority of the keepers on duty in the period under way / the one before;
   *  how many have marked it so far this period; strikes standing for false reports (3 take the stake). */
  reachedNow?: boolean;
  reachedBefore?: boolean;
  marksNow?: number;
  strikes?: number;
}

/** What becoming an operator takes right now (GET /api/operator-plan), in lamports. */
export interface OperatorPlan {
  role: "keeper" | "indexer";
  stake: number;
  deposits: number;
  running: number;
  working: number;
  measured: boolean;
  total: number;
  toRegister: number;
  windowSecs: number;
  practice: boolean;
}

/** The operator download (GET /api/download). */
export interface Download {
  ready?: false;
  file?: string;
  bytes?: number;
  sha256?: string;
  version?: string;
  builtAt?: string;
}

export interface Pool {
  name: string;
  open: boolean;
  ziranReserve: string;
  quoteReserve: string;
  quoteDecimals: number;
  price: number | null;
  lpSupply: string;
  /** ZIRAN's dollar price in this pool (ZIRAN/SOL through SOL's Pyth price), or null. */
  priceUsd: number | null;
  /** Every swap fee ever charged, by the token paid in: quote = buys, ZIRAN = sells. */
  feesQuote: string;
  feesZiran: string;
  /** The protocol's operations share of fees, in the quote token (paid out + owed). */
  opsQuote: string;
  /** The protocol's own LP units in this pool (the rest belongs to other providers). */
  protocolLp: string;
}

/** Swaps by simulated user type (decision HHHHHHHH), in whole tokens. */
export interface TraderTotals {
  swaps: number;
  buys: number;
  sells: number;
  solSpent: number;
  ziranBought: number;
  ziranSold: number;
  solReceived: number;
  /** Trades in ZIRAN/USDC (absent in runs from before simulated users traded it). */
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
  arbitrage: {
    roundTrips: number; usdIn: number; profitUsd: number;
    /** 47F: the fees the protocol's pools earned from arbitrage (and from every trade), what
     *  the protocol's own liquidity earned of them, the operators' part; round trips through the outside pool. */
    feesUsd?: number | null; allFeesUsd?: number | null; protocolOwnedUsd?: number | null; operatorsUsd?: number | null; withOutside?: number;
  };
  /** 47F: the outside pool (a practice-only market the protocol doesn't own). */
  outside?: {
    open: boolean; priceUsd: number | null; gapNow: number | null; gapMedian: number | null; gapSamples: number;
    providers: number; traders: number; traderSwaps: number; traderBuys: number; reserves: { ziran: number; sol: number } | null; solBoughtWith: number;
  } | null;
}

export interface State {
  now: number;
  slot: number;
  servedAt: number;
  build: { testTiming: boolean; windowSecs: number; meditationSecs: number; speed?: "production" | "sim-10x" | "test" | "devnet" };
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
    /** Percent of the protocol's own fees that pays for operations, and how that is split. */
    opsSharePct: number;
    opsSplit: { treasuryPct: number; keeperPct: number; indexerPct: number };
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
    /** 66: counted one wallet at a time (left out by older servers). */
    tallies?: boolean;
    /** 70A: attempts counted so far, either way (a tally window's factsConfirmed stays 0). */
    attemptsCounted?: number;
    character: string;
    characterIndex: number | null;
  };
  supply: {
    supply: string; minted: string; cap: string; burns: { chapters: string; protocol: string; claims: string };
    /** Where every ZIRAN in existence is, in base units; the parts add up to `supply`.
     *  `usdcQueue` is protocol ZIRAN waiting for USDC before it can go into the ZIRAN/USDC
     *  pool; `wallets` is the rest - what people hold. */
    where?: { pools: { name: string; ziran: string }[]; waitingRoom: string; usdcQueue: string; operatorPools: string; burnVault: string; wallets: string };
  };
  pools: Pool[];
  treasury: null | {
    pendingSol: string;
    solReserve: string;
    usdcReserve: string;
    waitingRoomZiran: string;
    settlementsRecorded: number;
    settlementsPaired: number;
    conversionsDone: number;
    keeperRequiredStake: string;
    indexerRequiredStake: string;
    chaptersEnded: number;
    chaptersBurned: number;
    /** The deposit float (MMMMMMMM), or null before it's set up. */
    float: null | {
      /** 52G: its address (a gift is a plain SOL transfer to it), and the rent of every record
       *  opened in the busiest window so far (lamports). Missing from a server before 52G. */
      address?: string; busiestWindow?: number;
      balance: string; toppedUp: string; reimbursed: string; shortfalls: number;
    };
    keeperStakeRateBps: number;
    indexerStakeRateBps: number;
    keeperUptimeBps: number;
    indexerUptimeBps: number;
    /** Lamports refunded to a keeper per counted transaction (decision 17C). */
    keeperRefundLamports: number;
  };
  feeBps: number;
  solUsd: number | null;
  /** The protocol's assets per ZIRAN, in dollars (null until SOL has a price). */
  backing: null | {
    solPriceUsd: number | null; source: "pools" | "pyth" | null; protocolLpSol: string; protocolLpUsdc: string; reserveSol: string;
    reserveUsdc: string; reservesUsd: number | null; liquidityUsd: number | null; totalUsd: number | null; perZiranUsd: number | null;
  };
  sim: null | { scenario: string; label: string; note: string; seed: number; updatedAt: number; window: number; users: number; trades: Record<string, TraderTotals> | null; market?: SimMarket | null; bots?: SimBots | null };
  keepers: Operator[];
  indexers: Operator[];
  /** The next proposal's number, and for each setting the number of its open proposal (0 = none). */
  governance?: null | { nextProposalId: number; openByParam: number[] };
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
    /** Only wallets blessed before this slot may vote on it. */
    createdSlot?: number;
    createdAt?: number;
  }[];
}

export interface WindowRow {
  idx: number;
  chapter: number;
  character: string;
  ceremonial: number;
  participants: number;
  hash_winners: number;
  /** Attempts counted (for a tally window, filled in once its books are closed). */
  facts: number;
  /** 1 = counted one wallet at a time (66); null on servers before it. */
  tallies?: number | null;
  /** 71F: in a tally window, wallets listed but left without a confirmed tally (they earned nothing). */
  missed?: number | null;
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
  backing?: number | null;
}

/** Trading volume (decisions FFFFFFFF/GGGGGGGG), worked out from the pools' fee totals. */
export interface Trading {
  /** Base units, exact: ZIRAN/SOL buys (SOL in) and sells (ZIRAN in), and ZIRAN/USDC the same. */
  totals: { solPoolQuoteIn: string; solPoolZiranIn: string; usdcPoolQuoteIn: string; usdcPoolZiranIn: string };
  since: number | null;
  /** Per settled window, in whole tokens; usd is null without a SOL price. */
  windows: { idx: number; solIn: number; solPoolZiranIn: number; usdcIn: number; usdcPoolZiranIn: number; usd: number | null }[];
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

/** 52A: the results server's own address when the page is hosted elsewhere (set when the
 *  page is built: VITE_ZIRAN_API=https://...); empty when the server serves the page itself. */
export const API_BASE: string = String((import.meta as any).env?.VITE_ZIRAN_API ?? "");

/** A server path, at the results server's address. */
export const at = (path: string) => apiUrl(API_BASE, path);

export async function get<T>(path: string): Promise<T> {
  const r = await fetch(at(path), { cache: "no-store" });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
  return (await r.json()) as T;
}

// ---- the app's views (daemons/src/appviews.ts)

export interface Chapter {
  chapter: number;
  start: number;
  length: number;
  /** Characters of this chapter revealed so far. */
  revealed: number;
  title: string;
  /** The revealed characters only. */
  text: string;
  /** The English meaning, unfolding in step with the characters. */
  english: string;
  englishHidden: number;
}

export interface Period {
  windows: number;
  participating: number;
  hashWinners: number | null;
  attempts: number;
  avgAttempts: number | null;
  newBlessings: number;
  slots: number;
}

export interface AppInfo {
  constants: {
    /** How fast this build's clock runs against production (10 in the 10x build). */
    pace: number;
    /** A "day" at this build's pace, in seconds. */
    daySecs: number;
    rewardPerCharacter: string;
    splitBps: { treasury: number; hash: number; participation: number; lottery: number };
    blessingLamports: string;
    maxBlessedWallets: number;
    maturation: { start: string; one: string; periodSecs: number; bonus: string; baseCostLamports: string; stepNum: string; stepDen: string; max: number; cooldownSecs: number };
    oddsDenominator: number;
    /** 49B: a wallet's transactions that count in one window, at most (the genesis record). */
    maxAttemptsPerWindow?: number;
    windowSecs: number;
    meditationSecs: number;
    totalCharacters: number;
    totalChapters: number;
    burnFloor: string;
    governance: {
      bondLamports: string; quorumBps: number; bondRefundMinForBps: number; windDownBps: number; votingSecs: number; timelockSecs: number;
      yearSecs: number; activitySecs: number; bounds: Record<string, [number, number]>;
    };
  };
  community: {
    blessed: number;
    activeWeek: number;
    avgSecsSinceBlessing: number | null;
    accelerations: number;
    periods: { window: Period | null; day: Period; week: Period; month: Period };
    demographics: null | { casual: number; active: number; intense: number; walletWindows: number };
    lifetime: { attempts: number; hashWins: number; lotteries: number; windows: number };
    slots: { offered: number; used: number; left: number };
    holders: { wallets: number; tiers: { t1000: number; t100: number; t10: number; any: number }; top: number; average: number; median: number; gini: number | null; total: string };
    /** Settled windows whose wallet records didn't add up to the window's totals. */
    incompleteWindows: number;
    ziranReceived: string;
    ziranPerSolGiven: number | null;
  };
  chapters: { finished: number; avgSecs: number | null; fastest: { chapter: number; secs: number } | null; slowest: { chapter: number; secs: number } | null };
}

export interface WalletFact {
  sig: string;
  slot: number;
  votes: number;
  confirmed: boolean;
  resolved: boolean;
  won: boolean | null;
}

/** 70B: a wallet in a window counted one wallet at a time. */
export interface WalletTallyView {
  /** While the window is open: the transactions the indexers have seen so far (null if none answers). */
  seen: { sig: string; slot: number }[] | null;
  /** After close: the tally the keepers are voting on (the confirmed one, else the most voted). */
  record: null | { attempts: number; votes: number; confirmed: boolean; versions: number };
  /** The list behind the confirmed tally, in counted order, each with its guess once rolled. */
  entries: { sig: string; slot: number; guess: number | null; match: boolean | null }[] | null;
  target: number | null;
  rolled: boolean;
  /** Whether any counted entry matches the target (null before the roll or without the list). */
  matched: boolean | null;
  /** Whether a match has been proven on the chain (the win counts only then). */
  proven: boolean;
}

export interface WalletView {
  address: string;
  sol: string;
  wrappedSol: string;
  ziran: string;
  usdc: string;
  /** Whether the wallet has an account for each token yet. */
  hasZiranAccount?: boolean;
  hasUsdcAccount?: boolean;
  /** Whether the wallet has an account for each pool's LP units yet, by pool name. */
  lpAccounts?: Record<string, boolean>;
  /** How the wallet voted on proposals still being voted on, by proposal number. */
  votes?: Record<string, { support: boolean; weight: number }>;
  /** The number of the wallet's own open proposal, or 0. */
  openProposal?: number;
  lp: { pool: string; quoteDecimals: number; lp: string; lpSupply: string; ziran: string; quote: string }[];
  blessing: null | {
    blessedAt: number;
    blessedAtSlot?: number;
    blessedInWindow: number;
    accelerations: number;
    lastAccelerationAt: number;
    lastMinedAt: number;
    /** 0.5 to 1. */
    maturation: number;
    fullyMaturedAt: number;
    /** `afterLamports`: what the one after this would cost (left out when this is the last). */
    nextAcceleration: { available: boolean; why?: string; at?: number; costLamports?: string; afterLamports?: string };
    solGiven: string;
    voteWeight: number;
  };
  current: null | {
    window: number;
    status: string;
    attempts: number;
    counted: boolean;
    won: boolean | null;
    votesNeeded: number;
    committee: number;
    facts: WalletFact[];
    factCount: number;
    counting?: "wallet" | "transaction";
    tally?: WalletTallyView | null;
    /** 70B: the window before, while it is still being counted one wallet at a time (the
     *  next window opens the moment one closes). */
    previous?: null | { window: number; status: string; attempts: number; committee: number; votesNeeded: number; deadlineSlot?: number | null; graceSlots?: number | null; tally: WalletTallyView };
  };
  totals: { windows: number; attempts: number; hashWinWindows: number; lotteryWins: number; gross: string; matured: string; rank: number | null; miners: number };
  recent: {
    window: number; chapter: number; character: string; closedAt: number; attempts: number; won: boolean; lottery: boolean;
    maturation: number; gross: string | null; matured: string | null; participants: number; hashWinners: number; complete: boolean;
  }[];
  lastFacts: null | { window: number; character: string; target: number | null; counting?: "wallet" | "transaction"; listKept?: boolean; proven?: boolean; facts: { sig: string; slot: number; confirmed: boolean; won: boolean | null; guess: number | null }[] };
}

export interface WalletList {
  source: "simulation" | "chain";
  wallets: { address: string; label: string; type: string; blessed: boolean }[];
}

// ---- the practice wallet's way to the chain (daemons/src/relay.ts; step 6b-ii-a)

export interface PracticeInfo {
  /** True only on a practice chain: the practice wallet and practice SOL exist only then. */
  practice: boolean;
  /** 51A: which network the site reads ("practice", "devnet", ...; null until known). */
  network?: "practice" | "devnet" | "testnet" | "mainnet" | null;
  /** 51D: how this page signs here: the practice wallet, the browser's own wallet (devnet), or not at all. */
  signing?: "practice" | "wallet" | null;
  /** 51E, 55A: where devnet SOL comes from (QuickNode's public faucet), on devnet only. */
  faucetUrl?: string | null;
  /** The actions the server passes on so far ("bless", ...). */
  actions: string[];
  programs: { mining: string; treasury: string; amm: string; governance: string; keeper?: string; indexer?: string };
  /** The keeper last in the keeper list (it moves into a leaving keeper's place). */
  lastKeeper?: string | null;
  /** The (stand-in) USDC token's address, or null before the treasury exists. */
  usdcMint: string | null;
  /** The number the next proposal must take. */
  nextProposalId?: number | null;
  blockhash: string | null;
  faucet: { lamports: string; capLamports: string };
}

export interface Sent {
  ok: true;
  action: string;
  wallet: string;
  signature: string;
  slot: number;
}

/** A POST to one of the practice wallet's two routes. Throws the server's own words. */
export async function post<T>(path: string, body: object): Promise<T> {
  const r = await fetch(at(path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  const answer = await r.json().catch(() => null);
  if (!r.ok) throw new Error(answer?.error ?? `HTTP ${r.status}`);
  return answer as T;
}

// ---- what an operator costs to run (daemons/src/costs.ts; operator kit, piece 1)

export interface CostPerDay {
  lookups: number;
  by: { wallets: number; facts: number; sending: number; steady: number };
  /** 44D: what a node provider charges for them (Helius's rates: a whole-program search is 10). */
  credits?: number;
  creditsBy?: { wallets: number; facts: number; sending: number; steady: number };
  transactions: number;
  feesSol: number;
}

export interface CostProjection {
  wallets: number;
  attemptsPerDay: number;
  keeper: CostPerDay | null;
  indexer: CostPerDay | null;
}

export interface Costs {
  ready: boolean;
  why?: string;
  split: { keeperPct: number; indexerPct: number };
  stretch?: { realSecs: number; chainSecs: number; pace: number; wallets: number; facts: number; rotation: number };
  /** 45B: `searches` - each operator's whole-program searches over the stretch, by what they looked for. */
  measured?: { keeper: { operators: number; searches?: Record<string, number> } | null; indexer: { operators: number; searches?: Record<string, number> } | null };
  /** Each operator's own totals at the latest reading. */
  operators?: { name: string; role: "keeper" | "indexer"; since: number; lookups: number; sent: number; landed: number }[];
  /** One operator of each role, per production day, at the run's own number of wallets. */
  atThisSize?: CostProjection | null;
  projections?: (CostProjection | null)[];
  /** 46G: what an operator is paid a day against what it costs, at this run's size. */
  pnl?: OperatorPnl;
}

/** 46G/46I: one role's pay against its bills, per operator per day, in dollars (null: a price
 *  isn't known yet, or nothing has been paid). */
export interface RolePnl {
  operatorDays: number;
  daysPaid: number;
  /** Average paid a day, per operator, in each token (SOL includes a keeper's fee refund). */
  sol: number;
  usdc: number;
  ziran: number;
  payUsd: number | null;
  plan: { name: string; usdPerMonth: number; estimate: boolean } | null;
  creditsPerMonth?: number;
  nodeUsd?: number;
  feesUsd?: number | null;
  netUsd: number | null;
}

/** 63A-63G: GET /api/outside-market - trading outside the protocol (the devnet shakedown's
 *  market: Raydium pools, the activity bot, the arbitrage). Same shape as the server's
 *  daemons/src/marketview.ts. */
export type OutsideMarketView =
  | { ready: false; why: string }
  | {
      ready: true;
      network: string;
      wallets: { market: string | null; activity: string[]; arb: string | null };
      testPools: { symbol: string; id: string; priceSol: number }[];
      outside: { id: string; ziran: number; sol: number; priceSol: number; priceUsd: number | null } | null;
      gaps: { a: string; b: string; gap: number; tradesAbove: number }[];
      arbitrage: { trades: number; throughProtocol: number; gainedUsd: number; lastAt: number | null };
      activity: { swaps: number; buys: number; sells: number; attempts: { windows: number; made: number; counted: number; short: { window: number; counted: number; made: number }[] } };
      at: number;
    };

/** 52H: GET /api/operator-pnl - the Keepers page's "is operating paying?". */
export interface OperatorPnlView {
  ready: boolean;
  why?: string;
  pnl: OperatorPnl | null;
  /** How many operators of each role report their costs to this site (21A). */
  reporting: { keepers: number; indexers: number };
}

export interface OperatorPnl {
  days: number;
  keeper: RolePnl;
  indexer: RolePnl;
  /** Each operator: its average pay a day over the last week's payout days, and everything recorded for it (base units). */
  operators: { role: "keeper" | "indexer"; address: string; name: string | null; days: number; payUsd: number | null; total: { days: number; sol: string; usdc: string; ziran: string; refund: string };
    /** 75C: the payout day it was last paid for (-1: never), how long ago that day ended (seconds, null: never), and its stake now. */
    lastPaidDay?: number; lastPaidAgo?: number | null; stakeShort?: boolean; payStopped?: boolean }[];
}

/** 46A/46H: the simulation's bots. */
export interface SimBots {
  arrived: number;
  present: number;
  perDay: { least: number; most: number; median: number } | null;
  ceilingPerWindow: number | null;
  windows: number;
  wanted: number;
  planned: number;
  windowsHeld: number;
  shareOfPlanned: number;
  /** 49A/49D: transactions that landed beyond a wallet's 50 in a window (anyone's), and the cap. */
  overCap?: number;
  cap?: number;
}
