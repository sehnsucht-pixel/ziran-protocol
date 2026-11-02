// Timing the daemons need that isn't stored on-chain, picked from the build's window
// length (public in the protocol config): production (3-hour windows), the 10x sim
// build (18-minute windows, step 5f-i: production / 10), or test-timing (60-second
// windows). These mirror constants in the programs; the unit-tested values
// live there.

export interface Timing {
  /** ziran-keeper / ziran-indexer heartbeat period (HEARTBEAT_PERIOD_SECS). */
  heartbeatPeriodSecs: number;
  /** ziran-mining LIVENESS_FALLBACK_SECS: when an off-duty keeper may open/close. */
  livenessFallbackSecs: number;
  /** How long a chore may sit undone before a keeper that isn't its lead steps in
   *  (decision PPPPP - Claude's call on the length; 64A: 5.5 minutes in production, from 2,
   *  so it stays longer than `quietMs`). */
  stepInSecs: number;
  /** How often the daemon checks the chain (decision QQQQQ). */
  pollMs: number;
  /** How long a daemon with nothing due goes between looks at the chain (decision 21B;
   *  64A: 5 minutes in production, a tenth of that on the 10x build): a keeper reads the
   *  slow-changing records at most this often, and its main round runs this far apart,
   *  until something is due or it has just acted; an indexer's heartbeat round, and its
   *  pass when it has few wallets, run this far apart too. What is on the schedule - a
   *  window closing, a deadline, a back-up's turn - wakes it on time whatever this is.
   *  Always shorter than `stepInSecs`, so a lead that is this late with something nobody
   *  could foresee is still ahead of its back-ups. On the test build it equals `pollMs`:
   *  nothing is slowed there. */
  quietMs: number;
  /** How long the indexer takes for one full pass over the blessed wallets (UUUUU). */
  indexerPassSecs: number;
  /** Stall alarm (JJJJJJJJ): a window this far past its closing (or opening) time. */
  stallCloseSecs: number;
  /** Stall alarm: a closed window not settled this long after it closed (its reporting
   *  deadline plus one window-length). */
  settleAfterSecs: number;
  /** Stall alarm: pairing waiting this long (one window-length; longer in test builds). */
  pairingWaitSecs: number;
  /** ziran-treasury prices::OBS_INTERVAL_SECS: how often a pool's price is read (LLLLLLLL). */
  priceObsSecs: number;
  /** How long a keeper waits between its two looks at the chain before calling an
   *  indexer's report false (decision 15D: a minute; seconds on the test build, where an
   *  accusation is only open for a couple of minutes). */
  recheckSecs: number;
  /** ziran-keeper SEASONING_SECS (28B): how long after registering a keeper joins the duty list. */
  seasoningSecs: number;
  /** ziran-mining FACT_CHALLENGE_SECS (28C): how long after a window's scheduled end its fact
   *  records stand before they can be closed - the time anyone has to challenge one. */
  factChallengeSecs: number;
  /** ziran-mining JUDGING_MAX_SECS (39L): a challenge or accusation also lapses this long
   *  after it was opened, windows or not (none open during a pause or after a wind-down). */
  judgingMaxSecs: number;
  /** ziran-governance EXECUTION_WINDOW_SECS (39R): a passed proposal not applied this long
   *  after its timelock ends can be closed by anyone. */
  executionWindowSecs: number;
  /** ziran-treasury's payout roll call (payouts::ROLL_CALL_SECS): how long after a payout day
   *  ends its operators can be put on its roll; it is paid once this is over. Before
   *  2026-10-16 the keepers took production's 24 hours on the 10x build too, so they paid
   *  operators a whole real day late there (the program's is 2.4 hours) - found building 46G. */
  rollCallSecs: number;
  /** 37G: how final a transaction must be before a keeper vouches for it, or judges a
   *  challenge by it. Production and the 10x build: finalized. The 60-second test build:
   *  confirmed - its 6-second reporting deadline is shorter than finality takes. */
  vouchAt: "confirmed" | "finalized";
  /** ziran-mining PROOF_GRACE_SLOTS (67D): how long after a tally window's roll is captured
   *  its winners can be proven before it is finalized. */
  proofGraceSlots: number;
  /** ziran-mining TALLY_PROOF_CAP_SLOTS (72B): the longest a big tally window's proof time
   *  grows to. The window's own proof time comes from its reporting deadline (deadlines.ts). */
  tallyProofCapSlots: number;
  /** ziran-mining TALLY_GRACE_CAP_SLOTS (72A): the longest a tally window's reporting deadline
   *  grows to (2 hours in production). */
  tallyGraceCapSlots: number;
  /** ziran-keeper / ziran-indexer STAKE_GRACE_SECS (4c-ii-b): how long an operator whose
   *  stake falls below the requirement is still paid before it must top up (75B). */
  stakeGraceSecs: number;
}

/** The 10x sim build's window length (5f-i): 3 hours / 10. */
export const SIM_WINDOW_SECS = 3 * 60 * 60 / 10;

export function timingFor(windowDurationSecs: number): Timing {
  return withQuiet(timingFrom(windowDurationSecs));
}

/** ZIRAN_QUIET_MS (checks only): runs a build's daemons with a longer quiet interval than its
 *  own - so the end-to-end checks, which run on the 60-second test build where nothing is
 *  slowed, can run the slowed-down keeper too (21B). Taken only between `pollMs` and the
 *  step-in time. */
function withQuiet(t: Timing): Timing {
  const q = Number(process.env.ZIRAN_QUIET_MS ?? "");
  // ZIRAN_VOUCH_AT (checks only): runs the test build's keepers at "finalized", as the
  // production and 10x builds run (37G), to see that path work on a local chain.
  const v = process.env.ZIRAN_VOUCH_AT;
  if (v === "finalized" || v === "confirmed") t = { ...t, vouchAt: v };
  return Number.isFinite(q) && q > t.pollMs && q < t.stepInSecs * 1000 ? { ...t, quietMs: q } : t;
}

function timingFrom(windowDurationSecs: number): Timing {
  if (windowDurationSecs <= 120) {
    return { heartbeatPeriodSecs: 8, livenessFallbackSecs: 8, stepInSecs: 10, pollMs: 2_000, quietMs: 2_000, indexerPassSecs: 4, stallCloseSecs: 30, settleAfterSecs: 240, pairingWaitSecs: 240, priceObsSecs: 3, recheckSecs: 6, seasoningSecs: 24, factChallengeSecs: 45, judgingMaxSecs: 15 * 60, executionWindowSecs: 20, rollCallSecs: 12, vouchAt: "confirmed", proofGraceSlots: 15, tallyProofCapSlots: 15, tallyGraceCapSlots: 15, stakeGraceSecs: 10 };
  }
  if (windowDurationSecs === SIM_WINDOW_SECS) {
    // Production / 10. The indexer's full pass (2 minutes) still fits inside the 3-minute
    // reporting deadline, as the 20-minute pass fits inside 30 minutes in production.
    return {
      heartbeatPeriodSecs: 3 * 60 * 60 / 10, livenessFallbackSecs: 30 * 60 / 10, stepInSecs: 33, pollMs: 5_000, quietMs: 30_000, indexerPassSecs: 2 * 60,
      stallCloseSecs: 60 * 60 / 10, settleAfterSecs: (30 * 60 + 3 * 60 * 60) / 10, pairingWaitSecs: 3 * 60 * 60 / 10, priceObsSecs: 5 * 60 / 10, recheckSecs: 60,
      seasoningSecs: 14 * 24 * 60 * 60 / 10, factChallengeSecs: 3 * 60 * 60 / 10, judgingMaxSecs: 24 * 60 * 60 / 10, executionWindowSecs: 30 * 24 * 60 * 60 / 10, rollCallSecs: 24 * 60 * 60 / 10, vouchAt: "finalized", proofGraceSlots: 4_500 / 10, tallyProofCapSlots: 6_750 / 10, tallyGraceCapSlots: 18_000 / 10, stakeGraceSecs: 14 * 24 * 60 * 60 / 10,
    };
  }
  return {
    heartbeatPeriodSecs: 3 * 60 * 60, livenessFallbackSecs: 30 * 60, stepInSecs: 330, pollMs: 10_000, quietMs: 300_000, indexerPassSecs: 20 * 60,
    stallCloseSecs: 60 * 60, settleAfterSecs: 30 * 60 + 3 * 60 * 60, pairingWaitSecs: 3 * 60 * 60, priceObsSecs: 5 * 60, recheckSecs: 60,
    seasoningSecs: 14 * 24 * 60 * 60, factChallengeSecs: 3 * 60 * 60, judgingMaxSecs: 24 * 60 * 60, executionWindowSecs: 30 * 24 * 60 * 60, rollCallSecs: 24 * 60 * 60, vouchAt: "finalized", proofGraceSlots: 4_500, tallyProofCapSlots: 6_750, tallyGraceCapSlots: 18_000, stakeGraceSecs: 14 * 24 * 60 * 60,
  };
}

export const periodOf = (now: number, t: Timing) => Math.floor(now / t.heartbeatPeriodSecs);

/**
 * Whether an operator's heartbeat for `period` is already on-chain. The presence record
 * is a 64-bit bitmap (bit 0 = the latest period with a heartbeat), so it is read as a
 * big number - never converted to a plain JavaScript number, which only holds 53 bits
 * exactly and would throw after 54 heartbeats in a row (found in 5f-ii-a's first run).
 */
export function heartbeatDone(op: { lastHeartbeatPeriod: { toString(): string }; presenceBits: { toString(): string } }, period: number): boolean {
  return Number(op.lastHeartbeatPeriod.toString()) === period && (BigInt(op.presenceBits.toString()) & BigInt(1)) === BigInt(1);
}

/** ziran-keeper's KEEPER_UPTIME_THRESHOLD_BPS, in percent: the uptime `season` asks for (29C). */
export const SEASONING_UPTIME_PERCENT = 90;

/** ziran-keeper's `uptime_bps`, in percent: heartbeats in the last 56 periods, over the
 *  number of those periods since registration. */
export function uptimePercent(bits: bigint, lastPeriod: number, registeredPeriod: number, nowPeriod: number): number {
  const window = Math.max(1, Math.min(56, nowPeriod - registeredPeriod + 1));
  const age = nowPeriod - lastPeriod;
  const all = (BigInt(1) << BigInt(64)) - BigInt(1);
  const current = age >= 0 && age < 64 ? (bits << BigInt(age)) & all : BigInt(0);
  const mask = window >= 64 ? all : (BigInt(1) << BigInt(window)) - BigInt(1);
  let present = 0;
  for (let v = current & mask; v > BigInt(0); v >>= BigInt(1)) present += Number(v & BigInt(1));
  return Math.floor((present * 10_000) / window) / 100;
}

/** ziran-indexer's `combine_presence` (decision 13M): the periods an indexer is present in
 *  for pay - its heartbeat sent AND reached by a majority of the keepers on duty. The two
 *  64-bit records are lined up on the later of their newest periods. */
export function payPresence(heartbeatBits: bigint, lastHeartbeat: number, reachedBits: bigint, lastReached: number): { bits: bigint; last: number } {
  const all = (BigInt(1) << BigInt(64)) - BigInt(1);
  const last = Math.max(lastHeartbeat, lastReached);
  const linedUp = (bits: bigint, at: number) => { const age = last - at; return age >= 0 && age < 64 ? (bits << BigInt(age)) & all : BigInt(0); };
  return { bits: linedUp(heartbeatBits, lastHeartbeat) & linedUp(reachedBits, lastReached), last };
}

/** Whether the bit for `period` is set in a presence record whose newest period is `last`. */
export function presentIn(bits: bigint, last: number, period: number): boolean {
  const age = last - period;
  return age >= 0 && age < 64 && ((bits >> BigInt(age)) & BigInt(1)) === BigInt(1);
}

/** How long a keeper's main round waits before looking at the chain again (decision 21B).
 *  Just acted: soon (`pollMs`) - something usually follows. Otherwise `quietMs`, but no
 *  later than the next thing it knows is due (`dueInMs`); and if that is already past and
 *  still undone (a back-up waiting its turn), soon again. */
export function nextLookMs(t: Timing, acted: boolean, dueInMs: number): number {
  if (acted || t.quietMs <= t.pollMs) return t.pollMs;
  if (!Number.isFinite(dueInMs)) return t.quietMs;
  if (dueInMs <= 0) return t.pollMs;
  return Math.max(Math.min(t.quietMs, dueInMs), 1000);
}

/** 64A: the most wallets the indexer looks at in one round, unless a pass couldn't fit otherwise. */
export const INDEXER_PER_ROUND = 25;

/** 64A: how long the indexer waits between its rounds, and how many wallets each looks at.
 *  A full pass over the blessed wallets takes about `indexerPassSecs`. Rounds are as far
 *  apart as they can be - the quiet interval - while each looks at no more than
 *  INDEXER_PER_ROUND wallets; with more wallets they come closer together, down to `pollMs`.
 *  (Each round costs a few reads of its own whatever it looks at, so fewer, fuller rounds
 *  cost less.) It also wakes just after the open window's scheduled close (`closesInMs`), so
 *  the pass that looks at every wallet once more (58C) starts at once, well inside the
 *  reporting period. */
export function indexerPace(t: Timing, wallets: number, closesInMs: number): { waitMs: number; perRound: number } {
  const n = Math.max(1, wallets);
  const passMs = t.indexerPassSecs * 1000;
  let waitMs: number, perRound: number;
  const atQuiet = Math.ceil(n / Math.max(1, Math.floor(passMs / t.quietMs)));
  if (atQuiet <= INDEXER_PER_ROUND) {
    waitMs = t.quietMs;
    perRound = atQuiet;
  } else {
    waitMs = Math.max(t.pollMs, Math.floor((passMs * INDEXER_PER_ROUND) / n));
    perRound = Math.ceil(n / Math.max(1, Math.floor(passMs / waitMs)));
  }
  if (Number.isFinite(closesInMs) && closesInMs > 0) waitMs = Math.min(waitMs, Math.max(t.pollMs, closesInMs + 1000));
  return { waitMs, perRound };
}
