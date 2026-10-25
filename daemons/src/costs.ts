// What it costs to be a keeper or an indexer (operator kit, piece 1; decisions 10S, 10V):
// measured on the running chain, and projected to larger numbers of blessed wallets.
//
// MEASURED, per operator, between two readings of each daemon's own counter (meter.ts):
//   - lookups of the chain, sorted into what drives them:
//       "wallets"  - made once per blessed wallet per pass, busy or idle (the indexer listing
//                    each wallet's transactions);
//       "facts"    - made once per mining attempt (reading the transaction itself, and since
//                    58B whatever else checking it reads - its record, its wallet's blessing);
//       "sending"  - made around each transaction sent (a blockhash, its confirmation);
//       "steady"   - everything else: watching the chain on a timer, whatever is going on;
//   - transactions handed to a node, and transactions that landed (counted from the chain,
//     each costing its signing key 5,000 lamports).
//
// PROJECTED to W blessed wallets, per operator, per production day. This is a model, and
// every assumption in it is here:
//   - steady lookups don't grow. An indexer checks the chain once per poll, and production
//     polls every 10 seconds (8,640 polls a day). A keeper, since 21B, checks once per quiet
//     interval when nothing is due - 60 seconds in production (1,440 rounds a day) - and its
//     steady lookups are scaled by that, not by the poll (22H). The quieter rounds of a fast
//     build carry over one for one; the quick looks around a deadline are counted as steady
//     too, which overstates a little;
//   - wallet lookups grow with W: so many per wallet per pass, 72 passes a day in production;
//   - attempts per wallet per window stay what they were in the measured run (8 windows a
//     production day), so attempts grow with W;
//   - fact lookups grow with attempts;
//   - a keeper's transactions: what it sent per window in the measured run (its chores,
//     taken whole - this slightly overstates, since a few were for facts), 8 windows a day,
//     plus the attempts' share: at volume a fact costs the 7 keepers on duty about 1.22
//     transactions between them (first reports 4 to a transaction, agreeing votes 7, outcomes
//     15, closings about 20 - the packing measured in the batch-voting piece);
//   - an indexer's transactions are its heartbeats: 8 a day;
//   - sending lookups grow with transactions sent.
// Nothing here knows what a node provider charges: it gives lookups per day, for the
// operator to hold against a provider's plan.
//
// Plain arithmetic, no chain: tests/costs.ts checks it.

import { countedForFacts, creditsOf } from "./meter";
import type { MeterFile, Role } from "./meter";

export type Bucket = "wallets" | "facts" | "sending" | "steady";

/** Which kind of lookup is driven by what, for each role. Anything not listed is "steady". */
const DRIVEN: Record<Role, Record<string, Bucket>> = {
  indexer: { getSignaturesForAddress: "wallets", getTransaction: "facts", getLatestBlockhash: "sending", getSignatureStatuses: "sending" },
  keeper: { getTransaction: "facts", getLatestBlockhash: "sending", getSignatureStatuses: "sending" },
};

export const bucketOf = (role: Role, method: string): Bucket => (countedForFacts(method) ? "facts" : DRIVEN[role][method] ?? "steady");

export const LAMPORTS_PER_TX = 5_000;
/** Production's rhythm (daemons/src/timing.ts and the programs). */
export const PRODUCTION = { pollsPerDay: 8_640, quietRoundsPerDay: 1_440, passesPerDay: 72, windowsPerDay: 8, heartbeatsPerDay: 8 };
/** Transactions per fact, at volume, between all the keepers on duty (see the top of this file). */
export const KEEPER_TX_PER_FACT_ALL = 1 / 4 + 6 / 7 + 1 / 15 + 1 / 20;

/** One operator's counters at one moment: its meter file, plus the transactions that landed. */
export interface Reading extends MeterFile {
  landed: number;
}

export interface Measured {
  operators: number;
  /** Per operator, over the measured stretch. */
  lookups: Record<Bucket, number>;
  /** 44D: the same, in a provider's credits (a whole-program search costs 10). */
  credits: Record<Bucket, number>;
  sent: number;
  landed: number;
  /** 45B: whole-program searches per operator over the stretch, by what they looked for. */
  searches: Record<string, number>;
}

/** What one role's operators did between two sets of readings, averaged per operator. */
export function measure(role: Role, from: Reading[], to: Reading[]): Measured | null {
  const pairs = to.filter((t) => t.role === role).map((t) => [from.find((f) => f.name === t.name && f.role === role), t] as const).filter((p): p is [Reading, Reading] => !!p[0]);
  if (!pairs.length) return null;
  const lookups: Record<Bucket, number> = { wallets: 0, facts: 0, sending: 0, steady: 0 };
  const credits: Record<Bucket, number> = { wallets: 0, facts: 0, sending: 0, steady: 0 };
  let sent = 0, landed = 0;
  const searches: Record<string, number> = {};
  for (const [a, b] of pairs) {
    for (const [what, n] of Object.entries(b.searches ?? {})) searches[what] = (searches[what] ?? 0) + Math.max(0, n - (a.searches?.[what] ?? 0));
    for (const [method, n] of Object.entries(b.lookups)) {
      const d = Math.max(0, n - (a.lookups[method] ?? 0));
      lookups[bucketOf(role, method)] += d;
      credits[bucketOf(role, method)] += d * creditsOf(method);
    }
    sent += Math.max(0, b.sent - a.sent);
    landed += Math.max(0, b.landed - a.landed);
  }
  const per = (x: number) => x / pairs.length;
  const each = (r: Record<Bucket, number>) => ({ wallets: per(r.wallets), facts: per(r.facts), sending: per(r.sending), steady: per(r.steady) });
  for (const k of Object.keys(searches)) searches[k] = Math.round(per(searches[k]));
  return { operators: pairs.length, lookups: each(lookups), credits: each(credits), sent: per(sent), landed: per(landed), searches };
}

/** The measured stretch: how long it was, and what the chain did in it. */
export interface Stretch {
  /** Seconds of real time, and of chain time (the same unless the build runs fast). */
  realSecs: number;
  chainSecs: number;
  /** This build's rhythm. */
  pollMs: number;
  /** A keeper's round when nothing is due (21B; timing.ts quietMs). */
  quietMs: number;
  indexerPassSecs: number;
  windowSecs: number;
  /** How many times faster than production the build's clock runs (10 for the 10x build). */
  pace: number;
  /** Blessed wallets (at the end), and mining attempts confirmed in the stretch. */
  wallets: number;
  facts: number;
  /** Keepers on duty each window. */
  rotation: number;
}

export interface PerDay {
  lookups: number;
  /** The same, split by what drives them. */
  by: Record<Bucket, number>;
  /** 44D: what a provider charges for them, in credits, and split the same way. */
  credits: number;
  creditsBy: Record<Bucket, number>;
  transactions: number;
  feesSol: number;
}

export interface Projection {
  wallets: number;
  attemptsPerDay: number;
  keeper: PerDay | null;
  indexer: PerDay | null;
}

const round4 = (r: Record<Bucket, number>) => ({ wallets: Math.round(r.wallets), facts: Math.round(r.facts), sending: Math.round(r.sending), steady: Math.round(r.steady) });
const total = (r: Record<Bucket, number>) => Math.round(r.wallets + r.facts + r.sending + r.steady);
const day = (by: Record<Bucket, number>, creditsBy: Record<Bucket, number>, transactions: number): PerDay => ({
  lookups: total(by), by: round4(by), credits: total(creditsBy), creditsBy: round4(creditsBy),
  transactions: Math.round(transactions), feesSol: (transactions * LAMPORTS_PER_TX) / 1e9,
});

/**
 * What one operator of each role would do per production day at `wallets` blessed wallets,
 * from what was measured (the assumptions are at the top of this file). Null for a role
 * with nothing measured, or if the stretch is too short to mean anything.
 */
export function project(keeper: Measured | null, indexer: Measured | null, s: Stretch, wallets: number): Projection | null {
  if (s.realSecs <= 0 || s.chainSecs <= 0) return null;
  const polls = s.realSecs / (s.pollMs / 1000);
  const quietRounds = s.realSecs / (s.quietMs / 1000);
  const windows = s.chainSecs / s.windowSecs;
  const passes = s.chainSecs / s.indexerPassSecs;
  // Attempts per wallet per production day: what each wallet made per window in the measured run.
  const perWalletPerDay = s.wallets > 0 && windows > 0 ? (s.facts / s.wallets / windows) * PRODUCTION.windowsPerDay : 0;
  const attempts = wallets * perWalletPerDay;
  // Each bucket is scaled by what drives it; the same scaling serves lookups and credits (44D).
  let k: PerDay | null = null, i: PerDay | null = null;
  if (keeper) {
    const transactions = (keeper.landed / Math.max(windows, 1e-9)) * PRODUCTION.windowsPerDay + (attempts * KEEPER_TX_PER_FACT_ALL) / Math.max(1, s.rotation);
    const scale = (r: Record<Bucket, number>) => ({
      wallets: 0,
      facts: s.facts > 0 ? (r.facts / s.facts) * attempts : 0,
      sending: keeper.sent > 0 ? (r.sending / keeper.sent) * transactions : 0,
      steady: (r.steady / quietRounds) * PRODUCTION.quietRoundsPerDay,
    });
    k = day(scale(keeper.lookups), scale(keeper.credits), transactions);
  }
  if (indexer) {
    const transactions = PRODUCTION.heartbeatsPerDay;
    const scale = (r: Record<Bucket, number>) => ({
      wallets: s.wallets > 0 && passes > 0 ? (r.wallets / s.wallets / passes) * wallets * PRODUCTION.passesPerDay : 0,
      facts: s.facts > 0 ? (r.facts / s.facts) * attempts : 0,
      sending: indexer.sent > 0 ? (r.sending / indexer.sent) * transactions : 0,
      steady: (r.steady / polls) * PRODUCTION.pollsPerDay,
    });
    i = day(scale(indexer.lookups), scale(indexer.credits), transactions);
  }
  return { wallets, attemptsPerDay: Math.round(attempts), keeper: k, indexer: i };
}

/** The sizes the projection is made for: about where the run is, then 100, 10,000 and every wallet there can be. */
export const SIZES = [100, 10_000, 215_859];
