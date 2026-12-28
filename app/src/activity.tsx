// What the site does for you while it's open (89G, 89H): mining seats, making tickets,
// minting wins, refunding losses and paying your last seats. It lives above the pages, so
// it keeps going while you move between them. Every step is an ordinary transaction the
// practice wallet signs; the chain checks all of it.
//
// Kept going in a hidden tab and through a slow chain (92B-92E): every step reads the time
// fresh (chainNow), the waiting happens in a worker (timer.ts), every call to the chain has
// a 20-second limit, a watchdog restarts the work if it stops moving, and the screen can be
// kept awake while it runs.
import { UNSURE_SECS, isUnsure, keepLimit, readLimit } from "./ticketlimit";
import { holdTab } from "./onetab";
import { RefundBook, alreadyBack } from "./refundbook";
import { TicketFinder, sentKey, ticketTrouble } from "./ticketfinder";
import { PublicKey } from "@solana/web3.js";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  mayMintIn,
  DRAWS_PER_WINDOW,
  MATURATION_ONE,
  NO_WINDOW,
  characterHash,
  drawTimes,
  drawIndex,
  errorName,
  isWinner,
  isTokenAccount,
  rollReady,
  ticketChallenge,
  windowEnd,
  WALLET_BATCH_MAX,
  type Signer,
} from "../../client/src";
import { chainNow, forgetHeld, heldNfts, problemOf as problemOfBase, useChain, canWork } from "./chain";
import { feedReset, feedSample } from "./feed";
import { NativeTickets, nativeStatus, type NativeStatus } from "./native";
import { TabWatch } from "./othertab";
import { above, browserStore, forget, miningWasOn, proofKey, rememberMining, restore, save, workOrder } from "./proofstore";
import { Asking, isBusy, isDeclined } from "./asking";
import { BACKSTOP_MS, type SentTicket, pendingTickets, scanDue, stillPending } from "./ticketscan";
import { type HeldTicket, forgetTickets, keepTickets, keptTickets, nonceOf, sendBy, ticketKey } from "./ticketstore";
import { approvals, realName } from "./realwallet";
import { useMiningKey } from "./miningkey";
import { nftWalletKey, noteNftWallet } from "./walletmemo";
import { after, limit, sleep, stallSeconds } from "./timer";

export type Cores = "most" | "gentle";

/** "Use my native miner", remembered in the browser (120G). */
const NATIVE_ON = "ziran.native.on";

/** How long a send waits for a real wallet's owner to approve (114B). */
const APPROVAL_WAIT_MS = 10 * 60_000;
/** With a real wallet, seats are sent together (114B): when every NFT's seat is full, five
 *  minutes after the first is, or two minutes before the window ends - time to approve (a
 *  sixth of a window at most, for the play build's 6-minute windows). */
const walletFlushSecs = (windowSecs: number) => Math.min(120, windowSecs / 6);
const walletSeatWaitMs = (windowSecs: number) => Math.min(5 * 60_000, (windowSecs / 6) * 1000);
/** With a real wallet, tickets are sent together: in production about once a draw - 90 s
 *  before it ends, or sooner if 8 are waiting (129A; 25 before Solflare's limit was found) or the first has waited 10 minutes (a quarter
 *  and a third of a draw at most, for the play build's 1-minute draws). Sending late costs
 *  nothing: every ticket in a draw has the same chance, whenever it came in. */
// One approval's worth (129A): sent as soon as this many are solved.
const WALLET_TICKET_BATCH = WALLET_BATCH_MAX;
const walletTicketWaitMs = (drawSecs: number) => Math.min(10 * 60_000, (drawSecs / 3) * 1000);
const walletTicketFlushSecs = (drawSecs: number) => Math.min(90, drawSecs / 4);
/** With a real wallet, losing tickets' rent is asked back together: one approval's worth
 *  (8 since 129; ten before), or once the oldest has waited an hour. */
const WALLET_REFUND_BATCH = WALLET_BATCH_MAX;
const WALLET_REFUND_WAIT_MS = 60 * 60_000;
/** A window or draw nobody has opened this long after it began is opened by this page (114N):
 *  after the chores' turns (at most 15 s), and longer with a real wallet, which asks. */
const OPEN_AFTER_SECS = { key: 20, wallet: 30 } as const;
/** The same for a draw: a page holding a key opens it at once, as before (102A). */
const OPEN_DRAW_AFTER_SECS = { key: 0, wallet: 30 } as const;
/** 115B: a page with something riding on a roll - a seat in that window, a ticket in that
 *  draw - closes it and captures its roll itself if nobody has this long after it ended
 *  (the chores' turns take at most 15 s, and a roll is ready 34 blocks after its fixed slot).
 *  A roll left uncaptured for 512 blocks - about 1.7 minutes at 200 ms a block - ages out with
 *  no second roll (115A, 148B). */
const STAKE_AFTER_SECS = { key: 45, wallet: 60 } as const;
/** Retry a page's own close or capture no sooner than this. */
const STAKE_RETRY_MS = 20_000;
const coreCount = (c: Cores) => {
  const n = Math.max(1, navigator.hardwareConcurrency || 2);
  return c === "most" ? Math.max(1, n - 1) : Math.max(1, Math.floor(n / 2));
};

export interface LogLine { at: number; text: string; kind: "good" | "info" | "bad" }

/** One of your tickets, as the Mint page lists it. */
export interface MyTicket { key: string; window: number; draw: number; number: number; of: number | null; slots: number | null; state: "waiting" | "won" | "lost" | "expired" | "lapsed" }

/** One NFT's work this window, as the miner sees it. */
export interface StuckSeats { nfts: number; windows: { window: number; what: string }[] }
export interface SeatWork { number: number; chapter: number; maturation: number; onChain: number; found: number; state: "waiting" | "mining" | "sending" | "full" | "paying" }

/** The screen-awake switch (92E): on and holding, on but not possible here, or off. */
export type Awake = "holding" | "waiting" | "unavailable" | "off";

interface Activity {
  mining: boolean;
  setMining: (on: boolean) => void;
  ticketing: boolean;
  setTicketing: (on: boolean) => void;
  cores: Cores;
  /** The most tickets made for one draw, or null for no limit (173A). */
  ticketLimit: number | null;
  setTicketLimit: (n: number | null) => void;
  /** This wallet's tickets in the running draw, and whether that's all for it (173E). */
  drawTickets: { draw: number; n: number; resting: boolean } | null;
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
  /** "Use my native miner" (120G): only then does the page look for it. */
  nativeOn: boolean;
  setNativeOn: (on: boolean) => void;
  /** Looked and found none (or it stopped): the page has stopped looking. */
  nativeMissed: boolean;
  /** Look for it once more. */
  lookAgain: () => void;
  /** Your tickets, newest first (read by the wins loop, 114F). */
  myTickets: MyTicket[] | undefined;
  /** Why your tickets can't be read, or aren't acted on here (171C); null when all's well. */
  ticketTrouble: string | null;
  /** Going through the wallet's transactions for tickets sent elsewhere (171B). */
  ticketsLooking: { done: number; of: number } | null;
  /** Proofs found this window and not yet sent (117A, 117F). */
  unsent: number;
  /** Sends every seat's unsent proofs now, and keeps mining (117F). */
  sendNow: () => void;
  /** A manual send is on its way (117F). */
  sendingNow: boolean;
  /** Tickets solved and held for the next approval (128B). */
  ticketsHeld: number;
  /** Sends the held tickets now, even one, and keeps making more (128B). */
  sendTicketsNow: () => void;
  /** A manual ticket send is on its way (128B). */
  sendingTicketsNow: boolean;
  /** When the held tickets go by themselves, on this device's clock (130A); null if none held. */
  ticketsSendBy: number | null;
  /** Tickets are waiting for the owner's approval in the wallet (130A). */
  ticketsAwaiting: boolean;
  /** Other tabs of this browser making tickets for this wallet (130E). */
  otherTicketTabs: number;
  /** Other tabs of this browser mining the same wallet (117H). */
  otherTabs: number;
  /** Whether the work asks the wallet - false with a key in the page, or while the mining key
   *  signs for it (142B). */
  signsWithWallet: boolean;
  /** How many NFTs the wallet holds, as the miner last read it; null until read (132A). */
  heldCount: number | null;
  /** NFTs that can't send proofs until an old window is finished, and those windows (139C). */
  stuckSeats: StuckSeats | null;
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
  const { z, wallet, view } = chain;
  // Who signs the work (142B): this browser's mining key when the wallet has named it - the
  // wallet isn't asked - or else the wallet itself. Whose work it is stays the wallet's (`me`).
  const mk = useMiningKey();
  // While it isn't known yet whether this browser's key is the wallet's, nobody signs (172E): the
  // wallet was asked to approve, right after a reload, work its key was about to do.
  const signer = useMemo<Signer | null>(() => (!wallet || mk.pending ? null : mk.signer ?? wallet), [wallet, mk.signer, mk.pending]);
  // Under the key's low mark new tickets wait (142D); proofs, mints and refunds carry on.
  const keyLow = useRef(false);
  keyLow.current = !!mk.signer && mk.low;
  // Said as the key's when it signed (142B): "the mining key is out of SOL", not the wallet.
  const byKeyNow = useRef(false);
  byKeyNow.current = !!mk.signer;
  const problemOf = (e: unknown) => problemOfBase(e, byKeyNow.current);
  // Chores this page steps in for - opening a window or draw, closing and rolling its own
  // stakes - wait the chores' turns with the mining key, as with a wallet (142B, found in the
  // browser run): the key paying for every new draw record and opening draws ahead of the
  // helpers spent most of its SOL on a fresh chain. The key still sends its own work at once.
  const patience = (s: Signer): "key" | "wallet" => (s !== wallet ? "wallet" : s.kind);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [myTickets, setMyTickets] = useState<MyTicket[] | undefined>(undefined);
  // Set when a ticket of yours goes in, so the wins loop looks for it (114F).
  const ticketsDirty = useRef(true);
  // Tickets this page sent since the last scan of your tickets (135B): shown as waiting at once,
  // and the scan runs when their draw ends - when the chain's numbering of them matters -
  // rather than after every send.
  const sentTickets = useRef<SentTicket[]>([]);
  // The tickets this browser has sent, followed at their own addresses (171A).
  const finder = useMemo(() => {
    if (!z || !wallet) return null;
    const me = wallet.publicKey;
    return new TicketFinder(z, me, browserStore(), sentKey(z, me.toBase58()), {
      chainNow, drawEnd: (i) => drawTimes(z.timing, Math.floor(i / DRAWS_PER_WINDOW), i % DRAWS_PER_WINDOW)?.end ?? 0, words: problemOfBase, pace: { sleep },
    });
  }, [z, wallet]);
  // What has been refunded, or is on its way, for this wallet (172C).
  const refundBook = useRef(new RefundBook());
  const finderRef = useRef(finder);
  finderRef.current = finder;
  const [ticketTroubleLine, setTicketTrouble] = useState<string | null>(null);
  const [ticketsLooking, setTicketsLooking] = useState<{ done: number; of: number } | null>(null);
  // The Mining switch is remembered (117C): on after a reload or a return if it was on.
  const [mining, setMiningState] = useState(() => miningWasOn(browserStore()));
  const setMining = useCallback((on: boolean) => { rememberMining(browserStore(), on); setMiningState(on); }, []);
  const [unsent, setUnsent] = useState(0);
  const [sendingNow, setSendingNow] = useState(false);
  const [otherTabs, setOtherTabs] = useState(0);
  // Bumped by the Send now button (117F); the mining loop sends on its next pass.
  const sendNowAsk = useRef(0);
  const sendNow = useCallback(() => { sendNowAsk.current++; }, []);
  // The same for tickets (128B): the tickets loop sends what it holds on its next pass.
  const sendTicketsAsk = useRef(0);
  // Set by the tickets loop: stops the puzzle being solved, so the send needn't wait for it.
  const interruptTickets = useRef<() => void>(() => {});
  const sendTicketsNow = useCallback(() => { sendTicketsAsk.current++; setSendingTicketsNow(true); interruptTickets.current(); }, []);
  const [ticketsHeld, setTicketsHeld] = useState(0);
  const [sendingTicketsNow, setSendingTicketsNow] = useState(false);
  const [ticketsSendBy, setTicketsSendBy] = useState<number | null>(null);
  const [ticketsAwaiting, setTicketsAwaiting] = useState(false);
  const [otherTicketTabs, setOtherTicketTabs] = useState(0);
  const [heldCount, setHeldCount] = useState<number | null>(null);
  const [stuckSeats, setStuckSeats] = useState<StuckSeats | null>(null);
  const [ticketing, setTicketing] = useState(false);
  const [cores, setCores] = useState<Cores>("most");
  // The most tickets a draw (173A); read afresh by the loop at each pass.
  const [ticketLimit, setTicketLimitState] = useState<number | null>(() => readLimit(browserStore()));
  const ticketLimitNow = useRef(ticketLimit);
  const setTicketLimit = useCallback((n: number | null) => { ticketLimitNow.current = n; setTicketLimitState(n); keepLimit(browserStore(), n); }, []);
  const [drawTickets, setDrawTickets] = useState<{ draw: number; n: number; resting: boolean } | null>(null);
  const [seatRate, setSeatRate] = useState(0);
  const [ticketRate, setTicketRate] = useState(0);
  const [seats, setSeats] = useState<SeatWork[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  const [ticketsMade, setTicketsMade] = useState(0);
  const [keepAwake, setKeepAwake] = useState(true);
  const [awake, setAwake] = useState<Awake>("off");
  const [native, setNative] = useState<NativeStatus | null>(null);
  // 120G: "Use my native miner", remembered; "Look again" bumps `nativeLook`.
  const [nativeOn, setNativeOnState] = useState(() => { try { return localStorage.getItem(NATIVE_ON) === "1"; } catch { return false; } });
  const [nativeLook, setNativeLook] = useState(0);
  const [nativeMissed, setNativeMissed] = useState(false);
  // An answer that didn't check out (O-09): the miner isn't used again this visit.
  const nativeBad = useRef(false);
  const setNativeOn = useCallback((on: boolean) => {
    try { if (on) localStorage.setItem(NATIVE_ON, "1"); else localStorage.removeItem(NATIVE_ON); } catch { /* this visit only */ }
    setNativeMissed(false);
    setNativeOnState(on);
  }, []);
  const lookAgain = useCallback(() => { nativeBad.current = false; setNativeMissed(false); setNativeLook((n) => n + 1); }, []);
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

  // A send that a real wallet has to approve may wait for its owner: up to 10 minutes,
  // not the 20 s an ordinary call gets (114B).
  const sendLimit = (ms = APPROVAL_WAIT_MS) => (signer?.kind === "wallet" ? ms : undefined);

  // When each kind of work may ask the wallet again (120B): one rule for every loop, kept
  // for the connected wallet.
  const asking = useMemo(() => new Asking(signer?.kind === "wallet", undefined, () => approvals.waiting > 0), [signer]);

  // 115B: closes and captures this page's own stakes - windows its seats are in, draws its
  // tickets are in - when the chores haven't, all in one approval with a real wallet.
  const stakeTried = useRef(new Map<string, number>());
  const rescue = useCallback(async (steps: { name: string; ix: () => Promise<any> }[]) => {
    if (!z || !signer || !steps.length) return;
    const due = steps.filter((x) => Date.now() - (stakeTried.current.get(x.name) ?? 0) >= STAKE_RETRY_MS && asking.may(x.name));
    if (!due.length) return;
    for (const x of due) stakeTried.current.set(x.name, Date.now());
    try {
      const results = await limit(z.sendBatch(signer, due.map((x) => ({ ixs: [x.ix()] }))), "the chores for your seats and tickets", sendLimit());
      const done = due.filter((_, i) => results[i].ok).map((x) => x.name);
      due.forEach((x, i) => (results[i].ok ? asking.ok(x.name) : asking.failed(x.name)));
      if (done.length) say(`Done by this page - nobody else had: ${done.join(", ")}`, "info");
    } catch (err) {
      // Declined, or someone did them first: tried again later if still needed (120B).
      for (const x of due) asking.threw(x.name, err);
    }
    viewRef.current?.hurry(5_000);
  }, [z, signer, say, asking]);

  // Mining and ticket making are work: the shared view reads at its busy pace around each
  // boundary while either runs (114F).
  useEffect(() => {
    if (!view) return;
    view.setWorking("mining", mining);
    view.setWorking("tickets", ticketing);
    return () => { view.setWorking("mining", false); view.setWorking("tickets", false); };
  }, [view, mining, ticketing]);

  // --- Seat mining (89G) -------------------------------------------------------------
  useEffect(() => {
    // Work needs your own node (136B): the public node is for looking.
    if (!mining || !z || !wallet || !signer || !canWork()) return;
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
    // Your NFTs and their records, read again only when something changed (114F): a new
    // window, a send or a payment of yours, or a minute gone by.
    let held: Awaited<ReturnType<typeof heldNfts>> = [];
    let recs: any[] = [];
    let readAt = 0;
    let stale = true;
    // Unsent proofs are kept in the browser as they're found (117A), so a closed tab, a
    // reload or a restart by the watchdog (117B) picks them up again.
    const store = browserStore();
    const key = proofKey(z, me.toBase58());
    // This page's own order for equally matured NFTs (117G).
    const salt = (Math.random() * 2 ** 32) >>> 0;
    let sendNowSeen = sendNowAsk.current;
    // NFTs whose seller's account rent this page has told about (120A).
    const toldRent = new Set<number>();
    // NFTs waiting for the wallet because the mining key can't open a seller's ZIRAN account.
    const noSellerAccount = new Set<number>();
    // Other tabs of this browser mining this wallet (117H).
    const tabs = new TabWatch(me.toBase58(), setOtherTabs);

    workers.forEach((wk) => {
      wk.onmessage = (ev) => {
        const m = ev.data;
        const nft = busy.get(wk);
        hashedAt = Date.now();
        if (m.type === "rate") rates.set(wk, (m.hashes / m.ms) * 1000);
        if (m.type === "sample" && nft !== undefined) feedSample(nft, m.h0, m.match, false);
        if (m.type === "found" && nft !== undefined) {
          const list = found.get(nft);
          if (list) {
            list.push(m.counter);
            if (store && window >= 0) save(store, key, window, new Map([[nft, list]]));
          }
          feedSample(nft, m.h0, z.seatBits, true);
        }
      };
    });
    const rateTimer = setInterval(() => setSeatRate([...rates.values()].reduce((a, b) => a + b, 0)), 1000);

    // Seats being sent now; `firstReady`: when a seat first sat full and unsent this window.
    // When the wallet may be asked again is `asking`'s (120B).
    const inFlight = new Set<number>();
    let sendingSeats = false;
    let firstReady = 0;
    let openTried = -1;
    const flushSecs = signer.kind === "wallet" ? walletFlushSecs(z.timing.windowSecs) : 30;
    /** Sends seats together - one approval for all with a real wallet (114B). A seat whose
     *  last one is unpaid pays it in the same transaction (114B, 85F). A seat counts as sent
     *  only once the chain has taken it (114E); one not taken keeps its proofs to try again.
     *  `done`: nothing more is mined for the seat this window - it's full, or the window is
     *  closing; a seat sent early by hand (117F) keeps mining. */
    const sendSeats = async (list: { number: number; counters: number[]; settle: PublicKey | null; why: string; done: boolean }[], w: number, byHand = false) => {
      sendingSeats = true;
      if (byHand) setSendingNow(true);
      for (const x of list) inFlight.add(x.number);
      try {
        const items = list.map((x) => ({
          ixs: [...(x.settle ? [z.settleIx(signer.publicKey, x.number, x.settle)] : []), z.proofsIxFor(signer.publicKey, me, w, x.number, [...x.counters].sort((a, b) => a - b).map((c) => BigInt(c)))],
          units: x.settle ? 400_000 : undefined,
        }));
        const results = await limit(z.sendBatch(signer, items), list.length === 1 ? `sending #${list[0].number}'s proofs` : `sending ${list.length} seats' proofs`, sendLimit());
        results.forEach((r, i) => {
          const x = list[i];
          if (r.ok) {
            asking.ok(`seat #${x.number}`);
            if (store) forget(store, key, w, x.number, x.counters);
            if (x.done) {
              sent.add(x.number);
              found.delete(x.number);
            } else {
              // Sent by hand before the seat was full: the rest are still to find (117F).
              const out = new Set(x.counters);
              const left = found.get(x.number);
              if (left) found.set(x.number, left.filter((c) => !out.has(c)));
            }
            say(`#${x.number}: ${x.counters.length} proofs in for window ${w + 1}${x.settle ? ", its last seat paid" : ""}${x.why}`, "good");
          } else {
            // Refused: not asked again for a minute, then longer (120B).
            asking.failed(`seat #${x.number}`);
            say(`#${x.number}: proofs not taken - ${problemOf(r.error)}`, "bad");
          }
        });
      } catch (e) {
        for (const x of list) asking.threw(`seat #${x.number}`, e);
        if (!isBusy(e)) say(`Proofs not sent - ${problemOf(e)}`, "bad");
      } finally {
        for (const x of list) inFlight.delete(x.number);
        sendingSeats = false;
        if (byHand) setSendingNow(false);
        stale = true;
        refreshRef.current();
      }
    };

    // The watchdog (92D): the loop must pass, and busy workers must keep reporting.
    const stallMs = stallSeconds(z.timing.windowSecs) * 1000;
    (async () => {
      while (!stop) {
        await sleep(5000);
        if (stop) return;
        // Waiting for the wallet's owner to approve is not a stall.
        if (approvals.waiting > 0 || sendingSeats) { beat = Date.now(); hashedAt = Date.now(); }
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
            firstReady = 0;
            window = w;
            // Proofs this device found earlier in this window, kept in the browser (117A, 117B).
            if (w >= 0 && store) {
              const back = restore(store, key, w);
              let count = 0;
              for (const [nft, list] of back) { found.set(nft, list); count += list.length; }
              if (count) say(`${count} proof${count === 1 ? "" : "s"} found earlier on this device picked up for window ${w + 1}`, "good");
            }
            feedReset(w, w < 0 ? null : first32(characterHash(w)), z.seatBits);
            stale = true;
          }
          if (w < 0) { setSeats([]); await sleep(2000); continue; }
          const v = viewRef.current;
          const e = v?.entry(w) ?? (await limit(z.entry(w), "the window's record"));
          const end = windowEnd(t, w)!;
          if (e.openedSlot === 0) {
            v?.hurry(5_000);
            // Nobody has opened it (114N): after the chores' turns, this page does.
            if (openTried !== w && asking.may("open window") && chainNow() - (end - t.windowSecs) >= OPEN_AFTER_SECS[patience(signer)]) {
              openTried = w;
              try {
                await limit(z.sendAs(signer, [z.openWindowIx(w)]), "opening the window", sendLimit());
                say(`Window ${w + 1} opened by this page - nobody else had`, "info");
              } catch (err) {
                if (errorName(err) !== "WindowAlreadyOpen") { asking.threw("open window", err); say(`Opening the window - ${problemOf(err)}`, "bad"); }
              }
              refreshRef.current();
            }
            await sleep(1500);
            continue;
          }
          if (stale || Date.now() - readAt > 60_000) {
            held = await limit(heldNfts(z, me), "your NFTs");
            setHeldCount(held.length);
            // The wallet that holds NFTs here, remembered for the warning on another (132D).
            if (wallet.kind === "wallet") noteNftWallet(store, nftWalletKey(z), { address: me.toBase58(), name: realName() ?? "a wallet" }, held.length);
            // All their records in one read.
            recs = held.length ? await limit<any[]>(z.acct.nftRecord.fetchMultiple(held.map((n) => z.addr.nftRecord(n.number))), "your NFTs' records") : [];
            readAt = Date.now();
            stale = false;
          }
          const nfts = held;
          // 115B: the windows your last seats are in, closed and their rolls captured by
          // this page if the chores haven't, after their turn.
          const slot = v?.snap?.slot ?? 0;
          const steps: { name: string; ix: () => Promise<any> }[] = [];
          // 139A: any window, however old - from the chain when the shared view doesn't hold it
          // (read at most every 10 s since 138A). Before, a window older than the view's three
          // was skipped, and an NFT whose last seat was there could never send proofs again.
          const stuck = new Map<number, string>();
          for (const sw of new Set(recs.filter((r) => r && r.seat.window !== NO_WINDOW && r.seat.window < w && !r.seat.settled).map((r) => r.seat.window as number))) {
            const e2 = v?.entry(sw) ?? (await limit(z.entry(sw), "the last seat's window"));
            if (e2.rollCaptured || chainNow() - windowEnd(t, sw)! < STAKE_AFTER_SECS[patience(signer)]) continue;
            stuck.set(sw, e2.closedSlot === 0 ? "closing" : "its roll");
            if (e2.closedSlot === 0) steps.push({ name: `close ${sw + 1}`, ix: () => z.closeWindowIx(sw) });
            else if (rollReady(slot, e2.openedSlot, e2.closedSlot, t.windowSecs, e2.pace)) steps.push({ name: `window ${sw + 1}'s roll`, ix: () => z.captureWindowRollIx(sw) });
          }
          if (steps.length) void rescue(steps);
          // What Mine says about NFTs held back by such a window (139C).
          const heldBack = recs.filter((r) => r && !r.seat.settled && stuck.has(r.seat.window)).length;
          const nextStuck = heldBack ? { nfts: heldBack, windows: [...stuck].map(([window, what]) => ({ window, what })) } : null;
          setStuckSeats((was) => (JSON.stringify(was) === JSON.stringify(nextStuck) ? was : nextStuck));
          const work: SeatWork[] = [];
          const jobs: { number: number; asset: PublicKey; from: number; need: number; maturation: number; settle: PublicKey | null; payable: boolean }[] = [];
          for (const [i, nft] of nfts.entries()) {
            const rec = recs[i];
            if (!rec) continue;
            const s = rec.seat;
            const mat = maturationFor(rec.heldSince.toNumber(), rec.lastHolder, me, chainNow(), z.maturationPeriod);
            const onChain = s.window === w ? s.proofs : 0;
            const item: SeatWork = { number: nft.number, chapter: nft.chapter, maturation: mat, onChain, found: found.get(nft.number)?.length ?? 0, state: "waiting" };
            if (s.window === w && !s.holder.equals(me)) { item.state = "full"; work.push(item); continue; } // sold to you this window: next window
            if (onChain >= 50 || sent.has(nft.number)) { item.state = "full"; work.push(item); continue; }
            // Its last seat unpaid: paid in the same transaction as these proofs (114B), once
            // that window's roll is in (85F) - mining starts meanwhile.
            let settle: PublicKey | null = null, payable = true;
            if (s.window !== w && s.window !== NO_WINDOW && !s.settled) {
              const last = v?.entry(s.window) ?? (await limit(z.entry(s.window), "the last window's record"));
              settle = s.holder;
              payable = last.rollCaptured;
              // 120A: an NFT you bought pays its seller's last seat with your first proofs; if
              // the seller has no ZIRAN account yet, you open it - said once, plainly.
              if (payable && !s.holder.equals(me) && !toldRent.has(nft.number)) {
                toldRent.add(nft.number);
                if (!isTokenAccount(await limit(z.conn.getAccountInfo(z.ziranAccount(s.holder), "confirmed"), "the seller's ZIRAN account"))) {
                  // The mining key can't open it (only the NFT's holder or the seller may, 107E):
                  // this NFT waits for the wallet (142B, flagged).
                  if (signer !== wallet) { noSellerAccount.add(nft.number); say(`#${nft.number}: its seller's last seat must be paid before it mines, and they have no ZIRAN account - only your wallet can open one for them (about 0.0008 SOL). Turn mining while you're away off for one window to send it with your wallet.`, "bad"); }
                  else say(`#${nft.number}: its seller's last seat is paid with your first proofs. They have no ZIRAN account yet, so it opens one for them: about 0.0008 SOL of rent from you, theirs to keep.`, "info");
                }
              }
              if (noSellerAccount.has(nft.number)) payable = false;
            }
            item.state = inFlight.has(nft.number) ? "sending" : [...busy.values()].includes(nft.number) ? "mining" : "waiting";
            work.push(item);
            const from = s.window === w ? Number(BigInt(s.nextCounter.toString())) : 0;
            // Proofs the chain already has past - sent by another device, or by this one
            // before a reload - are dropped, so they can't sink a whole send (117A).
            const mine = found.get(nft.number);
            if (mine?.length) {
              const kept = above(mine, from);
              if (kept.length !== mine.length) {
                if (store) forget(store, key, w, nft.number, mine.filter((c) => c < from));
                found.set(nft.number, kept);
              }
            }
            jobs.push({ number: nft.number, asset: nft.asset, from, need: 50 - onChain, maturation: mat, settle, payable });
          }
          // Most matured first: their proofs pay more (76I); equally matured ones in this
          // page's own order, so two devices tend to start on different NFTs (117G).
          jobs.splice(0, jobs.length, ...workOrder(jobs, salt));
          // Seats that are done. A full seat's workers are free for the next NFT.
          const have = (j: (typeof jobs)[number]) => found.get(j.number)?.length ?? 0;
          for (const j of jobs) if (have(j) >= j.need) for (const [wk, b] of busy) if (b === j.number) busy.delete(wk);
          const ready = jobs.filter((j) => have(j) >= j.need && !inFlight.has(j.number) && j.payable);
          if (ready.length && !firstReady) firstReady = Date.now();
          const closing = chainNow() >= end - flushSecs;
          // When to send (114B): with a key at once; with a real wallet together - every seat
          // full, five minutes after the first was, or near the end (84I) - one approval.
          let toSend: { number: number; counters: number[]; settle: PublicKey | null; why: string; done: boolean }[] = [];
          if (closing) {
            toSend = jobs.filter((j) => have(j) > 0 && !inFlight.has(j.number) && j.payable)
              .map((j) => ({ number: j.number, counters: found.get(j.number)!.slice(0, j.need), settle: j.settle, why: have(j) >= j.need ? "" : " (window closing)", done: true }));
          } else if (ready.length && (signer.kind === "key" || jobs.every((j) => have(j) >= j.need || inFlight.has(j.number)) || Date.now() - firstReady > walletSeatWaitMs(z.timing.windowSecs))) {
            toSend = ready.map((j) => ({ number: j.number, counters: found.get(j.number)!.slice(0, j.need), settle: j.settle, why: "", done: true }));
          }
          // Send now, by hand (117F): every seat's unsent proofs, full or not, one approval;
          // mining carries on for the seats that aren't full.
          if (sendNowAsk.current !== sendNowSeen && !sendingSeats) {
            sendNowSeen = sendNowAsk.current;
            const list = jobs.filter((j) => have(j) > 0 && !inFlight.has(j.number) && j.payable)
              .map((j) => ({ number: j.number, counters: found.get(j.number)!.slice(0, j.need), settle: j.settle, why: " (sent now)", done: have(j) >= j.need }));
            const waiting = jobs.filter((j) => have(j) > 0 && !j.payable).length;
            if (waiting) say(`${waiting} seat${waiting === 1 ? " waits" : "s wait"} for the last window's roll before ${waiting === 1 ? "it" : "they"} can be sent`, "info");
            if (list.length) {
              firstReady = 0;
              void sendSeats(list, w, true);
            } else if (!waiting) say("Nothing to send yet: no unsent proofs this window", "info");
            toSend = [];
          }
          // Seats refused lately wait their turn (120B).
          toSend = toSend.filter((x) => asking.may(`seat #${x.number}`));
          if (toSend.length && !sendingSeats) {
            firstReady = 0;
            void sendSeats(toSend, w);
          }
          if (closing) {
            workers.forEach((wk) => wk.postMessage({ type: "stop" }));
            busy.clear();
          } else {
            // Give idle workers the next NFT that nobody is mining.
            const target = characterHash(w);
            for (const wk of workers) {
              if (busy.has(wk)) continue;
              const job = jobs.find((j) => ![...busy.values()].includes(j.number) && !sent.has(j.number) && !inFlight.has(j.number) && (found.get(j.number)?.length ?? 0) < j.need);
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
          setUnsent(jobs.reduce((a, j) => a + Math.min(have(j), j.need), 0));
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
      tabs.stop();
      setOtherTabs(0);
      setHeldCount(null);
      setStuckSeats(null);
      setUnsent(0);
      setSendingNow(false);
      setSeatRate(0);
      if (restarting.current.mining) restarting.current.mining = false;
      else { say("Mining stopped"); feedReset(-1, null, 0); }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mining, cores, z, signer, miningRun]);

  // --- The native miner (98F, 120G) ---------------------------------------------------
  // Looked for only once its owner switches on "Use my native miner" on Mint: a page that
  // reaches into this computer unasked makes browsers ask every visitor about their local
  // network (O-07). Found, it's checked every 2 s; gone or never there, the page stops
  // looking until "Look again".
  useEffect(() => {
    if (!nativeOn) { setNative(null); return; }
    let stop = false;
    (async () => {
      let found = false;
      while (!stop) {
        const s = nativeBad.current ? null : await nativeStatus();
        if (stop) return;
        if (s) {
          if (!found) say(`Native miner found (${s.threads} threads) - tickets will be made there`, "good");
          found = true;
          setNative(s);
          await sleep(2000);
          continue;
        }
        setNative(null);
        say(found ? "The native miner stopped - tickets are made in this browser again" : "No native miner answered on this computer - tickets are made in this browser (Look again on Mint)", "info");
        setNativeMissed(true);
        return;
      }
    })();
    return () => { stop = true; };
  }, [nativeOn, nativeLook, say]);

  // --- Tickets (89H) -----------------------------------------------------------------
  useEffect(() => {
    if (!ticketing || !z || !wallet || !signer || !canWork()) return; // your own node (136B)
    let stop = false;
    const me = wallet.publicKey;
    // Made by the mining key (142B): told once when its SOL runs low and tickets wait (142D).
    const byKey = signer !== wallet;
    let toldLow = false;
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
    let nativeBusy = false; // the native miner has a job of ours (173E: told to rest at the limit)
    // Solved tickets not yet sent (114B): with a real wallet they go together, one approval.
    // Each is also kept in the browser until sent (126G, 130B), and picked up again after a
    // reload in the same draw (130C).
    type Solved = HeldTicket;
    let batch: Solved[] = [];
    const tstore = browserStore();
    const tkey = ticketKey(z, me.toBase58());
    let restoredFor = -1;
    const drop = (list: Solved[]) => { if (tstore) forgetTickets(tstore, tkey, list.map(nonceOf)); };
    let shownSendBy: number | null = null;
    const showSendBy = (t: number | null) => { if (t !== shownSendBy) { shownSendBy = t; setTicketsSendBy(t); } };
    // Other tabs of this browser making tickets for this wallet (130E), as for mining (117H).
    const ticketTabs = new TabWatch(me.toBase58(), setOtherTicketTabs, undefined, "ziran.tickets");
    let batchStarted = 0;
    let sendTicketsSeen = sendTicketsAsk.current;
    let sendingTickets = false;
    let fullDraw = -1; // a draw found full (97C): no more solving for it
    // The wallet's latest mint (147A): undefined until read; null if it has never minted.
    let lastMint: number | null | undefined;
    let lastMintRead = 0;
    let toldMinted = -1;
    let openTried = -1;
    // A draw this page has tried to open (120B): tried once; if that didn't open it, the page
    // waits for someone else to rather than asking again every pass.
    let openDrawTried = -1;
    /** Puts tickets back to be asked for again (130D): a declined or failed approval keeps
     *  them, while their draw is open (the next pass drops them if it has ended). */
    const putBack = (list: Solved[], started: number) => {
      if (!list.length) return;
      batch = [...list, ...batch];
      batchStarted = Math.min(started, batchStarted || started);
      setTicketsHeld(batch.length);
    };
    /** The wallet's side said no (declined, didn't sign, another approval open) - not the chain. */
    const walletSide = (e: unknown) => isDeclined(e) || isBusy(e) || /didn't sign/i.test(String((e as Error)?.message ?? e));
    const addressOf = (x: Solved) => z.addr.ticket(x.w, x.d, me, x.nonce).toBase58();
    // Sent, but the answer never came (173B): counted until the chain can be asked for sure.
    const unsure = new Map<string, number>();
    /** This wallet's tickets for a draw: sent (from any tab, before or after a reload) or being
     *  sent, and those solved and waiting to go. */
    const countFor = (di: number) => new Set([...(finderRef.current?.inDraw(di) ?? []), ...batch.filter((x) => drawIndex(x.w, x.d) === di).map(addressOf)]).size;
    let shown = "";
    const showDraw = (di: number, n: number, resting: boolean) => { const k = `${di}.${n}.${resting}`; if (k !== shown) { shown = k; setDrawTickets({ draw: di, n, resting }); } };
    let toldFull = -1;
    const sendTickets = async (list: Solved[], started: number) => {
      sendingTickets = true;
      // Remembered before they go (171A): one whose answer never comes back is still followed -
      // and counted for the draw's limit (173B).
      finderRef.current?.remember(list.map((x) => ({ key: addressOf(x), draw: drawIndex(x.w, x.d) })));
      setTicketsHeld(0);
      showSendBy(null);
      const isWallet = signer.kind === "wallet";
      try {
        const items = list.map((x) => ({ ixs: [z.ticketIxFor(signer.publicKey, me, x.w, x.d, x.nonce, x.digest)], units: 600_000 }));
        // Our own check first (128A), with a real wallet: the node runs the first ticket as it
        // stands, so a wallet's "failed to simulate" can be told from a ticket that really fails.
        if (signer.kind === "wallet") {
          try {
            const sim = await z.simulateItem(me, items[0]);
            if (sim.ok) say(`Our own check: the ticket runs on the chain${sim.units !== null ? ` (${sim.units.toLocaleString()} compute units)` : ""} - asking your wallet for ${list.length}`, "info");
            else say(`Our own check: the ticket fails on the chain - ${sim.error}${sim.said.length ? ` - ${sim.said.join(" | ")}` : ""}`, "bad");
          } catch (err) {
            say(`Our own check couldn't run - ${problemOf(err)}`, "info");
          }
        }
        if (isWallet) setTicketsAwaiting(true);
        const results = await limit(
          z.sendBatch(signer, items),
          list.length === 1 ? "sending the ticket" : `sending ${list.length} tickets`, sendLimit(),
        );
        let ok = 0, refused = 0;
        const back: Solved[] = [];
        results.forEach((r, i) => {
          const x = list[i];
          if (r.ok) {
            ok++;
            drop([x]);
            finderRef.current?.sent(r.signature);
            sentTickets.current.push({ key: addressOf(x), w: x.w, d: x.d, end: drawTimes(z.timing, x.w, x.d)!.end });
          }
          // A later approval of the batch declined or not signed (129B): kept for the next ask
          // (130D). Only the chain's own refusals drop a ticket.
          else if (isWallet && walletSide(r.error)) back.push(x);
          else if (errorName(r.error) === "DrawFull") {
            fullDraw = drawIndex(x.w, x.d);
            drop([x]);
            finderRef.current?.forget([addressOf(x)]);
          } else {
            refused++;
            drop([x]);
            // Refused outright, it isn't a ticket; sent with no word back, it may be.
            if (isUnsure(r.error)) unsure.set(addressOf(x), Date.now()); else finderRef.current?.forget([addressOf(x)]); say(`Ticket not taken - ${problemOf(r.error)}`, "bad"); }
        });
        if (back.length) { asking.threw("tickets", (results.find((r) => !r.ok) as any).error); putBack(back, started); say(`${back.length} ticket${back.length === 1 ? "" : "s"} kept - asked for again in a minute`, "info"); }
        // Every one refused for its own reason: not asked again for a minute, then longer (120B).
        if (refused && !ok) asking.failed("tickets");
        else asking.ok("tickets");
        if (ok) {
          const x = list[0];
          setTicketsMade((n) => n + ok);
          say(ok === 1 ? `Ticket in: window ${x.w + 1}, draw ${x.d + 1} (${x.bits} bits)` : `${ok} tickets in: window ${x.w + 1}, draw ${x.d + 1}`, "good");
        }
        if (fullDraw === drawIndex(list[0].w, list[0].d)) say(`Draw ${list[0].d + 1} is full - waiting for the next draw`, "info");
      } catch (err) {
        asking.threw("tickets", err);
        // With a real wallet the tickets are kept and asked for again (130D); a key in the page
        // asks nobody, so what it couldn't send is let go, as before.
        if (isWallet) {
          putBack(list, started);
          if (!isBusy(err)) say(`Tickets not sent - ${problemOf(err)} - ${list.length} kept, asked for again in a minute`, "bad");
        } else {
          drop(list);
          for (const x of list) unsure.set(addressOf(x), Date.now());
          if (!isBusy(err)) say(`Tickets not sent - ${problemOf(err)}`, "bad");
        }
      } finally {
        sendingTickets = false;
        setSendingTicketsNow(false);
        setTicketsAwaiting(false);
        beat = Date.now();
      }
    };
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
    interruptTickets.current = () => stopCurrent();

    // The watchdog (92D): the loop or the workers must show progress within a draw.
    const stallMs = stallSeconds(z.timing.windowSecs) * 1000;
    (async () => {
      while (!stop) {
        await sleep(5000);
        if (stop) return;
        // Waiting for the wallet's owner to approve is not a stall.
        if (approvals.waiting > 0 || sendingTickets) beat = Date.now();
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
          // Tickets solved for a draw that has ended were never sent: gone with it.
          if (batch.length && (!target || drawIndex(batch[0].w, batch[0].d) !== drawIndex(target.w, target.d))) {
            say(`${batch.length} ticket${batch.length === 1 ? "" : "s"} for draw ${batch[0].d + 1} weren't sent before it ended`, "bad");
            drop(batch);
            batch = [];
            setTicketsHeld(0);
            showSendBy(null);
          }
          if (!target) { beat = Date.now(); await sleep(2000); continue; }
          // The mining key low on SOL (142D): new tickets wait until some is put on it.
          if (byKey && keyLow.current) {
            if (!toldLow) { toldLow = true; say("The mining key is low on SOL: new tickets wait until some is put on it (Keep, the helper card). Proofs, mints and refunds carry on.", "bad"); }
            beat = Date.now();
            await sleep(5000);
            continue;
          }
          toldLow = false;
          // One NFT a wallet a window (147A, 147C): once this wallet has minted in the window, the
          // program refuses its tickets for the window's later draws - so none are made. Its
          // latest mint is read every 20 s (one small account).
          if (Date.now() - lastMintRead > 20_000) {
            lastMintRead = Date.now();
            lastMint = await limit(z.lastMintWindow(me), "your wallet's last mint").catch(() => lastMint);
          }
          if (!mayMintIn(lastMint ?? null, target.w)) {
            if (batch.length) { drop(batch); batch = []; setTicketsHeld(0); showSendBy(null); }
            if (toldMinted !== target.w) { toldMinted = target.w; say(`This wallet has minted its NFT for window ${target.w + 1} - one a wallet a window. Tickets start again with the next window.`, "info"); }
            beat = Date.now();
            await sleep(5000);
            continue;
          }
          // Tickets kept from before - a reload, a closed tab, another tab (130C, 130E) - for this
          // draw are taken up once; any the chain already has are dropped first (one read).
          const di = drawIndex(target.w, target.d);
          if (restoredFor !== di && tstore) {
            restoredFor = di;
            const mine = new Set(batch.map(nonceOf));
            const kept = keptTickets(tstore, tkey, di).filter((x) => !mine.has(nonceOf(x)));
            if (kept.length) {
              const addrs = kept.map((x) => z.addr.ticket(x.w, x.d, me, x.nonce));
              const infos: (unknown | null)[] = [];
              for (let i = 0; i < addrs.length; i += 100) infos.push(...(await limit(z.conn.getMultipleAccountsInfo(addrs.slice(i, i + 100), "confirmed"), "your kept tickets")));
              const inAlready = kept.filter((_, i) => infos[i] !== null);
              const fresh = kept.filter((_, i) => infos[i] === null);
              drop(inAlready);
              if (fresh.length) {
                if (!batch.length) batchStarted = Date.now();
                batch.push(...fresh);
                setTicketsHeld(batch.length);
                say(`Picked up ${fresh.length} unsent ticket${fresh.length === 1 ? "" : "s"} from before`, "info");
              }
            }
          }
          const isWallet = signer.kind === "wallet";
          // The draw's limit (173A): what's sent, on its way and waiting to go all count.
          const most = ticketLimitNow.current;
          if (most !== null && batch.length && !sendingTickets) {
            // Lowered since, or kept from before it was set: what's over isn't sent.
            const room = Math.max(0, most - (countFor(di) - batch.length));
            if (batch.length > room) { drop(batch.slice(room)); batch = batch.slice(0, room); setTicketsHeld(batch.length); }
          }
          const have = countFor(di);
          const enough = most !== null && have >= most;
          showDraw(di, have, enough);
          const left = target.end - chainNow();
          const drawSecs = z.timing.windowSecs / DRAWS_PER_WINDOW;
          const flushAt = walletTicketFlushSecs(drawSecs);
          // Send what's solved (114B): with a key at once; with a real wallet together - 25, a
          // third of the draw after the first (at most 10 minutes), or near the draw's end - one
          // approval.
          // Send now (128B): the owner asked; what's held goes, even one ticket.
          const byHand = sendTicketsAsk.current !== sendTicketsSeen;
          if (byHand && !batch.length && !sendingTickets) { sendTicketsSeen = sendTicketsAsk.current; setSendingTicketsNow(false); }
          if (batch.length && !sendingTickets && (byHand || asking.may("tickets"))
            && (!isWallet || byHand || enough || batch.length >= WALLET_TICKET_BATCH || Date.now() - batchStarted >= walletTicketWaitMs(drawSecs) || left <= flushAt)) {
            sendTicketsSeen = sendTicketsAsk.current;
            const list = batch;
            const started = batchStarted;
            batch = [];
            batchStarted = 0;
            if (isWallet) void sendTickets(list, started);
            else await sendTickets(list, started);
            continue;
          }
          // When the held tickets go by themselves (130A), for the Mint page.
          showSendBy(isWallet && batch.length && !sendingTickets
            ? sendBy(batchStarted, walletTicketWaitMs(drawSecs), target.end, flushAt, chainNow() * 1000 - Date.now())
            : null);
          // Enough for this draw (173E): nothing is solved until the next one, or the limit is
          // raised. One sent without an answer is looked for once it can't still be on its way;
          // if it never got there, another takes its place.
          if (enough) {
            beat = Date.now();
            if (nativeRef.current && nativeBusy) { nativeBusy = false; void nativeTickets.stop(); }
            if (toldFull !== di && !batch.length && !sendingTickets) { toldFull = di; say(`${have} ticket${have === 1 ? "" : "s"} in draw ${target.d + 1}: that's your limit. The next draw starts afresh, unless one of these wins.`, "info"); }
            const old = [...unsure].filter(([, at]) => Date.now() - at > UNSURE_SECS * 1000).map(([k]) => k).slice(0, 10);
            if (old.length) {
              const infos = await limit(z.conn.getMultipleAccountsInfo(old.map((k) => new PublicKey(k)), "confirmed"), "your tickets");
              finderRef.current?.forget(old.filter((_, i) => infos[i] === null));
              for (const k of old) unsure.delete(k);
              continue;
            }
            await sleep(2000);
            continue;
          }
          // Too close to the draw's end to make and send a ticket: wait for the next draw.
          // (Starting one anyway, as before, gave up at once and started again, many times a
          // second - flooding the workers with puzzles each costing a batch of drillx work,
          // which kept them busy for draws afterwards: the laptop's stall, 91C.) With a real
          // wallet, its owner needs time to approve, so solving stops earlier.
          const stopAt = isWallet ? flushAt : 3;
          if (left < stopAt || fullDraw === drawIndex(target.w, target.d)) { beat = Date.now(); await sleep(Math.max(500, Math.min(left * 1000 + 300, 5_000))); continue; }
          const v = viewRef.current;
          const e = v?.entry(target.w) ?? (await limit(z.entry(target.w), "the window's record"));
          const drawStart = drawTimes(z.timing, target.w, target.d)!.start;
          if (e.openedSlot === 0) {
            beat = Date.now();
            v?.hurry(5_000);
            // Nobody has opened the window (114N): after the chores' turns, this page does.
            const winStart = windowEnd(z.timing, target.w)! - z.timing.windowSecs;
            if (openTried !== target.w && asking.may("open window") && chainNow() - winStart >= OPEN_AFTER_SECS[patience(signer)]) {
              openTried = target.w;
              try {
                await limit(z.sendAs(signer, [z.openWindowIx(target.w)]), "opening the window", sendLimit());
                say(`Window ${target.w + 1} opened by this page - nobody else had`, "info");
              } catch (err) {
                if (errorName(err) !== "WindowAlreadyOpen") { asking.threw("open window", err); say(`Opening the window - ${problemOf(err)}`, "bad"); }
              }
              refreshRef.current();
            }
            await sleep(1500);
            continue;
          }
          // The draw's own seed and difficulty (102A): opened by the chores, or by this page
          // if nobody has (at once with a key; after the chores' turns with a real wallet,
          // which asks). Read from the shared view when it has it (114F).
          let open = v?.openDraw(target.w, target.d) || null;
          if (!open) {
            if (chainNow() - drawStart < OPEN_DRAW_AFTER_SECS[patience(signer)]) { beat = Date.now(); v?.hurry(5_000); await sleep(1500); continue; }
            // Once a draw (120B, O-02): if this page's try didn't open it - declined, refused -
            // it waits for the chores or another page instead of asking every two seconds.
            const di = drawIndex(target.w, target.d);
            if (openDrawTried === di || !asking.may("open draw")) { beat = Date.now(); v?.hurry(5_000); await sleep(3000); continue; }
            openDrawTried = di;
            try {
              open = await limit(z.ensureDrawOpen(signer, target.w, target.d), "opening the draw", sendLimit());
              asking.ok("open draw");
            } catch (err) {
              asking.threw("open draw", err);
              // Only another approval open in the wallet: try again on a later pass.
              if (isBusy(err)) { openDrawTried = -1; await sleep(1000); continue; }
              say(`Opening draw ${target.d + 1} - ${problemOf(err)}; waiting for someone else to`, "bad");
              await sleep(3000);
              continue;
            }
          }
          const bits = open.difficulty;
          const challenge = ticketChallenge(open.seed, target.w, target.d, me);
          const giveUpAt = target.end - (isWallet ? flushAt : 2);
          let sol: { nonce: Uint8Array; digest: Uint8Array } | null = null;
          if (nativeRef.current) {
            // The native miner (98A): its answers, one at a time, until it's time to send.
            try {
              nativeBusy = true;
              sol = await nativeTickets.next(challenge, bits, Date.now() + (giveUpAt - chainNow()) * 1000, sleep, () => stop);
              beat = Date.now();
            } catch {
              setNative(null);
              say("The native miner stopped answering - back to this browser", "info");
              continue;
            }
            // Checked here before the wallet sees it (O-09): anything that answers on the
            // miner's port could be another program, and junk would only be refused on chain
            // after an approval. This browser's own digest for that nonce is the one sent.
            if (sol) {
              const digest = await checkAnswer(workers[0], challenge, bits, sol.nonce);
              if (!digest) {
                nativeBad.current = true;
                setNative(null);
                say("The native miner's answer didn't check out - it isn't used again this visit; tickets are made in this browser", "bad");
                continue;
              }
              sol = { nonce: sol.nonce, digest };
            }
          } else {
            // Give up on this ticket when it's time to send (read fresh: the solve may have
            // started late in the draw).
            const cancel = after(Math.max(0, (giveUpAt - chainNow()) * 1000), () => stopCurrent());
            sol = await solveOnce(challenge, bits);
            cancel();
          }
          if (!sol || stop) continue;
          if (chainNow() >= target.end) { say(`Ticket for draw ${target.d + 1} solved just after it ended`, "info"); continue; }
          if (!batch.length) batchStarted = Date.now();
          const solved = { w: target.w, d: target.d, nonce: sol.nonce, digest: sol.digest, bits };
          batch.push(solved);
          if (tstore) keepTickets(tstore, tkey, drawIndex(target.w, target.d), [solved]);
          setTicketsHeld(batch.length);
          beat = Date.now();
        } catch (err) {
          say(`Tickets: ${problemOf(err)}`, "bad");
          await sleep(2000);
        }
      }
    })();
    return () => {
      stop = true;
      stopCurrent();
      interruptTickets.current = () => {};
      ticketTabs.stop();
      setOtherTicketTabs(0);
      setTicketsHeld(0);
      setTicketsSendBy(null);
      setTicketsAwaiting(false);
      setSendingTicketsNow(false);
      nativeTickets.stop();
      clearInterval(rateTimer);
      workers.forEach((wk) => wk.terminate());
      setTicketRate(0);
      setDrawTickets(null);
      if (restarting.current.tickets) restarting.current.tickets = false;
      else say("Ticket making stopped");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketing, cores, z, signer, ticketRun]);

  // --- Wins and losses (83F, 83G): always on while there's a wallet -------------------
  // Your tickets are looked up (one scan) when one of yours has just gone in, every 30 s
  // while any are waiting, and every 2 minutes otherwise (114F). Whether each has won is
  // read from the draws' records the shared view already holds; only draws further back
  // than it reads cost a call, all in one.
  useEffect(() => {
    if (!z || !wallet || !signer || !canWork()) { setMyTickets(undefined); return; } // your own node (136B)
    let stop = false;
    const me = wallet.publicKey;
    let mine: { publicKey: PublicKey; account: any }[] = [];
    let scannedAt = 0;
    let elsewhereAt = 0;
    let unread: string | null = null, unreadTimes = 0;
    const older = new Map<number, { at: number; rec: any }>(); // positions past the view's reach
    // Losing and expired tickets, from when they were first seen: their rent is asked back
    // together (114B) - with a key every pass; with a real wallet ten at a time, or once the
    // oldest has waited an hour.
    const losers = new Map<string, number>();
    let lastMintKnown: { value: number | null } | null = null;
    // Wins are minted one a pass, the oldest window's first (147A) - which also covers 120B's
    // one-at-a-time after a mint lost the race for its number (Z-11).
    // One tab per wallet mints and refunds (120M, O-11): the browser's lock between tabs. The
    // others still list your tickets; they only act if the first tab closes.
    let leader = false;
    const release = holdTab(`ziran-wins:${me.toBase58()}`, () => { leader = true; });
    (async () => {
      while (!stop) {
        try {
          // Your tickets are read (135B) when something of ours changed (a mint, a refund), when a
          // draw we sent tickets to has ended, and every 10 minutes - not after every send. Those
          // this browser sent, at their own addresses; others looked for at the first reading and
          // every 10 minutes (171A, 171B).
          if (finder && (finder.news || scanDue(ticketsDirty.current, scannedAt, Date.now(), sentTickets.current, chainNow()))) {
            ticketsDirty.current = false;
            // 168C: a reading the node refuses leaves the last good list in place - its refunds and
            // mints still go ahead - and is tried again on the next pass.
            const elsewhere = Date.now() - elsewhereAt > (finder.problem ? 60_000 : BACKSTOP_MS);
            try {
              mine = await limit(finder.read(elsewhere), "your tickets", 60_000);
              if (elsewhere) elsewhereAt = Date.now();
              scannedAt = Date.now();
              unread = null;
              unreadTimes = 0;
              sentTickets.current = stillPending(sentTickets.current, new Set(mine.map((t) => t.publicKey.toBase58())), chainNow());
            } catch (err) {
              // 171C: said on Mint if the next try fails too.
              if (++unreadTimes > 1) unread = problemOf(err);
              ticketsDirty.current = true;
            }
          }
          if (finder) setTicketsLooking(finder.looking);
          const v = viewRef.current;
          const missing = [...new Set(mine.map((t) => t.account.position as number))].filter((p) => !v?.snap?.draws.has(p) && !(older.get(p) && Date.now() - older.get(p)!.at < 30_000));
          if (missing.length) {
            // 168C: unread this pass, a ticket's draw is left undecided (never refunded on a guess).
            try {
              const got = await limit<any[]>(z.acct.drawRecord.fetchMultiple(missing.map((p) => z.addr.drawRecord(p))), "your tickets' draws");
              missing.forEach((p, i) => older.set(p, { at: Date.now(), rec: got[i] }));
            } catch { /* next pass */ }
          }
          const recOf = (p: number) => (v?.snap?.draws.has(p) ? v.snap.draws.get(p) : older.get(p)?.rec) ?? null;
          const list: MyTicket[] = [];
          let acted = false;
          const refunds: { publicKey: PublicKey; position: number; same: boolean; payer: PublicKey; lapsed: boolean }[] = []; // rent back to whoever paid (141B)
          const wins: { ticket: PublicKey; window: number; draw: number }[] = [];
          // 115B: the draws your waiting tickets are in, closed and their rolls captured by
          // this page if the chores haven't, after their turn.
          const steps = new Map<string, () => Promise<any>>();
          const slot = v?.snap?.slot ?? 0;
          // One NFT a wallet a window (147A, 147B): a win in a window the wallet has already
          // minted in - or before its latest mint - can't be minted; its rent comes back.
          // 168C: unread, the last one read stands; never read, wins are left alone this pass.
          if (mine.length) {
            try { lastMintKnown = { value: await limit(z.lastMintWindow(me), "your wallet's last mint") }; } catch { /* next pass */ }
          }
          const lastMint = lastMintKnown?.value ?? null;
          for (const t of mine) {
            // Its rent is back already, whatever a node a moment behind says (172C).
            if (!refundBook.current.open(t.publicKey.toBase58())) continue;
            const rec = recOf(t.account.position);
            const idx = t.account.draw.toNumber();
            const same = !!rec && rec.draw.toString() === t.account.draw.toString();
            // A record that has moved on to a later draw: this one's day is over (83H), and
            // its ticket can only be refunded.
            const won = !rec ? null : !same ? false : rec.rollCaptured ? isWinner(rec.roll, rec.tickets, rec.winners, t.account.number) : null;
            const lapsed = won === true && lastMintKnown !== null && !mayMintIn(lastMint, Math.floor(idx / DRAWS_PER_WINDOW));
            list.push({ key: t.publicKey.toBase58(), window: Math.floor(idx / DRAWS_PER_WINDOW), draw: idx % DRAWS_PER_WINDOW, number: t.account.number, of: same ? rec.tickets : null, slots: same ? rec.slots : null, state: !rec || !same ? "expired" : won === null ? "waiting" : lapsed ? "lapsed" : won ? "won" : "lost" });
            if (won === null && same && !rec.rollCaptured) {
              const dw = rec.window as number, dd = rec.drawInWindow as number;
              const dt = drawTimes(z.timing, dw, dd)!;
              if (chainNow() - dt.end >= STAKE_AFTER_SECS[patience(signer)]) {
                if (rec.closedSlot.toNumber() === 0) {
                  // A window's last draw closes only after the window does (85A).
                  const we = v?.entry(dw);
                  if (dd + 1 === DRAWS_PER_WINDOW && we && we.closedSlot === 0) steps.set(`close ${dw + 1}`, () => z.closeWindowIx(dw));
                  else steps.set(`close draw ${dw + 1}.${dd + 1}`, () => z.closeDrawIx(dw, dd));
                } else {
                  // Its roll's fixed slot is counted at its window's pace (148A).
                  const we = v?.entry(dw) ?? (await limit(z.entry(dw), "the draw's window"));
                  if (rollReady(slot, rec.openedSlot.toNumber(), rec.closedSlot.toNumber(), z.timing.windowSecs / DRAWS_PER_WINDOW, we.pace)) {
                    steps.set(`draw ${dw + 1}.${dd + 1}'s roll`, () => z.captureDrawRollIx(dw, dd));
                  }
                }
              }
            }
            if (won === true && !lapsed) {
              wins.push({ ticket: t.publicKey, window: rec.window, draw: rec.drawInWindow });
            } else if (won === false || lapsed) {
              const key = t.publicKey.toBase58();
              if (!losers.has(key)) losers.set(key, Date.now());
              refunds.push({ publicKey: t.publicKey, position: t.account.position, same, payer: (t.account.payer as PublicKey | undefined) ?? me, lapsed });
            }
          }
          // Sent since the last scan, numbered by the chain only when it's read (135B).
          list.push(...pendingTickets(sentTickets.current, new Set(mine.map((t) => t.publicKey.toBase58()))));
          if (steps.size && leader) void rescue([...steps].map(([name, ix]) => ({ name, ix })));
          // This pass's wins, minted together - one approval with a real wallet (114B). Any
          // refused because someone else minted in between are tried again next pass.
          if (wins.length && leader && asking.may("mint")) {
            // One win a pass, the oldest window's (147A): a wallet mints only in a later window
            // than its last, so a newer win landing first would leave an older one unmintable.
            const take = [...wins].sort((a, b) => a.window - b.window || a.draw - b.draw).slice(0, 1);
            try {
              const out = await limit(z.mintMany(signer, take, me), take.length === 1 ? "minting a win" : `minting ${take.length} wins`, sendLimit());
              const got = out.filter((o) => o.number !== null).map((o) => `#${o.number}`);
              if (got.length) { forgetHeld(); say(got.length === 1 ? `Your ticket won: NFT ${got[0]} minted` : `Your tickets won: NFTs ${got.join(", ")} minted`, "good"); }
              const why = out.find((o) => o.number === null && errorName(o.error) !== "WrongNumber");
              if (why) { asking.failed("mint"); say(`Minting a win - ${problemOf(why.error)}`, "bad"); }
              else asking.ok("mint");
            } catch (err) {
              asking.threw("mint", err);
              say(`Minting - ${problemOf(err)}`, "bad");
            }
            acted = true;
          }
          const book = refundBook.current;
          const byKey = signer.kind === "key";
          const oldest = Math.min(...refunds.map((r) => losers.get(r.publicKey.toBase58())!));
          if (refunds.length && leader && asking.may("refund") && (byKey || refunds.length >= WALLET_REFUND_BATCH || Date.now() - oldest >= WALLET_REFUND_WAIT_MS)) {
            const keyOf = (r: (typeof refunds)[number]) => r.publicKey.toBase58();
            // With a key, five to a transaction (172B); none that's on its way or back (172C).
            const groups = book.next(refunds, keyOf, byKey);
            const count = groups.reduce((n, g) => n + g.length, 0);
            if (count) {
              book.sent(groups.flat().map(keyOf));
              // Followed to its end even if this pass stops waiting for it, so nothing in it is
              // sent twice meanwhile.
              const sending = z.sendBatch(signer, groups.map((g) => ({ ixs: g.map((r) => z.closeTicketIx(r.publicKey, r.payer, r.position, me)) }))).then((results) => {
                let back = 0, gone = 0;
                let no: { n: number; error: unknown } | null = null;
                results.forEach((r, i) => {
                  const keys = groups[i].map(keyOf);
                  if (r.ok) { back += keys.length; book.done(keys); return; }
                  // One no longer there: it's back already. In a shared transaction, which one
                  // isn't known, so they go again one at a time.
                  if (keys.length === 1 && alreadyBack(r.error)) { gone++; book.done(keys); return; }
                  book.failed(keys);
                  if (!alreadyBack(r.error)) no = { n: (no?.n ?? 0) + keys.length, error: r.error };
                });
                if (back || gone) asking.ok("refund"); else asking.failed("refund");
                // 168B: a refusal is said, in the chain's words, not left silent.
                const refused = no as { n: number; error: unknown } | null;
                if (refused) say(`Refunding - ${refused.n} of ${count} refused: ${problemOf(refused.error)}`, "bad");
                const one = groups[0][0];
                if (back) say(back === 1 ? (one.lapsed ? "A win in a window this wallet had already minted in (one a window); its rent came back" : one.same ? "A ticket didn't win; its rent came back" : "An old ticket's rent came back") : `${back} tickets' rent came back`, "info");
              }, (err) => {
                for (const g of groups) book.failed(g.map(keyOf));
                asking.threw("refund", err);
                say(`Refunding - ${problemOf(err)}`, "bad");
              }).finally(() => { ticketsDirty.current = true; });
              // Taking its time isn't a failure: the next pass goes on with the rest.
              await limit(sending, `refunding ${count} ticket${count === 1 ? "" : "s"}`, sendLimit() ?? 60_000).catch(() => undefined);
              acted = true;
            }
          }
          if (!stop) setMyTickets(list.sort((a, b) => b.window * 6 + b.draw - (a.window * 6 + a.draw)));
          // A ticket waiting on its draw's roll: read at the busy pace until it's decided.
          v?.setWorking("wins", list.some((x) => x.state === "waiting"));
          if (acted) { ticketsDirty.current = true; refreshRef.current(); }
          setTicketTrouble(ticketTrouble({ unread, elsewhere: finder?.problem ?? null, otherTab: !leader && wins.length + refunds.length > 0 }));
        } catch { /* try again */ }
        await sleep(4000);
      }
    })();
    return () => { stop = true; release(); setTicketTrouble(null); setTicketsLooking(null); viewRef.current?.setWorking("wins", false); };
  }, [z, signer, say, rescue, asking, finder]);
  useEffect(() => { finder?.start(); return () => finder?.stop(); }, [finder]);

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
    <Ctx.Provider value={{ ticketLimit, setTicketLimit, drawTickets, ticketTrouble: ticketTroubleLine, ticketsLooking, mining, setMining, ticketing, setTicketing, cores, setCores, seatRate, ticketRate, seats, log, say, ticketsMade, keepAwake, setKeepAwake, awake, native, nativeOn, setNativeOn, nativeMissed, lookAgain, myTickets, unsent, sendNow, sendingNow, ticketsHeld, sendTicketsNow, sendingTicketsNow, ticketsSendBy, ticketsAwaiting, otherTicketTabs, otherTabs, heldCount, stuckSeats, signsWithWallet: signer?.kind === "wallet" }}>
      {children}
    </Ctx.Provider>
  );
}

export const maturationPct = (m: bigint) => Number((m * 1000n) / MATURATION_ONE) / 10;

/** A native miner's answer checked in a browser worker (120M, O-09): the browser's own best
 *  solution for that nonce, if it reaches `bits` - or null. */
function checkAnswer(worker: Worker, challenge: Uint8Array, bits: number, nonce: Uint8Array): Promise<Uint8Array | null> {
  if (nonce.length !== 8) return Promise.resolve(null);
  let n = 0n;
  for (let i = 7; i >= 0; i--) n = (n << 8n) | BigInt(nonce[i]);
  const id = -Math.floor(Math.random() * 1e9) - 1;
  return new Promise((resolve) => {
    const before = worker.onmessage;
    worker.onmessage = (ev) => {
      if (ev.data?.id !== id) return;
      worker.onmessage = before;
      resolve(ev.data.digest ? Uint8Array.from(ev.data.digest) : null);
    };
    worker.postMessage({ type: "check", id, challenge, bits, nonce: n.toString() });
  });
}
