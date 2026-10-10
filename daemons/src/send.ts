// Sending a transaction and making sure it lands (27A, dev 2026-10-09).
//
// The usual way (web3.js and Anchor) sends a transaction once and then waits for the
// node to push word back over a websocket that it landed. Two ways that goes wrong,
// both seen on the tower's quick-scenario run: the node is busy and drops the packet
// (nobody sends it again), or the push channel dies quietly and every later transaction
// "times out" whether it landed or not. One keeper then spends 30 seconds per chore,
// falls behind, and its votes arrive after the windows close.
//
// Here instead: the transaction is sent (with the node's simulation first, so a refusal
// still comes back at once with its reason), then this asks the node directly every
// ~1.5 seconds whether it landed, and sends the very same signed bytes again every ~3
// seconds until it lands or its blockhash runs out (about a minute). Sending the same
// signed transaction again can't make it land twice: the chain takes one signature once.
// No websocket is used at all.
//
// `sendStats` counts, for this process, what landed and what never did - and how many in
// a row never did, which is what the daemons' watchdog alert reads (27B).

import * as anchor from "@coral-xyz/anchor";
import { Connection, SendTransactionError, Signer, Transaction, TransactionSignature } from "@solana/web3.js";

/** How often the node is asked, how often the same bytes go again, when the block height
 *  starts being checked, and a hard stop whatever the node says. Tests shorten them. */
export const sendTiming = { pollMs: 1500, resendMs: 3000, heightCheckAfterMs: 20_000, giveUpMs: 120_000 };

/** What this process's transactions did since it started. */
export const sendStats = { landed: 0, failedOnChain: 0, neverLanded: 0, neverLandedInARow: 0, resends: 0 };

/** A transaction that was sent and resent but never landed before its blockhash ran out. */
export class NeverLanded extends Error {
  constructor(readonly signature: string, resends: number) {
    super(`never landed: sent ${resends + 1} time(s) until its blockhash ran out (${signature})`);
  }
}

/** The wording errorCode() (chain.ts) recognises as "passed simulation, then failed when it ran". */
export const FAILED_WHEN_RAN = "failed after passing simulation";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends signed `raw` bytes and returns once the chain has them at "confirmed". Throws the
 * node's simulation error at once on a refusal, a SendTransactionError carrying the logs
 * if it landed and failed, or NeverLanded.
 */
export async function sendRawUntilLanded(
  conn: Connection,
  raw: Buffer | Uint8Array,
  lastValidBlockHeight: number,
  opts: { skipPreflight?: boolean } = {}
): Promise<TransactionSignature> {
  const started = Date.now();
  const sig = await conn.sendRawTransaction(raw, { skipPreflight: !!opts.skipPreflight, preflightCommitment: "confirmed" });
  let lastSent = Date.now();
  let resends = 0;
  for (;;) {
    await sleep(sendTiming.pollMs);
    let status: any = null;
    try {
      status = (await conn.getSignatureStatuses([sig])).value[0];
    } catch {
      /* a passing hiccup at the node: ask again next time */
    }
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
      sendStats.neverLandedInARow = 0;
      if (!status.err) {
        sendStats.landed++;
        return sig;
      }
      sendStats.failedOnChain++;
      let logs: string[] | undefined;
      try {
        logs = (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))?.meta?.logMessages ?? undefined;
      } catch { /* the reason without its logs, then */ }
      throw new SendTransactionError({ action: "send", signature: sig, transactionMessage: `${FAILED_WHEN_RAN}: ${JSON.stringify(status.err)}`, logs });
    }
    const waited = Date.now() - started;
    let expired = waited > sendTiming.giveUpMs;
    if (!expired && !status && waited > sendTiming.heightCheckAfterMs) {
      try {
        expired = (await conn.getBlockHeight("confirmed")) > lastValidBlockHeight;
      } catch { /* ask again next time */ }
    }
    if (expired) {
      // One last look: it may have landed just as the blockhash ran out.
      try {
        const last = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0];
        if (last && !last.err && (last.confirmationStatus === "confirmed" || last.confirmationStatus === "finalized")) {
          sendStats.neverLandedInARow = 0;
          sendStats.landed++;
          return sig;
        }
      } catch { /* treated as not landed */ }
      sendStats.neverLanded++;
      sendStats.neverLandedInARow++;
      throw new NeverLanded(sig, resends);
    }
    if (!status && Date.now() - lastSent >= sendTiming.resendMs) {
      try {
        await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 });
        resends++;
        sendStats.resends++;
      } catch { /* the next resend may get through */ }
      lastSent = Date.now();
    }
  }
}

/** Signs a legacy transaction with a fresh blockhash and sends it until it lands. The
 *  first signer pays the fee unless the transaction names a fee payer already. */
export async function sendTx(conn: Connection, tx: Transaction, signers: Signer[], opts: { skipPreflight?: boolean } = {}): Promise<TransactionSignature> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer ??= signers[0].publicKey;
  tx.sign(...signers);
  return sendRawUntilLanded(conn, tx.serialize(), lastValidBlockHeight, opts);
}

/** web3.js's sendAndConfirmTransaction, the same call, landing as above. */
export function sendAndConfirmTransaction(conn: Connection, tx: Transaction, signers: Signer[], opts?: { skipPreflight?: boolean; commitment?: string }): Promise<TransactionSignature> {
  return sendTx(conn, tx, signers, { skipPreflight: opts?.skipPreflight });
}

/**
 * Anchor's provider with its sending replaced: every `.rpc()` and `provider.sendAndConfirm`
 * the daemons make goes through sendRawUntilLanded. Versioned transactions (none in the
 * daemons) keep Anchor's own way.
 */
export class SteadyProvider extends anchor.AnchorProvider {
  async sendAndConfirm(tx: any, signers?: Signer[], opts?: any): Promise<TransactionSignature> {
    if (!(tx instanceof Transaction)) return super.sendAndConfirm(tx, signers, opts);
    const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash("confirmed");
    tx.feePayer ??= this.wallet.publicKey;
    tx.recentBlockhash = blockhash;
    for (const s of signers ?? []) tx.partialSign(s);
    const signed = await this.wallet.signTransaction(tx);
    return sendRawUntilLanded(this.connection, signed.serialize(), lastValidBlockHeight, { skipPreflight: opts?.skipPreflight ?? this.opts.skipPreflight });
  }
}

/** 27B: this many transactions in a row that never landed raise one alert. */
export const NEVER_LANDED_ALERT_AFTER = 5;

/**
 * The watchdog (27B): says "lost" once when transactions stop landing (5 in a row sent and
 * resent until their blockhash ran out) and "back" once when one lands again. There is no
 * connection to rebuild - nothing here keeps one open (27A) - so what helps is a person
 * knowing: the node may be dropping this operator's transactions, or be down.
 */
export class LandingWatch {
  private down = false;
  constructor(private readonly stats: { neverLandedInARow: number } = sendStats) {}
  check(): "lost" | "back" | null {
    if (!this.down && this.stats.neverLandedInARow >= NEVER_LANDED_ALERT_AFTER) {
      this.down = true;
      return "lost";
    }
    if (this.down && this.stats.neverLandedInARow === 0) {
      this.down = false;
      return "back";
    }
    return null;
  }
}
