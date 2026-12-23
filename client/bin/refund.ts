// Refunds a wallet's finished tickets (168A), whoever's site would normally do it:
//   npx ts-node -P client/tsconfig.json client/bin/refund.ts <rpc-url> <keypair.json> <program-id> <wallet> [--go]
//
// Anyone may close a ticket that can no longer mint - an expired one, a loser once its roll
// is in, a win its wallet can no longer mint - and its rent always goes back to whoever paid
// it (the wallet or its mining key), never to whoever closes it. So the chore key can do it,
// paying only the small fees. Without --go it lists what it would refund and tries the first
// one as a free simulation; with --go it sends them, five a transaction, and prints each
// refusal in the chain's own words. It finds the tickets with a program-wide search, so it
// needs a node that does those (Helius does; 171E).
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import { Ziran, closable, retryOnLimit, ticketFate, type TicketFate } from "../src";
import { keyRefusal, upgradeKey } from "./chores";

/** Closes put in one transaction: well under its size and compute limits. */
export const CLOSES_PER_TX = 5;
const GAP_MS = 600;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The program's IDL: the local build's, or the one kept with the mainnet deploy. */
export function idlPath(exists: (p: string) => boolean = fs.existsSync): string {
  for (const p of ["target/idl/ziran.json", "deploy/mainnet/ziran.json"]) if (exists(p)) return p;
  throw new Error("no IDL found (target/idl/ziran.json or deploy/mainnet/ziran.json) - run this from the repo's top folder");
}

/** A chain error in as few words as it gives: its program logs' last lines, or its message. */
export function chainWords(e: any): string {
  const logs: string[] = e?.logs ?? e?.transactionLogs ?? [];
  const said = logs.filter((l) => /Error|failed|AnchorError/i.test(l)).slice(-2).join(" | ");
  return (said || String(e?.message ?? e)).slice(0, 300);
}

async function main() {
  const args = process.argv.slice(2);
  const go = args.includes("--go");
  const [url, keyPath, id, who] = args.filter((a) => a !== "--go");
  if (!url || !keyPath || !id || !who) {
    console.error("usage: refund.ts <rpc-url> <keypair.json> <program-id> <wallet> [--go]");
    process.exit(2);
  }
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
  const conn = new Connection(url, "confirmed");
  const programId = new PublicKey(id);
  const why = keyRefusal(keyPath, payer.publicKey, await upgradeKey(conn, programId));
  if (why) {
    console.error(`Not refunding with ${keyPath}: ${why}.`);
    process.exit(2);
  }
  const wallet = new PublicKey(who);
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(payer), { commitment: "confirmed" });
  const idl = JSON.parse(fs.readFileSync(idlPath(), "utf8"));
  idl.address = programId.toBase58();
  const z = await new Ziran(new anchor.Program(idl, provider)).load();

  const mine: any[] = await retryOnLimit<any[]>(() => z.acct.ticket.all([{ memcmp: { offset: 8, bytes: wallet.toBase58() } }]));
  const positions: number[] = [...new Set(mine.map((t: any) => t.account.position as number))];
  const recs = new Map<number, any>();
  for (let i = 0; i < positions.length; i += 10) {
    const part = positions.slice(i, i + 10);
    const got: any[] = await retryOnLimit<any[]>(() => z.acct.drawRecord.fetchMultiple(part.map((p) => z.addr.drawRecord(p))));
    part.forEach((p, j) => recs.set(p, got[j]));
  }
  const lastMint = await retryOnLimit(() => z.lastMintWindow(wallet));
  const counts: Record<TicketFate, number> = { expired: 0, lost: 0, lapsed: 0, won: 0, waiting: 0, unknown: 0 };
  const todo: { publicKey: PublicKey; payer: PublicKey; position: number; lamports?: number }[] = [];
  for (const t of mine as any[]) {
    const fate = ticketFate(t, recs.get(t.account.position) ?? null, lastMint);
    counts[fate]++;
    if (closable(fate)) todo.push({ publicKey: t.publicKey, payer: t.account.payer ?? wallet, position: t.account.position });
  }
  const rentEach = await conn.getMinimumBalanceForRentExemption((z.program.account as any).ticket.size);
  const byPayer = new Map<string, number>();
  for (const t of todo) byPayer.set(t.payer.toBase58(), (byPayer.get(t.payer.toBase58()) ?? 0) + 1);
  console.log(`${wallet.toBase58()}: ${mine.length} open tickets - ${counts.expired} expired, ${counts.lost} lost, ${counts.lapsed} lapsed wins (refundable); ${counts.won} wins to mint, ${counts.waiting} waiting on a roll, ${counts.unknown} unread.`);
  for (const [p, n] of byPayer) console.log(`  ${n} paid by ${p}: about ${((n * rentEach) / 1e9).toFixed(4)} SOL back to it`);
  if (!todo.length) return;

  const txFor = (part: typeof todo) => Promise.all(part.map((t) => z.closeTicketIx(t.publicKey, t.payer, t.position, wallet)));
  if (!go) {
    const tx = new Transaction().add(...(await txFor(todo.slice(0, 1))));
    // Paid, for the trial only, as if by the ticket's own payer (an account that exists), so a
    // chore key not yet funded doesn't stand in the way of seeing whether a refund works.
    tx.feePayer = todo[0].payer;
    tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    const sim = await conn.simulateTransaction(tx);
    console.log(sim.value.err ? `A trial refund (simulated, nothing sent) was refused: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).slice(-3).join(" | ")}` : "A trial refund (simulated, nothing sent) went through.");
    console.log(`Run again with --go to send them: ${Math.ceil(todo.length / CLOSES_PER_TX)} transactions, about ${((Math.ceil(todo.length / CLOSES_PER_TX) * 5_200) / 1e9).toFixed(5)} SOL of fees from ${payer.publicKey.toBase58()}.`);
    return;
  }
  let back = 0, refused = 0;
  for (let i = 0; i < todo.length; i += CLOSES_PER_TX) {
    const part = todo.slice(i, i + CLOSES_PER_TX);
    try {
      await retryOnLimit(async () => z.sendAs(payer, await txFor(part)));
      back += part.length;
      console.log(`${back} of ${todo.length} refunded`);
    } catch (e) {
      refused += part.length;
      console.log(`tickets ${i + 1}-${i + part.length} refused: ${chainWords(e)}`);
    }
    await sleep(GAP_MS);
  }
  console.log(`Done: ${back} refunded, ${refused} refused.`);
}
if (require.main === module) main().catch((e) => { console.error(chainWords(e)); process.exit(1); });
