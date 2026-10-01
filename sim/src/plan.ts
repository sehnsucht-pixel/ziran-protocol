// The simulation's decisions, as pure functions of the scenario and the seed - no chain
// here, so they're unit-tested (tests/sim-plan.ts) and a run can be replayed.

import { Rng } from "./rng";
import { Scenario, TypeSettings, UserType } from "./scenario";

export interface PlannedUser {
  id: number;
  type: UserType;
  arrivalDay: number;
  /** The day the user stops (drifts away), or null: stays. */
  quitDay: number | null;
  /** "Hoping to lose" users: the attempt count they keep every window. */
  fixedCount: number | null;
}

/** How many users have arrived by each day (QQQQQQQ): grows by `dailyGrowth` a day
 *  from `startUsers`; on some days "word gets out" and the total jumps. Capped. */
export class Arrivals {
  private day = -1;
  private factor = 1;
  private readonly rng: Rng;
  readonly history: { day: number; target: number; spike: boolean }[] = [];

  constructor(private readonly s: Scenario, seed: Rng) {
    this.rng = seed.fork("arrivals");
  }

  /** Total users that should have arrived by `day` (days are advanced in order). */
  targetBy(day: number): number {
    while (this.day < day) {
      this.day++;
      const a = this.s.arrivals;
      let spike = false;
      if (this.day > 0 && this.rng.chance(a.spikeChance)) {
        spike = true;
        this.factor *= 1 + a.spikeExtra[0] + this.rng.next() * (a.spikeExtra[1] - a.spikeExtra[0]);
      }
      const target = Math.min(a.cap, Math.floor(a.startUsers * Math.pow(1 + a.dailyGrowth, this.day) * this.factor));
      this.history.push({ day: this.day, target, spike });
    }
    return this.history[day].target;
  }
}

/** A new user (PPPPPPP): type by the scenario's mix, whether and when they drift away. */
export function planUser(s: Scenario, seed: Rng, id: number, arrivalDay: number): PlannedUser {
  const r = seed.fork(`user-${id}`);
  const type = r.weighted(s.mix);
  const quits = r.chance(s.churn.share);
  const counts = s.types.hopingToLose.fixedCounts ?? [1];
  return {
    id,
    type,
    arrivalDay,
    quitDay: quits ? arrivalDay + 1 + Math.floor(r.next() * s.churn.withinDays) : null,
    // Spread evenly over the counts (by id), so every group in the BBBBB study fills up.
    fixedCount: type === "hopingToLose" ? counts[id % counts.length] : null,
  };
}

/** Stress runs: how many users should have arrived once window `window` is open
 *  (-1 = none open yet): each window brings `usersPerWindow` newcomers, who bless in it. */
export function stressTarget(s: Scenario, window: number): number {
  const st = s.stress!;
  return Math.min(st.cap, st.usersPerWindow * (Math.max(-1, window) + 1));
}

/** Stress runs: the load multiplier for `window`, counted from the first window users
 *  mined in (1 for other runs). */
export function loadFactor(s: Scenario, window: number, firstWindow: number): number {
  if (!s.stress) return 1;
  return Math.pow(1 + s.stress.loadStep, Math.max(0, window - firstWindow));
}

export interface WindowResult {
  window: number;
  /** The users' transactions that count by the protocol's rule. */
  counted: number;
  /** Facts the chain confirmed. */
  confirmed: number;
}

export interface StressVerdict {
  stop: boolean;
  reason: string;
  /** The busiest window with nothing missed (users' transactions), or 0. */
  ceiling: number;
}

/** Stress runs (decision E): stop once misses pass `stopMissShare` in
 *  `stopAfterWindows` windows in a row, or after `maxWindows`. */
export function stressVerdict(s: Scenario, rows: WindowResult[]): StressVerdict {
  const st = s.stress!;
  const mined = rows.filter((r) => r.counted > 0);
  const clean = mined.filter((r) => r.confirmed >= r.counted);
  const ceiling = clean.reduce((m, r) => Math.max(m, r.counted), 0);
  const share = (r: WindowResult) => (r.counted - r.confirmed) / r.counted;
  const tail = mined.slice(-st.stopAfterWindows);
  if (tail.length === st.stopAfterWindows && tail.every((r) => share(r) > st.stopMissShare)) {
    return { stop: true, reason: `more than ${st.stopMissShare * 100}% of transactions unconfirmed in ${st.stopAfterWindows} windows in a row (windows ${tail.map((r) => r.window).join(", ")})`, ceiling };
  }
  if (mined.length >= st.maxWindows) return { stop: true, reason: `reached ${st.maxWindows} windows without hitting the ceiling`, ceiling };
  return { stop: false, reason: "", ceiling };
}

/** Stress runs stop when the chain stops moving (decision KKKKKKKK, dev 2026-10-01): no
 *  window has closed for 3 window-lengths. (On the tower's stress run the keepers ran out
 *  of SOL, no window closed for nine hours, and the run never judged another window - so
 *  it never stopped or wrote its summary.) `lastProgressAt` is when the number of closed
 *  windows last changed. */
export const STALL_WINDOWS = 3;
export function stalledFor(lastProgressAt: number | null, now: number, windowSecs: number): number | null {
  if (lastProgressAt === null) return null;
  const idle = now - lastProgressAt;
  return idle > STALL_WINDOWS * windowSecs ? idle : null;
}

/** How many transactions a blessed user sends in a window (0 = sits it out). `load`
 *  scales the counts in stress runs (fixed "hoping to lose" counts stay fixed). */
export function attemptsInWindow(s: Scenario, seed: Rng, u: PlannedUser, window: number, day: number, load = 1): number {
  const t: TypeSettings = s.types[u.type];
  if (!t.blesses) return 0;
  if (u.quitDay !== null && day >= u.quitDay) return 0;
  const r = seed.fork(`u${u.id}-w${window}`);
  if (t.dayOffChance && seed.fork(`u${u.id}-d${day}`).chance(t.dayOffChance)) return 0;
  if (u.fixedCount !== null) return u.fixedCount;
  if (!r.chance(t.activeShare ?? 1)) return 0;
  const [lo, hi] = t.attempts ?? [1, 1];
  const n = r.int(lo, hi);
  return load === 1 ? n : Math.max(lo, Math.round(n * load));
}

/** Whether a user is still around on `day`. */
export const present = (u: PlannedUser, day: number) => day >= u.arrivalDay && (u.quitDay === null || day < u.quitDay);
