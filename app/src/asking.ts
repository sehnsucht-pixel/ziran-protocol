// When the site may ask a real wallet again (120B, O-02). Every kind of work that asks - a
// pass of seats, tickets, a mint, refunds, opening a window or draw, a chore for your stake -
// goes through one of these, by name:
// - after a failure, that work waits a minute before asking again, then two, four... up to ten;
// - a decline quiets every kind of work for a minute;
// - a success clears its own wait.
// A key held in the page (the play build's practice wallet) asks nobody, so it never waits.

export const FIRST_WAIT_MS = 60_000;
export const MOST_WAIT_MS = 10 * 60_000;
export const DECLINED_QUIET_MS = 60_000;

export class Asking {
  private until = new Map<string, number>();
  private fails = new Map<string, number>();
  private quiet = 0;

  constructor(private readonly wallet: boolean, private readonly now: () => number = () => Date.now()) {}

  /** Whether work `name` may ask the wallet now. */
  may(name: string): boolean {
    if (!this.wallet) return true;
    const t = this.now();
    return t >= this.quiet && t >= (this.until.get(name) ?? 0);
  }

  /** Work `name` failed (refused by the chain, or the wallet didn't sign): it waits longer each time. */
  failed(name: string) {
    if (!this.wallet) return;
    const n = (this.fails.get(name) ?? 0) + 1;
    this.fails.set(name, n);
    this.until.set(name, this.now() + Math.min(MOST_WAIT_MS, FIRST_WAIT_MS * 2 ** (n - 1)));
  }

  /** Work `name` went through: no wait. */
  ok(name: string) {
    this.fails.delete(name);
    this.until.delete(name);
  }

  /** The owner said no in their wallet: nothing is asked for a minute. */
  declined() {
    if (this.wallet) this.quiet = this.now() + DECLINED_QUIET_MS;
  }

  /** After a send that threw: a decline quiets everything, anything else counts as a failure. */
  threw(name: string, err: unknown) {
    if (isDeclined(err)) this.declined();
    else this.failed(name);
  }
}

/** A wallet's "no", as the site's signer words it (realwallet.ts). */
export const isDeclined = (err: unknown): boolean => /declined/i.test(String((err as Error)?.message ?? err));
