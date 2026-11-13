// This page's calls to the node, counted as they go (136E): every JSON-RPC call the site's
// connection makes - reads, sends, the chores of a helper key - by kind, since the page opened
// or the last reset. Nothing is sent anywhere: it counts what's already going out, for the
// Health card's "This page's calls". Subscriptions over the websocket aren't counted (the
// site confirms by asking, 135A).

export interface CallCounts {
  since: number;
  total: number;
  byMethod: Map<string, number>;
  /** Single-account reads (getAccountInfo) by the account read (137A). */
  byAccount: Map<string, number>;
}

const empty = (since: number): CallCounts => ({ since, total: 0, byMethod: new Map(), byAccount: new Map() });
let counts: CallCounts = empty(Date.now());

// --- What each account is (137A) ---------------------------------------------------------
/** What the site knows to name an account by: fixed addresses (almanac, ledger, your wallet...),
 *  the program's account kinds by their first 8 bytes, and other programs by owner. */
export interface AccountNames {
  fixed: Map<string, string>; kinds: Map<string, string>; owners: Map<string, string>; program: string;
  /** The almanac and its record size: its reads are named by the windows they ask for (138C). */
  almanac?: string; entrySize?: number;
}
let names: AccountNames = { fixed: new Map(), kinds: new Map(), owners: new Map(), program: "" };
/** Learned from the chain's answers: an address's kind, once seen. */
const learned = new Map<string, string>();
export function setAccountNames(n: AccountNames) { names = n; }

/** An account's name: a fixed one, else what its answer showed it to be, else "other". A
 *  read of part of the almanac (`address@from-to`) says which windows (shown from 1, 138C). */
export function accountName(key: string): string {
  const [address, part] = key.split("@");
  const name = names.fixed.get(address) ?? learned.get(address) ?? "other";
  if (!part) return name;
  const [from, to] = part.split("-").map(Number);
  return from === to ? `${name}, window ${from + 1}` : `${name}, windows ${from + 1}-${to + 1}`;
}
/** The account a counted read was of, without the windows. */
export const baseAddress = (key: string) => key.split("@")[0];

/** Learns an account's kind from a getAccountInfo answer: the program's own account by its
 *  first 8 bytes, another program's by its owner, a wallet by the system program. */
export function learnFrom(address: string, value: any) {
  if (names.fixed.has(address) || learned.has(address)) return;
  if (value === null) { learned.set(address, "(no such account)"); return; }
  const owner = value?.owner;
  if (typeof owner !== "string") return;
  if (owner === names.program) {
    const b64 = Array.isArray(value.data) ? value.data[0] : null;
    if (typeof b64 !== "string") return;
    const bin = atob(b64.slice(0, 12));
    const hex = Array.from(bin.slice(0, 8), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    learned.set(address, names.kinds.get(hex) ?? "a Ziran account");
  } else {
    learned.set(address, names.owners.get(owner) ?? "another program's account");
  }
}
const listeners = new Set<() => void>();

/** Counts the calls in one request body: a single call, or each call of a batch. */
export function countBody(body: unknown, into: CallCounts = counts): number {
  let n = 0;
  try {
    const j = typeof body === "string" ? JSON.parse(body) : null;
    for (const call of Array.isArray(j) ? j : j ? [j] : []) {
      const m = typeof call?.method === "string" ? call.method : "(unknown)";
      into.byMethod.set(m, (into.byMethod.get(m) ?? 0) + 1);
      into.total++;
      n++;
      const a = singleRead(call);
      if (a) into.byAccount.set(a, (into.byAccount.get(a) ?? 0) + 1);
    }
  } catch { /* not JSON: not a call */ }
  if (n && into === counts) for (const f of listeners) f();
  return n;
}

/** The account a call reads alone (getAccountInfo), or null. */
function singleRead(call: any): string | null {
  if (call?.method !== "getAccountInfo" || typeof call?.params?.[0] !== "string") return null;
  const a: string = call.params[0];
  // Part of the almanac: which windows (138C).
  const slice = call.params?.[1]?.dataSlice;
  if (a === names.almanac && names.entrySize && slice && typeof slice.offset === "number" && typeof slice.length === "number") {
    const from = Math.floor((slice.offset - 8) / names.entrySize);
    const to = from + Math.max(1, Math.round(slice.length / names.entrySize)) - 1;
    return `${a}@${from}-${to}`;
  }
  return a;
}

/** A fetch that counts each JSON-RPC call it carries, then sends it as `inner` would; a single
 *  read's answer teaches the counter what that account is (137A). */
export function countingFetch(inner: typeof fetch): typeof fetch {
  return ((input: any, init?: any) => {
    countBody(init?.body);
    let read: string | null = null;
    try { const j = typeof init?.body === "string" ? JSON.parse(init.body) : null; read = j && !Array.isArray(j) ? singleRead(j) : null; } catch { /* not JSON */ }
    const res = inner(input, init);
    const base = read ? baseAddress(read) : null;
    if (base && !names.fixed.has(base) && !learned.has(base)) {
      void res.then((r) => r.clone().json()).then((b) => { if (b?.result && "value" in b.result) learnFrom(base, b.result.value); }).catch(() => undefined);
    }
    return res;
  }) as typeof fetch;
}

export const callCounts = (): CallCounts => counts;
export function resetCalls(now = Date.now()) {
  counts = empty(now);
  for (const f of listeners) f();
}
export function onCalls(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** The counts as the card shows them: per minute and an hour at that rate, kinds busiest first. */
export function callSummary(c: CallCounts, now = Date.now()) {
  const minutes = Math.max((now - c.since) / 60_000, 1 / 60);
  return {
    minutes,
    total: c.total,
    perMinute: c.total / minutes,
    perHour: (c.total / minutes) * 60,
    kinds: [...c.byMethod.entries()].sort((a, b) => b[1] - a[1]).map(([method, n]) => ({ method, n, perMinute: n / minutes })),
    // Single reads by kind of account, and the accounts read most (137A).
    readKinds: [...groupBy(c.byAccount, (k) => accountName(baseAddress(k))).entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n, perMinute: n / minutes })),
    topAccounts: [...c.byAccount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([address, n]) => ({ address, name: accountName(address), n, perMinute: n / minutes })),
  };
}

function groupBy(m: Map<string, number>, key: (k: string) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, n] of m) out.set(key(k), (out.get(key(k)) ?? 0) + n);
  return out;
}
