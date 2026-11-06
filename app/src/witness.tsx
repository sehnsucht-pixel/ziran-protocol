// The live roll witness (109B): while the site is open, on any page, it works out each new
// roll of the last two windows and their draws from the chain's slot hashes - kept only
// about 3.4 minutes - and remembers what it got, so a character's page can show the roll
// "witnessed by this browser" against what the program recorded.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { settleWitnessed, witnessNow, type Witnessed } from "../../client/src";
import { useChain } from "./chain";
import { limit, sleep } from "./timer";

const KEEP = 400;
const Ctx = createContext<Witnessed[]>([]);
export const useWitnessed = () => useContext(Ctx);

const storeKey = (z: { program: { programId: { toBase58(): string } }; timing: { start: number } }) => `ziran.witness.${z.program.programId.toBase58()}.${z.timing.start}`;

function load(key: string): Witnessed[] {
  try { const t = localStorage.getItem(key); return t ? (JSON.parse(t) as Witnessed[]) : []; } catch { return []; }
}

export function WitnessProvider({ children }: { children: ReactNode }) {
  const { z, clock } = useChain();
  const [seen, setSeen] = useState<Witnessed[]>([]);
  const current = !clock ? null : clock.kind === "window" ? clock.window : clock.kind === "meditation" ? clock.next - 1 : clock.kind === "complete" ? 5287 : null;

  useEffect(() => { if (z) setSeen(load(storeKey(z))); }, [z]);

  useEffect(() => {
    if (!z || current === null) return;
    const key = storeKey(z);
    let stop = false;
    (async () => {
      while (!stop) {
        try {
          const have = load(key);
          const got = await limit(witnessNow(z, current, (k, s) => have.some((x) => x.key === k && x.closedSlot === s)), "the roll witness");
          // The last few, once the program has taken them, compared and the answer kept.
          const recent = [...have, ...got].slice(-KEEP);
          const settled = await limit(settleWitnessed(z, recent.slice(-24)), "the roll witness");
          if ((got.length || settled.changed) && !stop) {
            const next = [...recent.slice(0, -24), ...settled.list].slice(-KEEP);
            try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* kept for this visit only */ }
            setSeen(next);
          }
        } catch { /* next time */ }
        await sleep(20_000);
      }
    })();
    return () => { stop = true; };
  }, [z, current]);

  return <Ctx.Provider value={seen}>{children}</Ctx.Provider>;
}
