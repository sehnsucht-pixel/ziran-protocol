// Another tab of this browser mining the same wallet (117H). Tabs on one machine share its
// cores, so a second one adds nothing and can work the same seats. Each mining tab says so
// every few seconds over the browser's own channel between tabs - nothing goes to the chain.

const CHANNEL = "ziran.mining";
export const SAY_EVERY_MS = 4_000;
/** A tab not heard from this long has stopped. */
export const HEARD_WITHIN_MS = 10_000;

type Msg = { tab: string; wallet: string; at: number; bye?: boolean };

export class TabWatch {
  readonly tab = Math.random().toString(36).slice(2);
  private ch: BroadcastChannel | null = null;
  private heard = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;

  /** `channel`: what the tabs are doing - mining (117H) by default, or making tickets (130E). */
  constructor(private wallet: string, private onChange: (others: number) => void, make?: () => BroadcastChannel, channel = CHANNEL) {
    try {
      this.ch = make ? make() : new BroadcastChannel(channel);
    } catch {
      this.ch = null; // an old browser: no warning, nothing else changes
      return;
    }
    this.ch.onmessage = (ev: MessageEvent) => {
      const m = ev.data as Msg;
      if (!m || m.tab === this.tab || m.wallet !== this.wallet) return;
      if (m.bye) this.heard.delete(m.tab);
      else {
        // A tab heard for the first time is answered at once, so it knows about this one too.
        const fresh = !this.heard.has(m.tab);
        this.heard.set(m.tab, Date.now());
        if (fresh) this.say();
      }
      this.onChange(this.others());
    };
    this.say();
    this.timer = setInterval(() => { this.say(); this.onChange(this.others()); }, SAY_EVERY_MS);
  }

  private say(bye = false) {
    try { this.ch?.postMessage({ tab: this.tab, wallet: this.wallet, at: Date.now(), bye } satisfies Msg); } catch { /* closed */ }
  }

  /** Other tabs mining this wallet, heard from lately. */
  others(now = Date.now()): number {
    let n = 0;
    for (const [t, at] of this.heard) {
      if (now - at <= HEARD_WITHIN_MS) n++;
      else this.heard.delete(t);
    }
    return n;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.say(true);
    try { this.ch?.close(); } catch { /* closed */ }
    this.ch = null;
  }
}
