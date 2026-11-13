// This page's calls to the node, counted as they go (136E): every JSON-RPC call the site's
// connection makes - reads, sends, the chores of a helper key - by kind, since the page opened
// or the last reset. Nothing is sent anywhere: it counts what's already going out, for the
// Health card's "This page's calls". Subscriptions over the websocket aren't counted (the
// site confirms by asking, 135A).

export interface CallCounts { since: number; total: number; byMethod: Map<string, number> }

let counts: CallCounts = { since: Date.now(), total: 0, byMethod: new Map() };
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
    }
  } catch { /* not JSON: not a call */ }
  if (n && into === counts) for (const f of listeners) f();
  return n;
}

/** A fetch that counts each JSON-RPC call it carries, then sends it as `inner` would. */
export function countingFetch(inner: typeof fetch): typeof fetch {
  return ((input: any, init?: any) => {
    countBody(init?.body);
    return inner(input, init);
  }) as typeof fetch;
}

export const callCounts = (): CallCounts => counts;
export function resetCalls(now = Date.now()) {
  counts = { since: now, total: 0, byMethod: new Map() };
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
  };
}
