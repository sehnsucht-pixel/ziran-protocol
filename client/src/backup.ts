// The helper's way round a node that stops answering (169C): out of credits, down, or
// unreachable. On 2026-12-21 the dev's node ran out, and with no other helper about, four
// windows were never opened. While the helper's own node gives no reading, a second runner
// does the opens, closes and rolls - nothing else - through the chain's public node, and
// steps aside as soon as the own node answers again.

/** No reading from the own node for this long counts as not answering: longer than its slowest
 *  pace (a minute, in a hidden tab) and the time an answer takes. */
export const STALE_MS = 90_000;
/** How often that's checked; two checks in a row must say so, as a computer just woken from
 *  sleep has an old reading and a node that's fine. */
export const CHECK_MS = 15_000;

/** `off`: the own node answers. `starting`: it doesn't, and the public node hasn't answered yet
 *  (or has stopped). `on`: chores are going through the public node. */
export type BackupState = "off" | "starting" | "on";

/** The second runner, once made: when it last had a reading (ms), and how to end it. */
export interface BackupRun { lastReading: () => number | null; stop: () => void }

export class ChoreBackup {
  state: BackupState = "off";
  private run: BackupRun | null = null;
  private making = false;
  private stale = 0;
  private ended = false;
  /** When this started watching: an own node that has never answered is counted from here. */
  private readonly since: number;

  constructor(
    /** When the own node last gave a reading (ms), or null if it hasn't. */
    private readonly lastGood: () => number | null,
    private readonly make: () => Promise<BackupRun>,
    private readonly onState: (s: BackupState) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {
    this.since = now();
  }

  private set(s: BackupState) {
    if (s === this.state) return;
    this.state = s;
    this.onState(s);
  }
  private answering(last: number | null): boolean {
    return this.now() - (last ?? this.since) < STALE_MS;
  }

  /** One check, every `CHECK_MS`. */
  async check(): Promise<void> {
    if (this.ended) return;
    if (this.answering(this.lastGood())) {
      this.stale = 0;
      this.run?.stop();
      this.run = null;
      this.set("off");
      return;
    }
    if (++this.stale < 2) return;
    if (!this.run && !this.making) {
      this.set("starting");
      this.making = true;
      try {
        const run = await this.make();
        // The own node may have come back, or the helper been switched off, meanwhile.
        if (this.ended || this.stale === 0) run.stop();
        else this.run = run;
      } catch { /* the public node didn't answer either: the next check tries again */ } finally {
        this.making = false;
      }
    }
    if (!this.run || this.ended) return;
    const last = this.run.lastReading();
    this.set(last !== null && this.now() - last < STALE_MS ? "on" : "starting");
  }

  /** The helper is switched off, or the page is closing. */
  end() {
    this.ended = true;
    this.run?.stop();
    this.run = null;
    this.set("off");
  }
}
