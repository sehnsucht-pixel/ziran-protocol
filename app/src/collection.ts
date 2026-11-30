// Every NFT's totals and who holds them (163A-163C), for the pages: the background reader
// (collectionreader.ts), started once a visit, and a hook that follows it.
import { useEffect, useState } from "react";
import type { Ziran } from "../../client/src";
import { CollectionReader, type CollectionDeps, type CollectionState } from "./collectionreader";

let reader: CollectionReader | null = null;

/** Starts the background reading for this program, once per visit. */
export function startCollection(z: Ziran, deps: CollectionDeps): () => void {
  if (reader) return () => undefined;
  const r = new CollectionReader(z, async () => (await z.ledger()).nftCount, deps, `ziran.collection.${z.program.programId.toBase58()}`);
  reader = r;
  void r.run();
  return () => { r.stop(); if (reader === r) reader = null; };
}

/** The reading as it stands, kept up to date. */
export function useCollection(): CollectionState | null {
  const [s, set] = useState<CollectionState | null>(reader?.state ?? null);
  useEffect(() => {
    if (reader) return reader.subscribe(set);
    // Started a moment after this page: look again until it is.
    let un: (() => void) | null = null;
    const t = setInterval(() => { if (reader) { clearInterval(t); un = reader.subscribe(set); } }, 500);
    return () => { clearInterval(t); un?.(); };
  }, []);
  return s;
}
