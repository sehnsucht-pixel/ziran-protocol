// Seat proofs this device has found but not yet sent, kept in the browser (117A, 117B), so a
// closed tab, a reload or the watchdog's restart doesn't lose them. Only the open window's
// are kept: a new window replaces the old. Nothing here is trusted - the chain checks every
// proof - and anything the chain already has is dropped before sending (117A).
//
// Several tabs of one browser share the store, so a save adds to what is there rather than
// replacing it, and a sent proof is taken out by name.

/** What `localStorage` offers; passed in so the checks can run in Node. */
export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** At most this many proofs kept for one NFT (a seat takes 50; the rest is room for tabs that
 *  found the same ones). */
export const KEEP_PER_NFT = 100;

interface Saved { w: number; n: Record<string, number[]> }

export function proofKey(z: { program: { programId: { toBase58(): string } }; timing: { start: number } }, wallet: string) {
  // A fresh chain is a new game: its own key, as the history cache does (103A).
  return `ziran.proofs.${z.program.programId.toBase58()}.${z.timing.start}.${wallet}`;
}

function read(store: Store, key: string): Saved | null {
  try {
    const t = store.getItem(key);
    if (!t) return null;
    const s = JSON.parse(t) as Saved;
    return typeof s?.w === "number" && s.n && typeof s.n === "object" ? s : null;
  } catch {
    return null;
  }
}

function write(store: Store, key: string, s: Saved) {
  try {
    if (Object.keys(s.n).length === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify(s));
  } catch { /* storage full or off: this visit's proofs still go out */ }
}

/** Counters in order, each once, whole numbers only, at most `KEEP_PER_NFT`. */
export function tidy(list: number[]): number[] {
  return [...new Set(list.filter((c) => Number.isSafeInteger(c) && c >= 0))].sort((a, b) => a - b).slice(0, KEEP_PER_NFT);
}

/** Only the proofs the chain can still take: at or past the seat's next counter (117A). */
export function above(list: number[], next: number): number[] {
  return list.filter((c) => c >= next);
}

/** The proofs kept for window `w`, by NFT number. Another window's are cleared. */
export function restore(store: Store, key: string, w: number): Map<number, number[]> {
  const s = read(store, key);
  const out = new Map<number, number[]>();
  if (!s) return out;
  if (s.w !== w) { write(store, key, { w, n: {} }); return out; }
  for (const [k, v] of Object.entries(s.n)) {
    const list = Array.isArray(v) ? tidy(v) : [];
    if (list.length) out.set(Number(k), list);
  }
  return out;
}

/** Adds this page's unsent proofs for window `w` to what is kept. */
export function save(store: Store, key: string, w: number, found: Map<number, number[]>) {
  const s = read(store, key);
  const n: Record<string, number[]> = s && s.w === w ? { ...s.n } : {};
  for (const [nft, list] of found) {
    const merged = tidy([...(n[nft] ?? []), ...list]);
    if (merged.length) n[nft] = merged;
  }
  write(store, key, { w, n });
}

/** Takes the given proofs out - sent, or below what the chain has (117A). */
export function forget(store: Store, key: string, w: number, nft: number, counters: number[]) {
  const s = read(store, key);
  if (!s || s.w !== w || !s.n[nft]) return;
  const drop = new Set(counters);
  const left = s.n[nft].filter((c) => !drop.has(c));
  if (left.length) s.n[nft] = left; else delete s.n[nft];
  write(store, key, s);
}

/** How many proofs are kept for window `w`, all NFTs. */
export function countKept(store: Store, key: string, w: number): number {
  const s = read(store, key);
  return s && s.w === w ? Object.values(s.n).reduce((a, v) => a + (Array.isArray(v) ? v.length : 0), 0) : 0;
}

/** The browser's storage, or nothing if it's off (private mode in some browsers). */
export function browserStore(): Store | null {
  try {
    const s = globalThis.localStorage;
    if (!s) return null;
    s.getItem("ziran.probe");
    return s;
  } catch {
    return null;
  }
}

// --- Remembering the Mining switch (117C) --------------------------------------------
const MINING_ON = "ziran.mining.on";

export function miningWasOn(store: Store | null): boolean {
  try { return store?.getItem(MINING_ON) === "1"; } catch { return false; }
}
export function rememberMining(store: Store | null, on: boolean) {
  try { if (on) store?.setItem(MINING_ON, "1"); else store?.removeItem(MINING_ON); } catch { /* this visit only */ }
}

// --- Spreading one wallet's NFTs across devices (117G) -------------------------------
/** The order a device works its NFTs in: most matured first, as before (76I); NFTs equally
 *  matured - usually all of them, once fully matured - in an order of this device's own, so
 *  two devices tend to start on different NFTs. `salt` is picked once per page. */
export function workOrder<T extends { number: number; maturation: number }>(jobs: T[], salt: number): T[] {
  const rank = (n: number) => {
    // A small mix of the NFT's number and the page's salt (any spread will do).
    let h = (n ^ salt) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  };
  const m = (x: number) => Math.round(x * 1000); // equal to a tenth of a percent
  return [...jobs].sort((a, b) => m(b.maturation) - m(a.maturation) || rank(a.number) - rank(b.number));
}
