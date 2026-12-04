// A wallet's own history (103A-103C): read from the transactions it signed or that touched
// it, keeping the ones that called the program, and added up. Nothing is stored on chain
// for this; a site keeps the result (`WalletHistory`, plain JSON) and asks only for newer
// transactions the next time (`since`).
import { BorshCoder, EventParser } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import type { Ziran } from "./ziran";
import { type Pace, eachTransactionPage, retryOnLimit } from "./pacing";

export interface WalletHistory {
  wallet: string;
  /** The newest transaction counted; the next read starts after it. */
  newest?: string;
  /** Only the newest transactions were read (120E): older ones weren't counted. */
  capped?: boolean;
  /** Transactions counted that called the program (failed ones included, for their fees). */
  transactions: number;
  tickets: number;
  /** Draws it entered, as "window.draw" -> its tickets there. */
  draws: Record<string, number>;
  /** NFT numbers it minted. */
  minted: number[];
  proofs: number;
  seats: number;
  /** Proofs counted in its paid seats; with `seats`, how full they were. */
  seatProofs: number;
  hashWins: number;
  lotteries: number;
  /** ZIRAN paid to it, in base units, as decimal text (JSON has no bigint). */
  paid: string;
  /** Window -> ZIRAN paid for its seats there, base units as decimal text. */
  perWindow: Record<string, string>;
  /** Lamports: fees it paid, rent it put down, rent that came back. */
  fees: number;
  rentPaid: number;
  rentBack: number;
  /** When its first and last counted transactions were, unix seconds. */
  first?: number;
  last?: number;
}

export function emptyHistory(wallet: PublicKey): WalletHistory {
  return {
    wallet: wallet.toBase58(), transactions: 0, tickets: 0, draws: {}, minted: [], proofs: 0, seats: 0, seatProofs: 0,
    hashWins: 0, lotteries: 0, paid: "0", perWindow: {}, fees: 0, rentPaid: 0, rentBack: 0,
  };
}

/** Adds the wallet's transactions newer than `since.newest` to `since` (or to a fresh history),
 *  oldest first, at the node's pace (165A-165B). `onProgress` hears how many are done; `onPage`
 *  gets the history so far after each page (165C), so a read that fails partway can carry on
 *  from there rather than start over. */
export async function walletHistory(
  z: Ziran,
  wallet: PublicKey,
  since?: WalletHistory,
  opts: Pace & { onProgress?: (done: number) => void; onPage?: (h: WalletHistory) => void; max?: number } = {},
): Promise<WalletHistory> {
  const h: WalletHistory = since && since.wallet === wallet.toBase58() ? structuredClone(since) : emptyHistory(wallet);
  // Newest first from the node, down to the newest one already counted.
  const sigs: { signature: string; blockTime?: number | null }[] = [];
  let before: string | undefined;
  for (;;) {
    const batch = await retryOnLimit(() => z.conn.getSignaturesForAddress(wallet, { before, until: h.newest, limit: 1000 }, "confirmed"), opts);
    sigs.push(...batch);
    // 120E (O-05): a cap reads only the newest transactions - the rest stay unread, said so.
    if (opts.max !== undefined && sigs.length >= opts.max) {
      if (batch.length === 1000 || sigs.length > opts.max) h.capped = true;
      sigs.length = Math.min(sigs.length, opts.max);
      break;
    }
    if (batch.length < 1000) break;
    before = batch[batch.length - 1].signature;
  }
  sigs.reverse();
  const parser = new EventParser(z.program.programId, new BorshCoder(z.program.idl));
  const me = wallet.toBase58();
  const program = z.program.programId.toBase58();
  let paid = BigInt(h.paid);
  let done = 0;
  const all = sigs.map((s) => s.signature);
  await eachTransactionPage(z.conn, all, (txs, offset) => {
    const chunk = sigs.slice(offset, offset + txs.length);
    for (let j = 0; j < chunk.length; j++) {
      const tx = txs[j];
      h.newest = chunk[j].signature;
      if (!tx?.meta) continue;
      const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses }).staticAccountKeys.map((k) => k.toBase58());
      if (!keys.includes(program)) continue; // not the program's: airdrops, transfers, NFT sales
      h.transactions++;
      const at = tx.blockTime ?? undefined;
      if (at !== undefined) {
        h.first = h.first ?? at;
        h.last = at;
      }
      const mine = keys.indexOf(me);
      const payer = keys[0] === me;
      if (payer) h.fees += tx.meta.fee;
      if (tx.meta.err) continue;
      // Its SOL apart from the fee: what went into rent, and what came back.
      if (mine >= 0) {
        const delta = tx.meta.postBalances[mine] - tx.meta.preBalances[mine] + (payer ? tx.meta.fee : 0);
        if (delta < 0) h.rentPaid += -delta;
        else h.rentBack += delta;
      }
      const logs = tx.meta.logMessages ?? [];
      for (const ev of parser.parseLogs(logs)) {
        const d: any = ev.data;
        const name = ev.name.charAt(0).toUpperCase() + ev.name.slice(1);
        if (name === "TicketEntered" && d.wallet.toBase58() === me) {
          h.tickets++;
          const key = `${d.window}.${d.draw}`;
          h.draws[key] = (h.draws[key] ?? 0) + 1;
        } else if (name === "ProofsSubmitted" && d.holder.toBase58() === me) {
          h.proofs += Number(d.added);
        } else if (name === "SeatSettled" && d.holder.toBase58() === me) {
          const p = BigInt(d.paid.toString());
          h.seats++;
          h.seatProofs += Number(d.proofs);
          h.hashWins += Number(d.matches);
          if (d.lottery) h.lotteries++;
          paid += p;
          h.perWindow[String(d.window)] = (BigInt(h.perWindow[String(d.window)] ?? "0") + p).toString();
        }
      }
      // A mint has no event; its log line names the number, and only the winner can send it.
      if (payer) {
        for (const l of logs) {
          const m = /^Program log: NFT #(\d+) minted/.exec(l);
          if (m) h.minted.push(Number(m[1]));
        }
      }
    }
    done += chunk.length;
    h.paid = paid.toString();
    opts.onPage?.(structuredClone(h));
    opts.onProgress?.(done);
  }, opts);
  h.paid = paid.toString();
  return h;
}
