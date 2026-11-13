// What the Mine page says the miner is doing (126L, 132A): only "Running" while there's a
// seat to fill; otherwise what's true - stopped, between windows, no NFTs, or every seat full.
/** The parts of a seat this needs (activity.tsx's SeatWork). */
type Seat = { state: string; onChain: number; found: number };

export type MinerStatus =
  | { kind: "stopped" }
  | { kind: "between" }
  | { kind: "loading" }
  | { kind: "no-nfts" }
  | { kind: "all-full"; seats: number; window: number; onChain: boolean }
  | { kind: "running" };

/** `held`: how many NFTs the wallet holds, null until read; `window`: the open window, or null
 *  between windows. */
export function minerStatus(mining: boolean, window: number | null, held: number | null, seats: Seat[]): MinerStatus {
  if (!mining) return { kind: "stopped" };
  if (window === null) return { kind: "between" };
  if (held === null) return { kind: "loading" };
  if (held === 0) return { kind: "no-nfts" };
  if (seats.length && seats.every((s) => s.state === "full" || s.onChain + s.found >= 50)) {
    return { kind: "all-full", seats: seats.length, window, onChain: seats.every((s) => s.state === "full") };
  }
  return { kind: "running" };
}

/** The tag beside "Miner". */
export function minerTag(s: MinerStatus): { text: string; on: boolean } {
  switch (s.kind) {
    case "stopped": return { text: "Stopped", on: false };
    case "between": return { text: "Waiting for a window", on: false };
    case "loading": return { text: "Looking at your NFTs", on: false };
    case "no-nfts": return { text: "No NFTs", on: false };
    case "all-full": return { text: s.onChain ? "All seats full" : "All seats filled", on: true };
    case "running": return { text: "Running", on: true };
  }
}

/** The line under the tag, when there's something to say; `left`: the window's time left. */
export function minerLine(s: MinerStatus, left: string): string | null {
  switch (s.kind) {
    case "between": return "Waiting for the next window - mining starts by itself when it opens.";
    case "no-nfts": return "This wallet holds no NFTs, so there's nothing to mine. Mint one on Mint first.";
    case "all-full": {
      const n = `${s.seats} seat${s.seats === 1 ? "" : "s"}`;
      return s.onChain
        ? `All ${n} full for window ${s.window + 1} - mining resumes when window ${s.window + 2} opens, in ${left}.`
        : `All ${n} filled for window ${s.window + 1} - waiting to be sent; mining resumes when window ${s.window + 2} opens, in ${left}.`;
    }
    default: return null;
  }
}

/** Mine's line for NFTs that can't send proofs until an old window is finished (139C). */
export function stuckLine(s: { nfts: number; windows: { window: number; what: string }[] } | null): string | null {
  if (!s || s.nfts === 0) return null;
  const nfts = `${s.nfts} of your NFTs can't send proofs`;
  const ws = s.windows.map((x) => `window ${x.window + 1} (${x.what})`).join(", ");
  return `${nfts} until their last seat's window is finished: ${ws}. This page is finishing it - approve in your wallet if it asks; then they're paid and mine as usual.`;
}
