// Timing the daemons need that isn't stored on-chain, picked from the build's window
// length (public in the protocol config): production (3-hour windows), the 10x sim
// build (18-minute windows, step 5f-i: production / 10), or test-timing (60-second
// windows). These mirror constants in the programs; the unit-tested values
// live there.

export interface Timing {
  /** tao-keeper / tao-indexer heartbeat period (HEARTBEAT_PERIOD_SECS). */
  heartbeatPeriodSecs: number;
  /** tao-mining LIVENESS_FALLBACK_SECS: when an off-duty keeper may open/close. */
  livenessFallbackSecs: number;
  /** How long a chore may sit undone before a keeper that isn't its lead steps in
   *  (decision PPPPP - Claude's call on the length). */
  stepInSecs: number;
  /** How often the daemon checks the chain (decision QQQQQ). */
  pollMs: number;
  /** How long the indexer takes for one full pass over the blessed wallets (UUUUU). */
  indexerPassSecs: number;
  /** Stall alarm (JJJJJJJJ): a window this far past its closing (or opening) time. */
  stallCloseSecs: number;
  /** Stall alarm: a closed window not settled this long after it closed (its reporting
   *  deadline plus one window-length). */
  settleAfterSecs: number;
  /** Stall alarm: pairing waiting this long (one window-length; longer in test builds). */
  pairingWaitSecs: number;
  /** tao-treasury prices::OBS_INTERVAL_SECS: how often a pool's price is read (LLLLLLLL). */
  priceObsSecs: number;
}

/** The 10x sim build's window length (5f-i): 3 hours / 10. */
export const SIM_WINDOW_SECS = 3 * 60 * 60 / 10;

export function timingFor(windowDurationSecs: number): Timing {
  if (windowDurationSecs <= 120) {
    return { heartbeatPeriodSecs: 8, livenessFallbackSecs: 8, stepInSecs: 10, pollMs: 2_000, indexerPassSecs: 4, stallCloseSecs: 30, settleAfterSecs: 240, pairingWaitSecs: 240, priceObsSecs: 3 };
  }
  if (windowDurationSecs === SIM_WINDOW_SECS) {
    // Production / 10. The indexer's full pass (2 minutes) still fits inside the 3-minute
    // reporting deadline, as the 20-minute pass fits inside 30 minutes in production.
    return {
      heartbeatPeriodSecs: 3 * 60 * 60 / 10, livenessFallbackSecs: 30 * 60 / 10, stepInSecs: 12, pollMs: 5_000, indexerPassSecs: 2 * 60,
      stallCloseSecs: 60 * 60 / 10, settleAfterSecs: (30 * 60 + 3 * 60 * 60) / 10, pairingWaitSecs: 3 * 60 * 60 / 10, priceObsSecs: 5 * 60 / 10,
    };
  }
  return {
    heartbeatPeriodSecs: 3 * 60 * 60, livenessFallbackSecs: 30 * 60, stepInSecs: 120, pollMs: 10_000, indexerPassSecs: 20 * 60,
    stallCloseSecs: 60 * 60, settleAfterSecs: 30 * 60 + 3 * 60 * 60, pairingWaitSecs: 3 * 60 * 60, priceObsSecs: 5 * 60,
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
