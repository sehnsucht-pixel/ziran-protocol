// What the site does for you while it's open (89G, 89H): mining seats, making tickets,
// minting wins, refunding losses and paying your last seats. It lives above the pages, so
// it keeps going while you move between them. Every step is an ordinary transaction the
// practice wallet signs; the chain checks all of it.
import { PublicKey } from "@solana/web3.js";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  DRAWS_PER_WINDOW,
  MATURATION_ONE,
  NO_WINDOW,
  characterHash,
  drawTimes,
  ticketChallenge,
  windowEnd,
} from "../../client/src";
import { heldNfts, problemOf, useChain } from "./chain";

export type Cores = "most" | "gentle";
const coreCount = (c: Cores) => {
  const n = Math.max(1, navigator.hardwareConcurrency || 2);
  return c === "most" ? Math.max(1, n - 1) : Math.max(1, Math.floor(n / 2));
};

export interface LogLine { at: number; text: string; kind: "good" | "info" | "bad" }

/** One NFT's work this window, as the miner sees it. */
export interface SeatWork { number: number; chapter: number; maturation: number; onChain: number; found: number; state: "waiting" | "mining" | "sending" | "full" | "paying" }

interface Activity {
  mining: boolean;
  setMining: (on: boolean) => void;
  ticketing: boolean;
  setTicketing: (on: boolean) => void;
  cores: Cores;
  setCores: (c: Cores) => void;
  seatRate: number;
  ticketRate: number;
  seats: SeatWork[];
  log: LogLine[];
  say: (text: string, kind?: LogLine["kind"]) => void;
  ticketsMade: number;
}

const Ctx = createContext<Activity | null>(null);
export const useActivity = (): Activity => useContext(Ctx)!;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Current maturation of an NFT for a holder, as the program will measure it (84E). */
function maturationFor(heldSince: number, lastHolder: PublicKey, me: PublicKey, now: number, period: number): number {
  if (!lastHolder.equals(me)) return 0.5;
  return Math.min(1, 0.5 + 0.5 * Math.max(0, now - heldSince) / period);
}

export function ActivityProvider({ children }: { children: ReactNode }) {
  const chain = useChain();
  const { z, wallet } = chain;
  const [mining, setMining] = useState(false);
  const [ticketing, setTicketing] = useState(false);
  const [cores, setCores] = useState<Cores>("most");
  const [seatRate, setSeatRate] = useState(0);
  const [ticketRate, setTicketRate] = useState(0);
  const [seats, setSeats] = useState<SeatWork[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  const [ticketsMade, setTicketsMade] = useState(0);
  const nowRef = useRef(chain.now);
  nowRef.current = chain.now;
  const refreshRef = useRef(chain.refresh);
  refreshRef.current = chain.refresh;

  const say = useCallback((text: string, kind: LogLine["kind"] = "info") => {
    setLog((l) => [{ at: Date.now(), text, kind }, ...l].slice(0, 40));
  }, []);

  // --- Seat mining (89G) -------------------------------------------------------------
  useEffect(() => {
    if (!mining || !z || !wallet) return;
    let stop = false;
    const me = wallet.publicKey;
    const n = coreCount(cores);
    const workers = Array.from({ length: n }, () => new Worker(new URL("./workers/seat.ts", import.meta.url), { type: "module" }));
    const busy = new Map<Worker, number>(); // worker -> NFT number
    const found = new Map<number, number[]>(); // NFT -> counters found this window (unsent)
    const rates = new Map<Worker, number>();
    let window = -1;
    let jobId = 1;
    const sent = new Set<number>(); // NFTs whose seat is full or flushed this window

    workers.forEach((wk) => {
      wk.onmessage = (ev) => {
        const m = ev.data;
        const nft = busy.get(wk);
        if (m.type === "rate") rates.set(wk, (m.hashes / m.ms) * 1000);
        if (m.type === "found" && nft !== undefined) found.get(nft)?.push(m.counter);
      };
    });
    const rateTimer = setInterval(() => setSeatRate([...rates.values()].reduce((a, b) => a + b, 0)), 1000);

    const send = async (number: number, counters: number[], w: number, why: string) => {
      if (!counters.length) return;
      const list = [...counters].sort((a, b) => a - b).map((c) => BigInt(c));
      try {
        await z.send([z.submitProofsIx(me, w, number, list)], [wallet]);
        say(`#${number}: ${list.length} proofs in for window ${w + 1}${why}`, "good");
      } catch (e) {
        say(`#${number}: proofs not taken - ${problemOf(e)}`, "bad");
      }
      refreshRef.current();
    };

    (async () => {
      say(`Mining on ${n} core${n === 1 ? "" : "s"}`);
      while (!stop) {
        try {
          const now = nowRef.current;
          const t = z.timing;
          // Which window is open now?
          let w = -1;
          for (let i = Math.max(t.first, window); i < 5288; i++) {
            const end = windowEnd(t, i);
            if (end === null) break;
            const s = end - t.windowSecs;
            if (now < s) break;
            if (now < end) { w = i; break; }
          }
          if (w !== window) {
            // A new window: whatever was in progress belongs to the old one.
            workers.forEach((wk) => wk.postMessage({ type: "stop" }));
            busy.clear(); found.clear(); sent.clear();
            window = w;
          }
          if (w < 0) { setSeats([]); await sleep(2000); continue; }
          const e = await z.entry(w);
          if (e.openedSlot === 0) { await sleep(1500); continue; }
          const end = windowEnd(t, w)!;
          const nfts = await heldNfts(z, me);
          const work: SeatWork[] = [];
          const jobs: { number: number; asset: PublicKey; from: number; need: number; maturation: number }[] = [];
          for (const nft of nfts) {
            const rec = await z.acct.nftRecord.fetch(z.addr.nftRecord(nft.number));
            const s = rec.seat;
            const mat = maturationFor(rec.heldSince.toNumber(), rec.lastHolder, me, now, z.maturationPeriod);
            const onChain = s.window === w ? s.proofs : 0;
            const item: SeatWork = { number: nft.number, chapter: nft.chapter, maturation: mat, onChain, found: found.get(nft.number)?.length ?? 0, state: "waiting" };
            if (s.window === w && !s.holder.equals(me)) { item.state = "full"; work.push(item); continue; } // sold to you this window: next window
            if (onChain >= 50 || sent.has(nft.number)) { item.state = "full"; work.push(item); continue; }
            if (s.window !== w && s.window !== NO_WINDOW && !s.settled) {
              // Pay the last seat first (85F), once its roll is in.
              const last = await z.entry(s.window);
              if (last.rollCaptured) {
                item.state = "paying";
                try {
                  await z.settle(wallet, nft.number);
                  say(`#${nft.number}: window ${s.window + 1}'s seat paid`, "good");
                  refreshRef.current();
                } catch (err) {
                  say(`#${nft.number}: paying its last seat - ${problemOf(err)}`, "bad");
                }
              }
              work.push(item);
              continue;
            }
            item.state = [...busy.values()].includes(nft.number) ? "mining" : "waiting";
            work.push(item);
            const from = s.window === w ? Number(BigInt(s.nextCounter.toString())) : 0;
            jobs.push({ number: nft.number, asset: nft.asset, from, need: 50 - onChain, maturation: mat });
          }
          // Most matured first: their proofs pay more (76I).
          jobs.sort((a, b) => b.maturation - a.maturation);
          // Seats that are done: send them.
          for (const [nft, counters] of found) {
            const job = jobs.find((j) => j.number === nft);
            if (job && counters.length >= job.need) {
              found.delete(nft);
              sent.add(nft);
              for (const [wk, b] of busy) if (b === nft) busy.delete(wk);
              await send(nft, counters.slice(0, job.need), w, "");
            }
          }
          // 30 seconds before the end, send what's found (84I).
          if (now >= end - 30) {
            for (const [nft, counters] of found) {
              if (sent.has(nft) || !counters.length) continue;
              sent.add(nft);
              await send(nft, counters, w, " (window closing)");
            }
            workers.forEach((wk) => wk.postMessage({ type: "stop" }));
            busy.clear();
          } else {
            // Give idle workers the next NFT that nobody is mining.
            const target = characterHash(w);
            for (const wk of workers) {
              if (busy.has(wk)) continue;
              const job = jobs.find((j) => ![...busy.values()].includes(j.number) && !sent.has(j.number));
              if (!job) break;
              busy.set(wk, job.number);
              if (!found.has(job.number)) found.set(job.number, []);
              const already = found.get(job.number)!;
              const from = already.length ? already[already.length - 1] + 1 : job.from;
              wk.postMessage({ type: "mine", id: jobId++, seed: e.seed, asset: job.asset.toBytes(), target, bits: z.seatBits, from, want: job.need - already.length });
            }
          }
          setSeats(work.map((s) => ({ ...s, found: found.get(s.number)?.length ?? s.found, state: [...busy.values()].includes(s.number) ? "mining" : s.state })));
        } catch (err) {
          say(`Mining: ${problemOf(err)}`, "bad");
        }
        await sleep(1500);
      }
    })();
    return () => {
      stop = true;
      clearInterval(rateTimer);
      workers.forEach((wk) => wk.terminate());
      setSeatRate(0);
      say("Mining stopped");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mining, cores, z, wallet]);

  // --- Tickets (89H) -----------------------------------------------------------------
  useEffect(() => {
    if (!ticketing || !z || !wallet) return;
    let stop = false;
    const me = wallet.publicKey;
    const n = coreCount(cores);
    const workers = Array.from({ length: n }, () => new Worker("/drillx/worker.js"));
    let id = 1;
    let tries = 0;
    let since = Date.now();
    const rateTimer = setInterval(() => {
      setTicketRate((tries / Math.max(1, Date.now() - since)) * 1000);
      tries = 0; since = Date.now();
    }, 2000);

    const solveOnce = (challenge: Uint8Array, bits: number) =>
      new Promise<{ nonce: Uint8Array; digest: Uint8Array } | null>((resolve) => {
        const my = id++;
        let done = false;
        const last = new Map<Worker, number>();
        workers.forEach((wk, i) => {
          wk.onmessage = (ev) => {
            const m = ev.data;
            if (m.id !== my) return;
            if (m.type === "tries") { tries += m.tries - (last.get(wk) ?? 0); last.set(wk, m.tries); }
            if (m.type === "solved" && !done) {
              tries += m.tries - (last.get(wk) ?? 0);
              done = true;
              workers.forEach((x) => x.postMessage({ type: "stop" }));
              resolve({ nonce: Uint8Array.from(m.nonce), digest: Uint8Array.from(m.digest) });
            }
          };
          wk.postMessage({ type: "solve", id: my, challenge, bits, first: (Math.floor(Math.random() * 1e9) + i * 1e10).toString() });
        });
        stopCurrent = () => { if (!done) { done = true; workers.forEach((x) => x.postMessage({ type: "stop" })); resolve(null); } };
      });
    let stopCurrent = () => {};

    (async () => {
      say(`Making tickets on ${n} core${n === 1 ? "" : "s"}`);
      while (!stop) {
        try {
          const now = nowRef.current;
          const t = z.timing;
          let target: { w: number; d: number; end: number } | null = null;
          for (let w = t.first; w < 5288; w++) {
            const we = windowEnd(t, w);
            if (we === null) break;
            if (now >= we) continue;
            if (now < we - t.windowSecs) break;
            for (let d = 0; d < DRAWS_PER_WINDOW; d++) {
              const dt = drawTimes(t, w, d)!;
              if (now >= dt.start && now < dt.end && z.slotsIn(w, d) > 0) target = { w, d, end: dt.end };
            }
            break;
          }
          if (!target) { await sleep(2000); continue; }
          const e = await z.entry(target.w);
          if (e.openedSlot === 0) { await sleep(1500); continue; }
          const bits = await z.ticketDifficulty(target.w, target.d);
          const challenge = ticketChallenge(e.seed, target.w, target.d, me);
          // Give up on this ticket when its draw ends.
          const timer = setTimeout(() => stopCurrent(), Math.max(0, (target.end - nowRef.current - 2) * 1000));
          const sol = await solveOnce(challenge, bits);
          clearTimeout(timer);
          if (!sol || stop) continue;
          try {
            await z.send([z.submitTicketIx(me, target.w, target.d, sol.nonce, sol.digest)], [wallet], 600_000);
            setTicketsMade((x) => x + 1);
            say(`Ticket in: window ${target.w + 1}, draw ${target.d + 1} (${bits} bits)`, "good");
          } catch (err) {
            say(`Ticket not taken - ${problemOf(err)}`, "bad");
          }
        } catch (err) {
          say(`Tickets: ${problemOf(err)}`, "bad");
          await sleep(2000);
        }
      }
    })();
    return () => {
      stop = true;
      stopCurrent();
      clearInterval(rateTimer);
      workers.forEach((wk) => wk.terminate());
      setTicketRate(0);
      say("Ticket making stopped");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketing, cores, z, wallet]);

  // --- Wins and losses (83F, 83G): always on while there's a wallet -------------------
  useEffect(() => {
    if (!z || !wallet) return;
    let stop = false;
    const me = wallet.publicKey;
    (async () => {
      while (!stop) {
        try {
          const mine = await z.acct.ticket.all([{ memcmp: { offset: 8, bytes: me.toBase58() } }]);
          for (const t of mine) {
            const won = await z.ticketWon(t.publicKey).catch(() => undefined);
            if (won === undefined || won === null) continue;
            if (won) {
              try {
                const n = await z.mintFrom(wallet, t.publicKey);
                say(`Your ticket won: NFT #${n} minted`, "good");
              } catch (err) {
                say(`Minting a win - ${problemOf(err)}`, "bad");
              }
            } else {
              try {
                await z.closeTicket(wallet, t.publicKey);
                say("A ticket didn't win; its rent came back", "info");
              } catch { /* someone else closed it, or try again next pass */ }
            }
            refreshRef.current();
          }
        } catch { /* try again */ }
        await sleep(4000);
      }
    })();
    return () => { stop = true; };
  }, [z, wallet, say]);

  return (
    <Ctx.Provider value={{ mining, setMining, ticketing, setTicketing, cores, setCores, seatRate, ticketRate, seats, log, say, ticketsMade }}>
      {children}
    </Ctx.Provider>
  );
}

export const maturationPct = (m: bigint) => Number((m * 1000n) / MATURATION_ONE) / 10;
