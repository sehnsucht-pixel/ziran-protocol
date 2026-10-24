// How a keeper turns the SOL the treasury lends it into USDC, in the middle of the
// conversion transaction (decisions 13Q, 13R, 20F).
//
// The treasury's conversion is one transaction:   borrow the SOL  ->  [ swap it ]  ->
// hand back at least 99% of its value in USDC. Only the middle differs from chain to chain,
// so it is one small step with a route behind it:
//   - on a practice chain or devnet: the practice exchange (ziran-practice-exchange), which
//     sells stand-in USDC for SOL at Pyth's price less 0.30%. Built and tested.
//   - on mainnet: Jupiter. NOT BUILT (13R: before mainnet, proven on the mainnet-copy
//     run). Until then a keeper on mainnet leaves conversions alone, and says so.
// A keeper holds no USDC of its own for this on any chain.

import * as anchor from "@coral-xyz/anchor";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { Programs, TOKEN_PROGRAM_ID, pdas } from "./chain";
import { PUBLIC_CLUSTERS } from "./relay";

/** Pyth's sponsored SOL/USD price account. */
export const PYTH_SOL_USD = new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");

export interface Route {
  name: string;
  /** The instructions that turn `lamports` of wrapped SOL in `mySol` into USDC in `myUsdc`. */
  swap(me: PublicKey, lamports: bigint, mySol: PublicKey, myUsdc: PublicKey): Promise<TransactionInstruction[]>;
}

/** What the chain offers. `exchangeUsdc`: the practice exchange's stand-in USDC mint if
 *  the exchange is set up on this chain, else null. */
export interface RouteFacts { genesisHash: string; treasuryUsdc: string; exchangeUsdc: string | null }

/** Which route a keeper takes for a treasury conversion - or why it takes none. Plain
 *  rules, no chain: tests/route.ts. */
export function chooseRoute(f: RouteFacts): { route: "practice-exchange" } | { none: string } {
  const cluster = (PUBLIC_CLUSTERS as Record<string, string>)[f.genesisHash];
  if (cluster === "mainnet") return { none: "on mainnet a conversion goes through Jupiter, and that route isn't built yet (13R) - conversions are left alone" };
  if (!f.exchangeUsdc) return { none: "this chain has no practice exchange set up, and its keepers hold no USDC of their own - conversions are left alone" };
  if (f.exchangeUsdc !== f.treasuryUsdc) return { none: `the practice exchange sells a different stand-in USDC (${f.exchangeUsdc}) than this treasury takes (${f.treasuryUsdc}) - conversions are left alone` };
  return { route: "practice-exchange" };
}

/** The route for this chain, read from the chain. */
export async function routeOn(p: Programs, genesisHash: string, treasuryUsdc: PublicKey): Promise<Route | { none: string }> {
  const a = pdas(p);
  let exchange: any = null;
  try { exchange = await p.exchange.account.exchange.fetchNullable(a.exchange); } catch { /* not this chain's */ }
  const choice = chooseRoute({ genesisHash, treasuryUsdc: treasuryUsdc.toBase58(), exchangeUsdc: exchange ? exchange.usdcMint.toBase58() : null });
  if ("none" in choice) return choice;
  return {
    name: "the practice exchange",
    swap: async (me, lamports, mySol, myUsdc) => [
      await p.exchange.methods.swap(new anchor.BN(lamports.toString())).accounts({
        user: me, exchange: a.exchange, usdcMint: exchange.usdcMint, solVault: exchange.solVault,
        userSol: mySol, userUsdc: myUsdc, pythSolUsd: PYTH_SOL_USD, tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction(),
    ],
  };
}
