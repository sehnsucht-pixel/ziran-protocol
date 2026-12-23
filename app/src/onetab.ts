// One tab of a browser at a time for a kind of work (107B, 120M), through the browser's own
// lock between tabs. The lock is always given back, even if the work stopped while it was still
// being asked for (172D): before, a lock that arrived just after that was held by nobody's work
// until the page was reloaded, and no tab did the job. Seen 2026-12-23 on a computer whose
// processor was full: refunds stopped, and wins would have waited too.

export interface Locks { request: (name: string, opts: { signal?: AbortSignal }, fn: () => Promise<void> | void) => Promise<unknown> }

/** Runs `onHeld` once this tab holds `name`; returns what gives it back. Without locks in the
 *  browser, at once. */
export function holdTab(name: string, onHeld: () => void, locks: Locks | undefined = (globalThis as any).navigator?.locks): () => void {
  let over = false;
  let done: (() => void) | null = null;
  if (!locks?.request) { onHeld(); return () => {}; }
  const ask = new AbortController();
  locks.request(name, { signal: ask.signal }, () => {
    if (over) return;
    return new Promise<void>((r) => { done = r; onHeld(); });
  }).catch(() => undefined); // given up while still waiting for it
  return () => {
    over = true;
    if (done) done(); else ask.abort();
  };
}
