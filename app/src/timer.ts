// Waiting and time limits that keep working in a hidden tab (92B, 92C). The waiting itself
// happens in a worker (workers/clock.ts); if a browser won't start one, plain timers are
// used instead (slower in a hidden tab, but still correct).

type Wake = () => void;
let clock: Worker | null | undefined;
const waiting = new Map<number, Wake>();
let nextId = 1;

let makeClock: (() => Worker) | null = null;
/** Called once at start-up (main.tsx) with the clock worker; kept out of this file so the
 *  checks can run it in Node, which has no workers (tests/app-timer.ts). */
export function setClockWorker(make: () => Worker) { makeClock = make; }

function worker(): Worker | null {
  if (clock !== undefined) return clock;
  if (!makeClock) return null; // not set yet: plain timers this once, the worker next time
  try {
    clock = makeClock();
    clock.onmessage = (ev) => {
      const wake = waiting.get(ev.data as number);
      if (wake) { waiting.delete(ev.data as number); wake(); }
    };
    clock.onerror = () => { clock = null; };
  } catch {
    clock = null;
  }
  return clock;
}

/** Run `fn` after `ms`; returns a function that cancels it. */
export function after(ms: number, fn: Wake): () => void {
  const wk = worker();
  if (!wk) {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  }
  const id = nextId++;
  waiting.set(id, fn);
  wk.postMessage({ id, ms });
  return () => {
    if (waiting.delete(id)) wk.postMessage({ id, cancel: true });
  };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => { after(ms, r); });

/** How long any one call to the chain may take before it's given up on (92C). */
export const CALL_LIMIT_MS = 20_000;

/** A call to the chain that didn't answer in time. */
export class NoAnswer extends Error {
  constructor(public what: string, ms: number) {
    super(`the chain didn't answer in ${Math.round(ms / 1000)}s (${what})`);
    this.name = "NoAnswer";
  }
}

/** `p`, or a NoAnswer error after `ms`. The call itself isn't cancelled; if it lands
 *  later, the next pass sees its result on the chain. */
export function limit<T>(p: Promise<T>, what: string, ms = CALL_LIMIT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const cancel = after(ms, () => { if (!done) { done = true; reject(new NoAnswer(what, ms)); } });
    p.then(
      (v) => { if (!done) { done = true; cancel(); resolve(v); } },
      (e) => { if (!done) { done = true; cancel(); reject(e); } },
    );
  });
}

/** No progress for this long and the work is restarted (92D): one draw (a sixth of a
 *  window), kept between 1½ and 5 minutes - production's draws are 30 minutes, too long to
 *  sit stalled, and the play build's 1 minute too short to tell a slow chain from a stall. */
export function stallSeconds(windowSecs: number): number {
  return Math.min(300, Math.max(90, windowSecs / 6));
}
