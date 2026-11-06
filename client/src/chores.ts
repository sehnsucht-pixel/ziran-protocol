// The chores (77M, 85A-85B, 83D, 102A): open each window and each draw with NFT slots as it
// starts, close windows and draws as they end, and capture their rolls. Anyone can run them; the site will, and
// any miner's software can. Wrong is impossible, only late - every step is checked by
// the program, and a step someone else already did is simply refused.
import { Keypair } from "@solana/web3.js";
import { DRAWS_PER_WINDOW } from "./constants";
import { errorName } from "./errors";
import { clockAt, drawIndex, drawTimes, windowEnd, windowStart } from "./schedule";
import { Ziran } from "./ziran";

/** Refusals that only mean someone else got there first, or it isn't time yet. */
const HARMLESS = new Set([
  "WindowAlreadyOpen",
  "DrawAlreadyOpen",
  "DrawOver",
  "DrawNotStarted",
  "WindowAlreadyClosed",
  "DrawAlreadyClosed",
  "RollAlreadyCaptured",
  "RollNotYet",
  "WindowNotStarted",
  "WindowNotOver",
  "DrawNotOver",
  "WindowNotClosed",
  "WrongDraw",
  "NftBurned",
  "SeatStillOpen",
]);

export class ChoreRunner {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  /** Every step taken, for tests and logs. */
  readonly done: string[] = [];

  constructor(readonly z: Ziran, readonly payer: Keypair, readonly log: (s: string) => void = () => {}) {}

  private async step(name: string, ix: Promise<any>) {
    try {
      await this.z.send([ix], [this.payer]);
      this.done.push(name);
      this.log(name);
    } catch (e) {
      const n = errorName(e);
      if (!HARMLESS.has(n)) this.log(`${name}: ${n}`);
    }
  }

  private passes = 0;

  /** Count wallet burns (106D) - every 15th pass; nothing read past one account when there are none. */
  private async countBurns() {
    if (this.passes++ % 15 !== 0) return;
    for (const n of await this.z.uncountedBurns()) await this.step(`count burn #${n}`, this.z.recordBurnIx(this.payer.publicKey, n));
  }

  /** One pass over the windows near now. */
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const t = this.z.timing;
      const now = await this.z.chainTime();
      const c = clockAt(t, now);
      if (c.kind === "countdown") return;
      const current = c.kind === "window" ? c.window : c.kind === "meditation" ? c.next - 1 : 5_287;
      for (let w = Math.max(t.first, current - 2); w <= current; w++) {
        const e = await this.z.entry(w);
        const start = windowStart(t, w)!;
        const end = windowEnd(t, w)!;
        if (e.openedSlot === 0 && now >= start && now < end) await this.step(`open ${w}`, this.z.openWindowIx(w));
        if (now >= end && e.closedSlot === 0) await this.step(`close ${w}`, this.z.closeWindowIx(w));
        else if (e.closedSlot !== 0 && !e.rollCaptured) await this.step(`roll ${w}`, this.z.captureWindowRollIx(w));
        for (let d = 0; d < DRAWS_PER_WINDOW; d++) {
          const dt = drawTimes(t, w, d)!;
          // A running draw with slots, once its window is open (102A).
          if (now >= dt.start && now < dt.end && this.z.slotsIn(w, d) > 0 && e.openedSlot !== 0 && !(await this.z.openDraw(w, d))) {
            await this.step(`open draw ${w}.${d}`, this.z.openDrawIx(this.payer.publicKey, w, d));
          }
          if (now < dt.end) continue;
          const rec = await this.z.drawRecord(w, d);
          if (!rec || !rec.inUse || rec.draw.toNumber() !== drawIndex(w, d)) continue;
          if (rec.closedSlot.toNumber() === 0) await this.step(`close draw ${w}.${d}`, this.z.closeDrawIx(w, d));
          else if (!rec.rollCaptured) await this.step(`roll draw ${w}.${d}`, this.z.captureDrawRollIx(w, d));
        }
      }
      await this.countBurns();
    } finally {
      this.busy = false;
    }
  }

  start(everyMs = 2_000) {
    this.timer = setInterval(() => this.tick().catch((e) => this.log(`tick: ${errorName(e)}`)), everyMs);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
