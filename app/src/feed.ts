// The live hash view's data (92G, 92H): a few of the hashes the seat workers are trying,
// how many of their first bits match the window's target, and the proofs as they're found.
// Kept outside React's context so the pages that watch it re-draw on their own, at most
// once a frame (and not at all in a hidden tab).
import { useSyncExternalStore } from "react";

export interface Sample {
  /** The hash's first 32 bits. */
  h0: number;
  /** How many of its first bits match the target's. */
  match: number;
  /** A proof: all of the seat difficulty's bits match. */
  proof: boolean;
  /** The NFT whose seat it was for. */
  nft: number;
  key: number;
}

export interface Feed {
  window: number;
  /** The target's first 32 bits (a hash of the character - it never shows the character). */
  target: number | null;
  bits: number;
  samples: Sample[];
  /** The most bits any tried hash has matched this window, short of a proof. */
  best: number;
  /** Proofs found this window, all NFTs. */
  proofs: number;
  /** The latest proof per NFT (its key), so its seat card can flash. */
  landed: Record<number, number>;
}

const empty = (): Feed => ({ window: -1, target: null, bits: 0, samples: [], best: 0, proofs: 0, landed: {} });
let feed: Feed = empty();
let key = 1;
const listeners = new Set<() => void>();
let pending = false;

function notify() {
  if (pending) return;
  pending = true;
  const go = () => { pending = false; listeners.forEach((l) => l()); };
  if (typeof requestAnimationFrame === "function" && document.visibilityState === "visible") requestAnimationFrame(go);
  else setTimeout(go, 250);
}

export const feedNow = (): Feed => feed;

/** A new window (or mining stopped): start the feed over. */
export function feedReset(window: number, target: number | null, bits: number) {
  if (feed.window === window && feed.target === target && feed.bits === bits) return;
  feed = { ...empty(), window, target, bits };
  notify();
}

export function feedSample(nft: number, h0: number, match: number, proof: boolean) {
  const s: Sample = { h0, match, proof, nft, key: key++ };
  const samples = [s, ...feed.samples].slice(0, 10);
  feed = {
    ...feed,
    samples,
    best: proof ? feed.best : Math.max(feed.best, match),
    proofs: feed.proofs + (proof ? 1 : 0),
    landed: proof ? { ...feed.landed, [nft]: s.key } : feed.landed,
  };
  notify();
}

export function useFeed(): Feed {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, feedNow);
}
