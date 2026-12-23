// Which tickets' rent to ask back next (172B, 172C). A mining key's refunds go several to a
// transaction; one already on its way, or already back, isn't asked for again - on 2026-12-23 a
// pass of 20 took about 40 s, the page stopped waiting at 20, and sent the same ones again.

/** Refunds put in one transaction by a key: well under its size and compute limits (168A). */
export const REFUNDS_PER_TX = 5;
/** The most asked for in one pass, by a key; with a real wallet, one approval's worth. */
export const REFUNDS_A_PASS = 30;
export const WALLET_REFUNDS_A_PASS = 20;

/** The chain says the ticket is no longer there: its rent already went back. */
export const alreadyBack = (e: unknown): boolean => {
  let t = e as any;
  t = `${t?.message ?? ""} ${(t?.logs ?? t?.transactionLogs ?? []).join?.(" ") ?? ""} ${typeof t === "string" ? t : ""}`;
  return /AccountNotInitialized|"Custom":\s*3012\b|0xbc4\b/i.test(t);
};

export class RefundBook {
  private readonly sending = new Set<string>();
  private readonly back = new Set<string>();
  /** Those whose transaction was refused with others in it: asked for one at a time. */
  private readonly alone = new Set<string>();

  /** Whether a ticket still needs anything: not one whose rent is back (a node a moment
   *  behind may still show it). */
  open(key: string): boolean { return !this.back.has(key); }

  /** The next transactions' worth, by key: `byKey` several to a transaction. */
  next<T>(list: T[], keyOf: (x: T) => string, byKey: boolean): T[][] {
    const free = list.filter((x) => !this.sending.has(keyOf(x)) && !this.back.has(keyOf(x))).slice(0, byKey ? REFUNDS_A_PASS : WALLET_REFUNDS_A_PASS);
    if (!byKey) return free.map((x) => [x]);
    const out: T[][] = [];
    const together = free.filter((x) => !this.alone.has(keyOf(x)));
    for (let i = 0; i < together.length; i += REFUNDS_PER_TX) out.push(together.slice(i, i + REFUNDS_PER_TX));
    for (const x of free) if (this.alone.has(keyOf(x))) out.push([x]);
    return out;
  }
  sent(keys: string[]) { for (const k of keys) this.sending.add(k); }
  /** Gone through (or already back). */
  done(keys: string[]) { for (const k of keys) { this.sending.delete(k); this.alone.delete(k); this.back.add(k); } }
  /** Not gone through: free to be asked for again, alone if it shared a transaction. */
  failed(keys: string[]) { for (const k of keys) { this.sending.delete(k); if (keys.length > 1) this.alone.add(k); } }
}
