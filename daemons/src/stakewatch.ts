// 75B (dev 2026-11-01): an operator says when its stake falls short of the requirement.
//
// The requirement rises with the protocol's assets (4c-ii-b). Once the keepers mark an
// operator's stake short, it is still paid for 14 days (the program's STAKE_GRACE_SECS, per
// build); after that its daily pay stops until the owner tops the stake up (add_stake, from
// the site - 75A). Nothing used to say so: on the tower's practice chain the requirement
// passed the founding operators' stakes and nobody knew. Now each operator looks at its own
// stake about once a heartbeat period and, each time the situation changes, logs it and
// sends its owner's phone an alert:
//   short   - below the requirement (pay goes on for now);
//   soon    - the last seventh of the grace (2 of the 14 days) has begun;
//   stopped - the grace is over: no pay until the stake is topped up;
//   ok      - back at or above the requirement (said only after one of the others).

export type StakeState = "ok" | "short" | "soon" | "stopped";

export interface StakeReading {
  state: StakeState;
  /** When pay stops (chain time), once the program has marked the stake short; else null. */
  stopsAt: number | null;
}

/** Where an operator's stake stands. `underfundedSince` is the program's mark (0: none yet -
 *  the keepers' check_stake hasn't looked since it fell short). */
export function stakeState(stake: bigint, required: bigint, underfundedSince: number, now: number, graceSecs: number): StakeReading {
  if (stake >= required) return { state: "ok", stopsAt: null };
  if (underfundedSince <= 0) return { state: "short", stopsAt: null };
  const stopsAt = underfundedSince + graceSecs;
  if (now >= stopsAt) return { state: "stopped", stopsAt };
  if (now >= stopsAt - Math.floor(graceSecs / 7)) return { state: "soon", stopsAt };
  return { state: "short", stopsAt };
}

const words = (secs: number): string => {
  if (secs >= 2 * 86_400) return `${Math.round(secs / 86_400)} days`;
  if (secs >= 2 * 3_600) return `${Math.round(secs / 3_600)} hours`;
  return `${Math.max(1, Math.round(secs / 60))} minutes`;
};
const sol = (lamports: bigint) => `${(Number(lamports) / 1e9).toFixed(3)} SOL`;

/** What to say for a reading (null: nothing - all well from the start). */
export function stakeMessage(name: string, r: StakeReading, stake: bigint, required: bigint, now: number): { key: string; title: string; text: string; priority: "default" | "high" | "urgent" } | null {
  const what = `${name}: staked ${sol(stake)}, the requirement is now ${sol(required)} (it rises with the protocol's assets)`;
  const fix = "the owner can add to the stake from the site's Keepers page";
  switch (r.state) {
    case "ok": return { key: "stake-ok", title: "stake back above the requirement", text: `${name}: staked ${sol(stake)}, at or above the requirement of ${sol(required)} - pay carries on`, priority: "default" };
    case "short": return { key: "stake-short", title: "stake short of the requirement", text: `${what}. ${r.stopsAt ? `Pay stops in ${words(r.stopsAt - now)}` : "Pay stops 14 days after the keepers mark it short"} unless it is topped up - ${fix}.`, priority: "high" };
    case "soon": return { key: "stake-short-soon", title: "pay stops soon: stake short", text: `${what}. Pay stops in ${words((r.stopsAt ?? now) - now)} unless it is topped up - ${fix}.`, priority: "urgent" };
    case "stopped": return { key: "stake-short-stopped", title: "pay stopped: stake short", text: `${what}. Its pay has stopped until the stake is topped up - ${fix}.`, priority: "urgent" };
  }
}

/** One operator's watch on its own stake: looks at most once every `everySecs`, and says
 *  each change once (in its log and to its owner's phone). */
export class StakeWatch {
  private last: StakeState = "ok";
  private lookedAt = 0;
  constructor(
    private readonly name: string,
    /** The build's grace and how often to look (read when looking: a daemon learns its build's timing as it starts). */
    private readonly timing: () => { stakeGraceSecs: number; heartbeatPeriodSecs: number },
    private readonly say: (line: string) => void,
    private readonly alert: (key: string, title: string, text: string, priority: "default" | "high" | "urgent") => void
  ) {}

  /** `op` is the operator's record (stakeLamports, underfundedSince); `required` reads the
   *  registry's requirement (only when it's time to look). */
  async look(now: number, op: any, required: () => Promise<bigint>): Promise<StakeReading | null> {
    const { stakeGraceSecs, heartbeatPeriodSecs } = this.timing();
    if (now - this.lookedAt < heartbeatPeriodSecs) return null;
    this.lookedAt = now;
    const stake = BigInt(op.stakeLamports.toString());
    const need = await required();
    const r = stakeState(stake, need, Number(op.underfundedSince), now, stakeGraceSecs);
    if (r.state !== this.last) {
      const m = r.state === "ok" && this.last === "ok" ? null : stakeMessage(this.name, r, stake, need, now);
      this.last = r.state;
      if (m) {
        this.say(`${r.state === "ok" ? "" : "WARNING: "}${m.text}`);
        this.alert(m.key, m.title, m.text, m.priority);
      }
    }
    return r;
  }
}
