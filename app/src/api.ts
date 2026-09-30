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
  feesQuote: string;
  feesTao: string;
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
  };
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
}

export interface History {
  windows: WindowRow[];
  snapshots: Snapshot[];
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
