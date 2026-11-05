// What the site does for you while it's open (89G, 89H): mining seats, making tickets,
// minting wins, refunding losses and paying your last seats. It lives above the pages, so
// it keeps going while you move between them. Every step is an ordinary transaction the
// practice wallet signs; the chain checks all of it.
//
// Kept going in a hidden tab and through a slow chain (92B-92E): every step reads the time
// fresh (chainNow), the waiting happens in a worker (timer.ts), every call to the chain has
// a 20-second limit, a watchdog restarts the work if it stops moving, and the screen can be
// kept awake while it runs.
import { PublicKey } from "@solana/web3.js";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  DRAWS_PER_WINDOW,
  MATURATION_ONE,
  NO_WINDOW,
  characterHash,
  drawTimes,
  errorName,
  ticketChallenge,
  windowEnd,
} from "../../client/src";
import { chainNow, heldNfts, problemOf, useChain } from "./chain";
import { feedReset, feedSample } from "./feed";
import { NativeTickets, nativeStatus, type NativeStatus } from "./native";
import { after, limit, sleep, stallSeconds } from "./timer";

export type Cores = "most" | "gentle";
const coreCount = (c: Cores) => {
  const n = Math.max(1, navigator.hardwareConcurrency || 2);
  return c === "most" ? Math.max(1, n - 1) : Math.max(1, Math.floor(n / 2));
};

export interface LogLine { at: number; text: string; kind: "good" | "info" | "bad" }

/** One NFT's work this window, as the miner sees it. */
export interface SeatWork { number: number; chapter: number; maturation: number; onChain: number; found: number; state: "waiting" | "mining" | "sending" | "full" | "paying" }

/** The screen-awake switch (92E): on and holding, on but not possible here, or off. */
export type Awake = "holding" | "waiting" | "unavailable" | "off";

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
  keepAwake: boolean;
  setKeepAwake: (on: boolean) => void;
  awake: Awake;
  /** The native miner on this computer, when it's running and answering this site (98F). */
  native: NativeStatus | null;
}

const Ctx = createContext<Activity | null>(null);
export const useActivity = (): Activity => useContext(Ctx)!;

/** Current maturation of an NFT for a holder, as the program will measure it (84E). */
function maturationFor(heldSince: number, lastHolder: PublicKey, me: PublicKey, now: number, period: number): number {
  if (!lastHolder.equals(me)) return 0.5;
  return Math.min(1, 0.5 + 0.5 * Math.max(0, now - heldSince) / period);
}

const first32 = (b: Uint8Array) => ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;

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
  const [keepAwake, setKeepAwake] = useState(true);
  const [awake, setAwake] = useState<Awake>("off");
  const [native, setNative] = useState<NativeStatus | null>(null);
  const nativeRef = useRef<NativeStatus | null>(null);
  nativeRef.current = native;
  // Bumped by the watchdog to restart a loop (92D).
  const [miningRun, setMiningRun] = useState(0);
  const [ticketRun, setTicketRun] = useState(0);
  const restarting = useRef({ mining: false, tickets: false });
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
    let beat = Date.now(); // the loop's last pass
    let hashedAt = Date.now(); // the workers' last word

    workers.forEach((wk) => {
      wk.onmessage = (ev) => {
        const m = ev.data;
        const nft = busy.get(wk);
        hashedAt = Date.now();
        if (m.type === "rate") rates.set(wk, (m.hashes / m.ms) * 1000);
        if (m.type === "sample" && nft !== undefined) feedSample(nft, m.h0, m.match, false);
        if (m.type === "found" && nft !== undefined) {
          found.get(nft)?.push(m.counter);
          feedSample(nft, m.h0, z.seatBits, true);
        }
      };
    });
    const rateTimer = setInterval(() => setSeatRate([...rates.values()].reduce((a, b) => a + b, 0)), 1000);

    const send = async (number: number, counters: number[], w: number, why: string) => {
      if (!counters.length) return;
      const list = [...counters].sort((a, b) => a - b).map((c) => BigInt(c));
      try {
        await limit(z.send([z.submitProofsIx(me, w, number, list)], [wallet]), `sending #${number}'s proofs`);
        say(`#${number}: ${list.length} proofs in for window ${w + 1}${why}`, "good");
      } catch (e) {
        say(`#${number}: proofs not taken - ${problemOf(e)}`, "bad");
      }
      refreshRef.current();
    };

    // The watchdog (92D): the loop must pass, and busy workers must keep reporting.
    const stallMs = stallSeconds(z.timing.windowSecs) * 1000;
    (async () => {
      while (!stop) {
        await sleep(5000);
        if (stop) return;
        const quiet = Date.now() - beat > stallMs;
        const silent = busy.size > 0 && Date.now() - hashedAt > 30_000;
        if (quiet || silent) {
          say(`Mining restarted - ${quiet ? `no progress for ${Math.round((Date.now() - beat) / 1000)}s` : "the workers went quiet"}`, "bad");
          restarting.current.mining = true;
          setMiningRun((x) => x + 1);
          return;
        }
      }
    })();

    (async () => {
      say(`Mining on ${n} core${n === 1 ? "" : "s"}`);
      while (!stop) {
        beat = Date.now();
        try {
          const now = chainNow();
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
            feedReset(w, w < 0 ? null : first32(characterHash(w)), z.seatBits);
          }
          if (w < 0) { setSeats([]); await sleep(2000); continue; }
          const e = await limit(z.entry(w), "the window's record");
          if (e.openedSlot === 0) { await sleep(1500); continue; }
          const end = windowEnd(t, w)!;
          const nfts = await limit(heldNfts(z, me), "your NFTs");
          const work: SeatWork[] = [];
          const jobs: { number: number; asset: PublicKey; from: number; need: number; maturation: number }[] = [];
          for (const nft of nfts) {
            const rec = await limit<Awaited<ReturnType<typeof z.acct.nftRecord.fetch>>>(z.acct.nftRecord.fetch(z.addr.nftRecord(nft.number)), `#${nft.number}'s record`);
            const s = rec.seat;
            const mat = maturationFor(rec.heldSince.toNumber(), rec.lastHolder, me, chainNow(), z.maturationPeriod);
            const onChain = s.window === w ? s.proofs : 0;
            const item: SeatWork = { number: nft.number, chapter: nft.chapter, maturation: mat, onChain, found: found.get(nft.number)?.length ?? 0, state: "waiting" };
            if (s.window === w && !s.holder.equals(me)) { item.state = "full"; work.push(item); continue; } // sold to you this window: next window
            if (onChain >= 50 || sent.has(nft.number)) { item.state = "full"; work.push(item); continue; }
            if (s.window !== w && s.window !== NO_WINDOW && !s.settled) {
              // Pay the last seat first (85F), once its roll is in.
              const last = await limit(z.entry(s.window), "the last window's record");
              if (last.rollCaptured) {
                item.state = "paying";
                try {
                  await limit(z.settle(wallet, nft.number), `paying #${nft.number}'s last seat`);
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
          if (chainNow() >= end - 30) {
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
              hashedAt = Date.now();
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
      if (restarting.current.mining) restarting.current.mining = false;
      else { say("Mining stopped"); feedReset(-1, null, 0); }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mining, cores, z, wallet, miningRun]);

  // --- The native miner (98F): look for it every few seconds -------------------------
  useEffect(() => {
    let stop = false;
    (async () => {
      while (!stop) {
        const s = await nativeStatus();
        if (!stop) setNative((was) => {
          if (!was && s) say(`Native miner found (${s.threads} threads) - tickets will be made there`, "good");
          if (was && !s) say("The native miner stopped - tickets are made in this browser again", "info");
          return s;
        });
        await sleep(s ? 2000 : 5000);
      }
    })();
    return () => { stop = true; };
  }, [say]);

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
    // Progress, for the watchdog: the workers reporting tries on the current puzzle, a ticket
    // sent, or the loop resting because there's nothing to make. A pass of the loop alone
    // isn't progress: in the stall found in 91C the loop kept passing while the workers were
    // stuck on old puzzles.
    let beat = Date.now();
    const nativeTickets = new NativeTickets();
    const rateTimer = setInterval(() => {
      setTicketRate(nativeRef.current ? nativeRef.current.rate : (tries / Math.max(1, Date.now() - since)) * 1000);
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
            beat = Date.now();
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

    // The watchdog (92D): the loop or the workers must show progress within a draw.
    const stallMs = stallSeconds(z.timing.windowSecs) * 1000;
    (async () => {
      while (!stop) {
        await sleep(5000);
        if (stop) return;
        if (Date.now() - beat > stallMs) {
          say(`Ticket making restarted - no ticket work for ${Math.round((Date.now() - beat) / 1000)}s`, "bad");
          restarting.current.tickets = true;
          setTicketRun((x) => x + 1);
          return;
        }
      }
    })();

    (async () => {
      say(nativeRef.current ? `Making tickets on the native miner (${nativeRef.current.threads} threads)` : `Making tickets on ${n} core${n === 1 ? "" : "s"}`);
      while (!stop) {
        try {
          const now = chainNow();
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
          if (!target) { beat = Date.now(); await sleep(2000); continue; }
          // Too close to the draw's end to make and send a ticket: wait for the next draw.
          // (Starting one anyway, as before, gave up at once and started again, many times a
          // second - flooding the workers with puzzles each costing a batch of drillx work,
          // which kept them busy for draws afterwards: the laptop's stall, 91C.)
          if (target.end - chainNow() < 3) { beat = Date.now(); await sleep(Math.max(500, (target.end - chainNow()) * 1000 + 300)); continue; }
          const e = await limit(z.entry(target.w), "the window's record");
          if (e.openedSlot === 0) { beat = Date.now(); await sleep(1500); continue; }
          // The draw's own seed and difficulty (102A): opened by the chores, or by this page
          // if it gets there first.
          const open = await limit(z.ensureDrawOpen(wallet, target.w, target.d), "opening the draw");
          const bits = open.difficulty;
          const challenge = ticketChallenge(open.seed, target.w, target.d, me);
          let sol: { nonce: Uint8Array; digest: Uint8Array } | null = null;
          if (nativeRef.current) {
            // The native miner (98A): its answers, one at a time, until 2 s before the end.
            try {
              sol = await nativeTickets.next(challenge, bits, Date.now() + (target.end - chainNow() - 2) * 1000, sleep, () => stop);
              beat = Date.now();
            } catch {
              setNative(null);
              say("The native miner stopped answering - back to this browser", "info");
              continue;
            }
          } else {
            // Give up on this ticket when its draw ends (read fresh: the solve may have
            // started late in the draw).
            const cancel = after(Math.max(0, (target.end - chainNow() - 2) * 1000), () => stopCurrent());
            sol = await solveOnce(challenge, bits);
            cancel();
          }
          if (!sol || stop) continue;
          if (chainNow() >= target.end) { say(`Ticket for draw ${target.d + 1} solved just after it ended`, "info"); continue; }
          try {
            await limit(z.send([z.submitTicketIx(me, target.w, target.d, sol.nonce, sol.digest)], [wallet], 600_000), "sending the ticket");
            setTicketsMade((x) => x + 1);
            beat = Date.now();
            say(`Ticket in: window ${target.w + 1}, draw ${target.d + 1} (${bits} bits)`, "good");
          } catch (err) {
            if (errorName(err) === "DrawFull") {
              // 97C: no more tickets in this draw; wait for the next instead of solving again.
              say(`Draw ${target.d + 1} is full - waiting for the next draw`, "info");
              beat = Date.now();
              await sleep(Math.max(1000, (target.end - chainNow()) * 1000 + 500));
            } else say(`Ticket not taken - ${problemOf(err)}`, "bad");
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
      nativeTickets.stop();
      clearInterval(rateTimer);
      workers.forEach((wk) => wk.terminate());
      setTicketRate(0);
      if (restarting.current.tickets) restarting.current.tickets = false;
      else say("Ticket making stopped");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketing, cores, z, wallet, ticketRun]);

  // --- Wins and losses (83F, 83G): always on while there's a wallet -------------------
  useEffect(() => {
    if (!z || !wallet) return;
    let stop = false;
    const me = wallet.publicKey;
    (async () => {
      while (!stop) {
        try {
          const mine = await limit<Awaited<ReturnType<typeof z.acct.ticket.all>>>(z.acct.ticket.all([{ memcmp: { offset: 8, bytes: me.toBase58() } }]), "your tickets");
          for (const t of mine) {
            const won = await limit(z.ticketWon(t.publicKey), "a ticket's draw").catch(() => undefined);
            if (won === undefined || won === null) continue;
            if (won) {
              try {
                const n = await limit(z.mintFrom(wallet, t.publicKey), "minting a win");
                say(`Your ticket won: NFT #${n} minted`, "good");
              } catch (err) {
                say(`Minting a win - ${problemOf(err)}`, "bad");
              }
            } else {
              try {
                await limit(z.closeTicket(wallet, t.publicKey), "refunding a ticket");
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

  // --- Keep the screen awake while working (92E) ---------------------------------------
  useEffect(() => {
    const working = mining || ticketing;
    if (!working || !keepAwake) { setAwake("off"); return; }
    const wl = (navigator as any).wakeLock;
    if (!wl || !window.isSecureContext) { setAwake("unavailable"); return; }
    let stop = false;
    let lock: any = null;
    const take = async () => {
      if (stop || document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        lock = await wl.request("screen");
        if (stop) { lock.release(); return; }
        setAwake("holding");
        lock.addEventListener?.("release", () => { if (!stop) setAwake("waiting"); });
      } catch {
        setAwake("waiting"); // the browser said no for now (e.g. battery saver); tried again on return
      }
    };
    const onShow = () => { take(); };
    document.addEventListener("visibilitychange", onShow);
    take();
    return () => {
      stop = true;
      document.removeEventListener("visibilitychange", onShow);
      lock?.release?.().catch?.(() => {});
    };
  }, [mining, ticketing, keepAwake]);

  return (
    <Ctx.Provider value={{ mining, setMining, ticketing, setTicketing, cores, setCores, seatRate, ticketRate, seats, log, say, ticketsMade, keepAwake, setKeepAwake, awake, native }}>
      {children}
    </Ctx.Provider>
  );
}

export const maturationPct = (m: bigint) => Number((m * 1000n) / MATURATION_ONE) / 10;
