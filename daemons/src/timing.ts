// Timing the daemons need that isn't stored on-chain, picked from the build's window
// length (public in the protocol config): production (3-hour windows) or test-timing
// (60-second windows). These mirror constants in the programs; the unit-tested values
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
}

export function timingFor(windowDurationSecs: number): Timing {
  if (windowDurationSecs <= 120) {
    return { heartbeatPeriodSecs: 8, livenessFallbackSecs: 8, stepInSecs: 10, pollMs: 2_000, indexerPassSecs: 4 };
  }
  return { heartbeatPeriodSecs: 3 * 60 * 60, livenessFallbackSecs: 30 * 60, stepInSecs: 120, pollMs: 10_000, indexerPassSecs: 20 * 60 };
}

export const periodOf = (now: number, t: Timing) => Math.floor(now / t.heartbeatPeriodSecs);
