// How many tickets a draw this wallet makes (173A-173E). A draw mints one NFT for every ten
// tickets and a wallet mints at most one a window, so more than enough only ties up rent: the
// dev's tower made about 200 a draw, alone in it, where 10 were certain to win.

const KEY = "ziran.tickets.max";
/** 173C: what a browser starts with. Rent for 20 fits several times over in the 0.05 SOL
 *  suggested for a mining key; without a limit about 90 tickets lock all of it. */
export const DEFAULT_LIMIT = 20;
/** The most the box takes; "no limit" is the choice beyond it. */
export const MOST_LIMIT = 1_000;
/** A ticket whose send got no answer counts for this long, then the chain is asked whether it's
 *  there: longer than a transaction stays valid. */
export const UNSURE_SECS = 90;

/** What was typed, as a limit: a whole number from 1; anything else, null. */
export function limitFrom(text: string): number | null {
  if (!/^\s*\d+\s*$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 ? Math.min(MOST_LIMIT, n) : null;
}

/** This browser's limit: a number, or null for none. */
export function readLimit(store: { getItem(k: string): string | null } | null): number | null {
  let t: string | null = null;
  try { t = store?.getItem(KEY) ?? null; } catch { /* storage off */ }
  if (t === "none") return null;
  return t === null ? DEFAULT_LIMIT : limitFrom(t) ?? DEFAULT_LIMIT;
}
export function keepLimit(store: { setItem(k: string, v: string): void } | null, limit: number | null) {
  try { store?.setItem(KEY, limit === null ? "none" : String(limit)); } catch { /* this visit only */ }
}

/** The chance at least one of `mine` tickets wins a draw with `others` tickets from others in
 *  it: the program's own rule (draws.rs, winners_of) - one winner per `per` tickets, what's
 *  left over settled by the roll, never more than `slots`, every ticket alike. */
export function winChance(mine: number, others: number, slots: number, per: number): number {
  const all = mine + others;
  if (mine <= 0 || slots <= 0) return 0;
  const atLeastOne = (winners: number) => {
    const w = Math.min(winners, slots, all);
    let none = 1;
    for (let i = 0; i < w; i++) none *= Math.max(0, others - i) / (all - i);
    return 1 - none;
  };
  const whole = Math.floor(all / per), left = (all % per) / per;
  return (1 - left) * atLeastOne(whole) + left * atLeastOne(whole + 1);
}

const pct = (p: number) => (p >= 0.9995 ? "certain" : `about ${Math.max(1, Math.min(99, Math.round(p * 100)))}%`);

/** The line under the box (173D): the rent it ties up and what it buys. `others` is what others
 *  have in the draw now. */
export function limitWords(limit: number | null, o: { others: number; slots: number; per: number; rent: number }): string {
  if (limit === null) return "No limit: tickets are made for the whole of each draw. One win a window is the most a wallet can mint, so most of them only tie up rent until the draw is settled.";
  const slots = o.slots || 13;
  const sol = (limit * o.rent).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  const alone = winChance(limit, 0, slots, o.per), busy = winChance(limit, 100, slots, o.per);
  const now = o.others > 0 ? ` With the ${o.others} from others in this draw now, ${pct(winChance(limit, o.others, slots, o.per))}.` : "";
  return `Ties up about ${sol} SOL of rent a draw, back as tickets lose. A win from each draw is ${pct(alone)} if nobody else enters, ${pct(busy)} against 100 other tickets.${now} A draw that doesn't win is followed by the same number in the next.`;
}
/** 173D: said when the limit can't be sure of a win even alone. */
export const tooFew = (limit: number | null, per: number): boolean => limit !== null && limit < per;

/** A send with no word from the chain either way: the ticket may still get in. */
export const isUnsure = (e: unknown): boolean => /didn't answer|not confirmed|wasn't confirmed|timed? ?out|expired|failed to fetch|fetch failed|networkerror|load failed/i.test(String((e as Error)?.message ?? e));
