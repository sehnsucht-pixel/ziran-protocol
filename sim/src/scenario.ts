// A simulation run's settings (decisions PPPPPPP, QQQQQQQ, BBBBBBBB-CCCCCCCC): the mix of
// user types, how each behaves, and how users arrive. One JSON file per scenario in
// sim/scenarios/. A "day" is a protocol day: 8 windows (24 h in production, 2.4 h at
// 10x, 8 minutes on test timing).

import * as fs from "fs";
import * as path from "path";

export const USER_TYPES = ["casual", "regular", "heavy", "hopingToLose", "accelerator", "trader", "whale", "voter"] as const;
export type UserType = (typeof USER_TYPES)[number];

export interface TypeSettings {
  blesses: boolean;
  /** Share of windows the user is active in (once blessed). */
  activeShare?: number;
  /** Transactions in an active window: [least, most]. */
  attempts?: [number, number];
  /** "Hoping to lose" (BBBBB): each user keeps one of these counts every window. */
  fixedCounts?: number[];
  /** Chance a whole day is skipped (quiet stretches). */
  dayOffChance?: number;
  accelerates?: boolean;
  votes?: boolean;
  proposeChancePerDay?: number;
  swapsPerDay?: [number, number];
  swapSol?: [number, number];
  bigSwapChancePerDay?: number;
  liquiditySol?: number;
  /** SOL given on arrival (and topped up when low). */
  fundSol: number;
}

export interface Scenario {
  name: string;
  label: string;
  forecastNote: string;
  arrivals: { startUsers: number; dailyGrowth: number; spikeChance: number; spikeExtra: [number, number]; cap: number };
  churn: { share: number; withinDays: number };
  mix: Record<UserType, number>;
  types: Record<UserType, TypeSettings>;
}

export const SCENARIO_DIR = path.join(__dirname, "..", "scenarios");

export function loadScenario(name: string): Scenario {
  const file = path.join(SCENARIO_DIR, `${name}.json`);
  if (!fs.existsSync(file)) throw new Error(`no scenario "${name}" (looked for ${file})`);
  const s = JSON.parse(fs.readFileSync(file, "utf8")) as Scenario;
  for (const t of USER_TYPES) {
    if (!(t in s.mix) || !(t in s.types)) throw new Error(`scenario "${name}" is missing user type "${t}"`);
  }
  if (s.arrivals.cap < s.arrivals.startUsers) throw new Error(`scenario "${name}": cap below startUsers`);
  return s;
}
