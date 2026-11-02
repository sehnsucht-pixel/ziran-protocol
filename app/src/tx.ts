// The transactions the app builds (step 6b-ii-a). The browser builds each one itself, from
// the programs' addresses, and a wallet signs it: the practice wallet's key today
// (wallet.ts), a real wallet on devnet and mainnet later - the same transaction either way.
//
// Nothing here touches the page or the network, so tests/relay.ts builds the same
// transactions and compares them with what the programs' own interface files produce.

import { Buffer } from "buffer";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { swapOut } from "./math";

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/** ziran-mining's `bless_wallet`, as named in its interface file (daemons/idl/ziran_mining.json). */
export const BLESS_WALLET = [210, 127, 209, 154, 59, 244, 135, 218];

/** What a blessing costs besides the gift, in lamports. Solana holds a deposit ("rent") for
 *  every account: the wallet's blessing record (82 bytes) and, if it has none yet, its ZIRAN
 *  account (165 bytes; refundable if the wallet ever closes it). Plus one signature's fee. */
export const RENT_PER_BYTE = 6960;
export const BLESSING_RECORD_DEPOSIT = (82 + 128) * RENT_PER_BYTE;
export const TOKEN_ACCOUNT_DEPOSIT = (165 + 128) * RENT_PER_BYTE;
export const SIGNATURE_FEE = 5000;

export interface Programs {
  mining: string;
  treasury: string;
  amm: string;
  governance: string;
  keeper?: string;
  indexer?: string;
}

const seed = (text: string) => new TextEncoder().encode(text);

function u64(n: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
}

const at = (program: PublicKey, ...seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, program)[0];

/** A wallet's ZIRAN account: its associated token account for the ZIRAN mint. */
export function ziranAccountOf(wallet: PublicKey, ziranMint: PublicKey): PublicKey {
  return at(ASSOCIATED_TOKEN_PROGRAM, wallet.toBytes(), TOKEN_PROGRAM.toBytes(), ziranMint.toBytes());
}

/** Blessing: the wallet gifts the protocol 0.1 SOL and takes a slot of the open window. */
export function blessInstruction(programs: Programs, wallet: PublicKey, window: number): TransactionInstruction {
  const mining = new PublicKey(programs.mining);
  const ziranMint = at(mining, seed("ziran_mint"));
  return new TransactionInstruction({
    programId: mining,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: true },
      { pubkey: at(mining, seed("config")), isSigner: false, isWritable: true },
      { pubkey: at(mining, seed("window"), u64(window)), isSigner: false, isWritable: true },
      { pubkey: at(mining, seed("blessing"), wallet.toBytes()), isSigner: false, isWritable: true },
      { pubkey: at(new PublicKey(programs.treasury), seed("pending_sol")), isSigner: false, isWritable: true },
      { pubkey: ziranMint, isSigner: false, isWritable: false },
      { pubkey: ziranAccountOf(wallet, ziranMint), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(BLESS_WALLET),
  });
}

/** One instruction as a transaction the wallet pays for, ready to sign. */
export function transactionOf(ix: TransactionInstruction, wallet: PublicKey, blockhash: string): Transaction {
  const tx = new Transaction();
  tx.feePayer = wallet;
  tx.recentBlockhash = blockhash;
  tx.add(ix);
  return tx;
}

// ---- swapping (step 6b-ii-b)

export const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
/** ziran-amm's `swap`, as named in its interface file (daemons/idl/ziran_amm.json). */
export const SWAP = [248, 198, 158, 145, 225, 117, 135, 200];

/** A wallet's account for one token (its associated token account). */
export function tokenAccountOf(wallet: PublicKey, mint: PublicKey): PublicKey {
  return at(ASSOCIATED_TOKEN_PROGRAM, wallet.toBytes(), TOKEN_PROGRAM.toBytes(), mint.toBytes());
}

/** Opens the wallet's account for a token if it has none (does nothing if it has). */
export function openTokenAccount(wallet: PublicKey, mint: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: true },
      { pubkey: tokenAccountOf(wallet, mint), isSigner: false, isWritable: true },
      { pubkey: wallet, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

/** Tells the token program that SOL was added to the wallet's wrapped-SOL account. */
function syncWrapped(account: PublicKey): TransactionInstruction {
  return new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [{ pubkey: account, isSigner: false, isWritable: true }], data: Buffer.from([17]) });
}

/** Closes the wallet's wrapped-SOL account: everything in it returns to the wallet as SOL. */
function unwrap(wallet: PublicKey, account: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: TOKEN_PROGRAM,
    keys: [
      { pubkey: account, isSigner: false, isWritable: true },
      { pubkey: wallet, isSigner: false, isWritable: true },
      { pubkey: wallet, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([9]),
  });
}

/** ziran-amm's swap alone: `amountIn` of ZIRAN (a sale) or of the pool's other token (a buy). */
export function swapInstruction(programs: Programs, wallet: PublicKey, quoteMint: PublicKey, amountIn: bigint, minOut: bigint, sell: boolean): TransactionInstruction {
  const amm = new PublicKey(programs.amm);
  const ziranMint = at(new PublicKey(programs.mining), seed("ziran_mint"));
  const pool = at(amm, seed("pool"), quoteMint.toBytes());
  const ziran = tokenAccountOf(wallet, ziranMint), quote = tokenAccountOf(wallet, quoteMint);
  const data = new Uint8Array(8 + 8 + 8 + 1);
  data.set(SWAP, 0);
  const view = new DataView(data.buffer);
  view.setBigUint64(8, amountIn, true);
  view.setBigUint64(16, minOut, true);
  data[24] = sell ? 1 : 0;
  return new TransactionInstruction({
    programId: amm,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: false },
      { pubkey: at(amm, seed("amm_config")), isSigner: false, isWritable: false },
      { pubkey: pool, isSigner: false, isWritable: true },
      { pubkey: at(amm, seed("ziran_vault"), pool.toBytes()), isSigner: false, isWritable: true },
      { pubkey: at(amm, seed("quote_vault"), pool.toBytes()), isSigner: false, isWritable: true },
      { pubkey: at(amm, seed("protocol_lp"), pool.toBytes()), isSigner: false, isWritable: false },
      { pubkey: sell ? ziran : quote, isSigner: false, isWritable: true },
      { pubkey: sell ? quote : ziran, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

/**
 * A whole swap as one transaction (VVVVVVVVV): the wallet only ever holds SOL, never
 * "wrapped SOL". The pools trade the wrapped form, so a swap against SOL wraps exactly what
 * it spends, on the way in, and unwraps whatever it holds, on the way out - inside the same
 * transaction, which either all happens or not at all.
 *   buy with SOL:   open accounts, move the SOL in and wrap it, swap, unwrap what's left
 *   sell for SOL:   open the wrapped account, swap, unwrap the proceeds
 *   with USDC:      open the account the swap pays into, swap
 * `usdcMint` is null for the ZIRAN/SOL pool.
 */
export function swapTransaction(programs: Programs, wallet: PublicKey, usdcMint: PublicKey | null, amountIn: bigint, minOut: bigint, sell: boolean, blockhash: string): Transaction {
  const ziranMint = at(new PublicKey(programs.mining), seed("ziran_mint"));
  const quoteMint = usdcMint ?? NATIVE_MINT;
  const tx = new Transaction();
  tx.feePayer = wallet;
  tx.recentBlockhash = blockhash;
  if (!usdcMint) {
    const wrapped = tokenAccountOf(wallet, NATIVE_MINT);
    tx.add(openTokenAccount(wallet, NATIVE_MINT));
    if (!sell) {
      tx.add(openTokenAccount(wallet, ziranMint));
      tx.add(SystemProgram.transfer({ fromPubkey: wallet, toPubkey: wrapped, lamports: amountIn }));
      tx.add(syncWrapped(wrapped));
    }
    tx.add(swapInstruction(programs, wallet, quoteMint, amountIn, minOut, sell));
    tx.add(unwrap(wallet, wrapped));
  } else {
    tx.add(openTokenAccount(wallet, sell ? usdcMint : ziranMint));
    tx.add(swapInstruction(programs, wallet, quoteMint, amountIn, minOut, sell));
  }
  return tx;
}

/** 75G: the wallet's wrapped SOL back to plain SOL - its wrapped-SOL account closed, all of
 *  it (and the account's own deposit) returning to the wallet. */
export function unwrapTransaction(wallet: PublicKey, blockhash: string): Transaction {
  const tx = new Transaction();
  tx.feePayer = wallet;
  tx.recentBlockhash = blockhash;
  tx.add(unwrap(wallet, tokenAccountOf(wallet, NATIVE_MINT)));
  return tx;
}

/**
 * 75H: USDC for SOL in one transaction, through the protocol's two pools - buy ZIRAN with
 * `usdcIn` in ZIRAN/USDC (at least `minZiran`), then sell exactly `minZiran` of it for SOL in
 * ZIRAN/SOL (at least `minSol`), unwrapped as it arrives. Whatever the buy gives beyond
 * `minZiran` stays in the wallet as ZIRAN. All of it happens or none of it does.
 */
export function exchangeTransaction(programs: Programs, wallet: PublicKey, usdcMint: PublicKey, usdcIn: bigint, minZiran: bigint, minSol: bigint, blockhash: string): Transaction {
  const ziranMint = at(new PublicKey(programs.mining), seed("ziran_mint"));
  const tx = new Transaction();
  tx.feePayer = wallet;
  tx.recentBlockhash = blockhash;
  tx.add(openTokenAccount(wallet, ziranMint));
  tx.add(swapInstruction(programs, wallet, usdcMint, usdcIn, minZiran, false));
  tx.add(openTokenAccount(wallet, NATIVE_MINT));
  tx.add(swapInstruction(programs, wallet, NATIVE_MINT, minZiran, minSol, true));
  tx.add(unwrap(wallet, tokenAccountOf(wallet, NATIVE_MINT)));
  return tx;
}

/** 75H: the slippage the exchange allows on each of its two swaps (1%, the Swap page's middle choice). */
export const EXCHANGE_SLIPPAGE_BPS = 100;

/** 75H: USDC for SOL through ZIRAN/USDC then ZIRAN/SOL, quoted from the pools as they stand. */
export function exchangeQuote(pools: { name: string; open: boolean; ziranReserve: string; quoteReserve: string }[], feeBps: number, usdc: bigint):
  { kind: "exchange"; usdc: bigint; minZiran: bigint; outSol: bigint; minSol: bigint } | null {
  const usdcPool = pools.find((p) => p.name === "ZIRAN/USDC" && p.open);
  const solPool = pools.find((p) => p.name === "ZIRAN/SOL" && p.open);
  if (!usdcPool || !solPool || usdc <= BigInt(0)) return null;
  const ziran = swapOut(usdc, BigInt(usdcPool.quoteReserve), BigInt(usdcPool.ziranReserve), feeBps);
  if (!ziran || ziran.out <= BigInt(0)) return null;
  const minZiran = minimumOut(ziran.out, EXCHANGE_SLIPPAGE_BPS);
  const sol = swapOut(minZiran, BigInt(solPool.ziranReserve), BigInt(solPool.quoteReserve), feeBps);
  if (!sol || sol.out <= BigInt(0)) return null;
  return { kind: "exchange", usdc, minZiran, outSol: sol.out, minSol: minimumOut(sol.out, EXCHANGE_SLIPPAGE_BPS) };
}

/** The least a swap may give before it is refused: the quote less the chosen slippage
 *  (in hundredths of a percent), rounded down. */
export const minimumOut = (quotedOut: bigint, slippageBps: number): bigint => (quotedOut * BigInt(10_000 - slippageBps)) / BigInt(10_000);

// ---- liquidity (step 6b-ii-c)

/** ziran-amm's `add_liquidity` and `remove_liquidity`, as named in its interface file. */
export const ADD_LIQUIDITY = [181, 157, 89, 67, 143, 182, 52, 72];
export const REMOVE_LIQUIDITY = [80, 85, 209, 72, 24, 206, 177, 108];

/** The most an add may take (the amount plus the chosen slippage, rounded up). */
export const maximumIn = (amount: bigint, slippageBps: number): bigint => (amount * BigInt(10_000 + slippageBps) + BigInt(9_999)) / BigInt(10_000);

function poolAccounts(programs: Programs, wallet: PublicKey, quoteMint: PublicKey) {
  const amm = new PublicKey(programs.amm);
  const ziranMint = at(new PublicKey(programs.mining), seed("ziran_mint"));
  const pool = at(amm, seed("pool"), quoteMint.toBytes());
  const lpMint = at(amm, seed("lp_mint"), pool.toBytes());
  const w = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  return {
    amm, ziranMint, lpMint,
    user: { pubkey: wallet, isSigner: true, isWritable: false },
    config: { pubkey: at(amm, seed("amm_config")), isSigner: false, isWritable: false },
    pool: w(pool), ziranVault: w(at(amm, seed("ziran_vault"), pool.toBytes())), quoteVault: w(at(amm, seed("quote_vault"), pool.toBytes())), lp: w(lpMint),
    userZiran: w(tokenAccountOf(wallet, ziranMint)), userQuote: w(tokenAccountOf(wallet, quoteMint)), userLp: w(tokenAccountOf(wallet, lpMint)),
    token: { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
  };
}

function threeAmounts(name: number[], a: bigint, b: bigint, c: bigint): Buffer {
  const data = new Uint8Array(32);
  data.set(name, 0);
  const view = new DataView(data.buffer);
  view.setBigUint64(8, a, true);
  view.setBigUint64(16, b, true);
  view.setBigUint64(24, c, true);
  return Buffer.from(data);
}

/** ziran-amm's add_liquidity alone: exactly `lp` new LP units, for at most `maxZiran` and `maxQuote`. */
export function addLiquidityInstruction(programs: Programs, wallet: PublicKey, quoteMint: PublicKey, lp: bigint, maxZiran: bigint, maxQuote: bigint): TransactionInstruction {
  const k = poolAccounts(programs, wallet, quoteMint);
  return new TransactionInstruction({
    programId: k.amm,
    keys: [k.user, k.config, k.pool, k.ziranVault, k.quoteVault, k.lp, k.userZiran, k.userQuote, k.userLp, k.token],
    data: threeAmounts(ADD_LIQUIDITY, lp, maxZiran, maxQuote),
  });
}

/** ziran-amm's remove_liquidity alone: burns `lp` LP units for at least `minZiran` and `minQuote`. */
export function removeLiquidityInstruction(programs: Programs, wallet: PublicKey, quoteMint: PublicKey, lp: bigint, minZiran: bigint, minQuote: bigint): TransactionInstruction {
  const k = poolAccounts(programs, wallet, quoteMint);
  return new TransactionInstruction({
    programId: k.amm,
    keys: [k.user, k.pool, k.ziranVault, k.quoteVault, k.lp, k.userLp, k.userZiran, k.userQuote, k.token],
    data: threeAmounts(REMOVE_LIQUIDITY, lp, minZiran, minQuote),
  });
}

/**
 * Adding liquidity as one transaction (ZZZZZZZZZ: the wallet only ever holds SOL).
 *   ZIRAN/SOL:  open the wrapped-SOL and LP accounts, move in the most SOL the add may take
 *             and wrap it, add, unwrap what wasn't needed
 *   ZIRAN/USDC: open the LP account, add
 */
export function addLiquidityTransaction(programs: Programs, wallet: PublicKey, usdcMint: PublicKey | null, lp: bigint, maxZiran: bigint, maxQuote: bigint, blockhash: string): Transaction {
  const quoteMint = usdcMint ?? NATIVE_MINT;
  const k = poolAccounts(programs, wallet, quoteMint);
  const tx = new Transaction();
  tx.feePayer = wallet;
  tx.recentBlockhash = blockhash;
  if (!usdcMint) {
    const wrapped = tokenAccountOf(wallet, NATIVE_MINT);
    tx.add(openTokenAccount(wallet, NATIVE_MINT), openTokenAccount(wallet, k.lpMint));
    tx.add(SystemProgram.transfer({ fromPubkey: wallet, toPubkey: wrapped, lamports: maxQuote }), syncWrapped(wrapped));
    tx.add(addLiquidityInstruction(programs, wallet, quoteMint, lp, maxZiran, maxQuote));
    tx.add(unwrap(wallet, wrapped));
  } else {
    tx.add(openTokenAccount(wallet, k.lpMint));
    tx.add(addLiquidityInstruction(programs, wallet, quoteMint, lp, maxZiran, maxQuote));
  }
  return tx;
}

/**
 * Withdrawing liquidity as one transaction.
 *   ZIRAN/SOL:  open the wrapped-SOL and ZIRAN accounts, withdraw, unwrap the SOL
 *   ZIRAN/USDC: open the USDC and ZIRAN accounts, withdraw
 */
export function removeLiquidityTransaction(programs: Programs, wallet: PublicKey, usdcMint: PublicKey | null, lp: bigint, minZiran: bigint, minQuote: bigint, blockhash: string): Transaction {
  const quoteMint = usdcMint ?? NATIVE_MINT;
  const k = poolAccounts(programs, wallet, quoteMint);
  const tx = new Transaction();
  tx.feePayer = wallet;
  tx.recentBlockhash = blockhash;
  tx.add(openTokenAccount(wallet, quoteMint), openTokenAccount(wallet, k.ziranMint));
  tx.add(removeLiquidityInstruction(programs, wallet, quoteMint, lp, minZiran, minQuote));
  if (!usdcMint) tx.add(unwrap(wallet, tokenAccountOf(wallet, NATIVE_MINT)));
  return tx;
}

// ---- acceleration and voting (step 6b-ii-d)

/** ziran-mining's `accelerate` and ziran-governance's `cast_vote`, as named in their interface files. */
export const ACCELERATE = [254, 9, 77, 75, 136, 200, 160, 61];
export const CAST_VOTE = [20, 212, 15, 189, 69, 180, 69, 151];

/** Solana's deposit for a vote receipt (66 bytes). It stops a second vote while voting is
 *  open, and returns to the voter when the receipt is closed after voting ends. */
export const VOTE_RECEIPT_DEPOSIT = (66 + 128) * RENT_PER_BYTE;

/** Acceleration: the wallet pays the next acceleration's cost and gains maturation at once. */
export function accelerateInstruction(programs: Programs, wallet: PublicKey): TransactionInstruction {
  const mining = new PublicKey(programs.mining);
  return new TransactionInstruction({
    programId: mining,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: true },
      { pubkey: at(mining, seed("config")), isSigner: false, isWritable: true },
      { pubkey: at(mining, seed("blessing"), wallet.toBytes()), isSigner: false, isWritable: true },
      { pubkey: at(new PublicKey(programs.treasury), seed("pending_sol")), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(ACCELERATE),
  });
}

/** A vote on a proposal: for (`support`) or against. One per wallet per proposal, final. */
export function castVoteInstruction(programs: Programs, wallet: PublicKey, proposalId: number, support: boolean): TransactionInstruction {
  const governance = new PublicKey(programs.governance);
  const data = new Uint8Array(8 + 8 + 1);
  data.set(CAST_VOTE, 0);
  data.set(u64(proposalId), 8);
  data[16] = support ? 1 : 0;
  return new TransactionInstruction({
    programId: governance,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: true },
      { pubkey: at(new PublicKey(programs.mining), seed("blessing"), wallet.toBytes()), isSigner: false, isWritable: false },
      { pubkey: at(governance, seed("proposal"), u64(proposalId)), isSigner: false, isWritable: true },
      { pubkey: at(governance, seed("vote"), u64(proposalId), wallet.toBytes()), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

// ---- making a proposal (step 6b-ii-e)

/** ziran-governance's `create_proposal`, as named in its interface file. */
export const CREATE_PROPOSAL = [132, 116, 68, 174, 216, 160, 198, 22];

/** Solana's deposits for a proposal's record (163 bytes) and the proposer's "one open
 *  proposal" marker (49 bytes). Both return to the proposer when the proposal closes. */
export const PROPOSAL_DEPOSIT = (163 + 128) * RENT_PER_BYTE;
export const PROPOSER_MARKER_DEPOSIT = (49 + 128) * RENT_PER_BYTE;

/** A proposal to change one setting (0-5) to `value`, or to wind the protocol down (6, value 1).
 *  `proposalId` must be the next number (the results server gives it with the blockhash). */
export function createProposalInstruction(programs: Programs, wallet: PublicKey, proposalId: number, setting: number, value: number): TransactionInstruction {
  const governance = new PublicKey(programs.governance);
  const mining = new PublicKey(programs.mining);
  const data = new Uint8Array(8 + 8 + 1 + 8);
  data.set(CREATE_PROPOSAL, 0);
  data.set(u64(proposalId), 8);
  data[16] = setting;
  data.set(u64(value), 17);
  return new TransactionInstruction({
    programId: governance,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: true },
      { pubkey: at(mining, seed("blessing"), wallet.toBytes()), isSigner: false, isWritable: false },
      { pubkey: at(mining, seed("config")), isSigner: false, isWritable: false },
      { pubkey: at(governance, seed("governance")), isSigner: false, isWritable: true },
      { pubkey: at(governance, seed("proposal"), u64(proposalId)), isSigner: false, isWritable: true },
      { pubkey: at(governance, seed("proposer"), wallet.toBytes()), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

// ---- Sending SOL (operator kit, 10Y, 11A) -----------------------------------------------

/** The least the route passes on (daemons/src/relay.ts), and the deposit Solana requires an
 *  address to keep: a wallet may be emptied, but not left holding less than this. */
export const MIN_SEND_LAMPORTS = 1_000_000;
export const MIN_BALANCE_LAMPORTS = 128 * RENT_PER_BYTE;

/** The address typed, or null if it isn't one. */
export function addressOf(text: string): PublicKey | null {
  try {
    const t = text.trim();
    return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t) ? new PublicKey(t) : null;
  } catch {
    return null;
  }
}

/** Why `lamports` can't be sent from a wallet holding `balance` to `to`, or null if it can. */
export function sendSolProblem(wallet: PublicKey, to: PublicKey | null, lamports: bigint, balance: bigint): string | null {
  if (!to) return "That isn't a Solana address.";
  if (to.equals(wallet)) return "That is this wallet's own address.";
  if (lamports < BigInt(MIN_SEND_LAMPORTS)) return `The least that can be sent is ${MIN_SEND_LAMPORTS / 1e9} SOL.`;
  const left = balance - lamports - BigInt(SIGNATURE_FEE);
  if (left < BigInt(0)) return "The wallet doesn't hold that much (the transaction itself costs 0.000005 SOL).";
  if (left > BigInt(0) && left < BigInt(MIN_BALANCE_LAMPORTS)) return `That would leave the wallet less than Solana lets an address keep (${MIN_BALANCE_LAMPORTS / 1e9} SOL). Send a little less, or everything.`;
  return null;
}

/** The most a wallet holding `balance` can send: everything but the transaction's fee. */
export const maxSend = (balance: bigint): bigint => (balance > BigInt(SIGNATURE_FEE) ? balance - BigInt(SIGNATURE_FEE) : BigInt(0));

/** A plain transfer of the wallet's own SOL. */
export function sendSolTransaction(wallet: PublicKey, to: PublicKey, lamports: bigint, blockhash: string): Transaction {
  const tx = new Transaction({ feePayer: wallet, recentBlockhash: blockhash });
  tx.add(SystemProgram.transfer({ fromPubkey: wallet, toPubkey: to, lamports }));
  return tx;
}

// ---- An operator's owner: leaving and withdrawing (operator kit, 11Q) --------------------

/** ziran-keeper's and ziran-indexer's `begin_unstake` and `withdraw` (the same names in both
 *  programs' interface files). */
export const BEGIN_UNSTAKE = [156, 67, 177, 83, 28, 111, 174, 132];
export const WITHDRAW_STAKE = [183, 18, 70, 156, 148, 109, 161, 34];
/** Both programs' `add_stake` (75A): anyone may fund an active operator's stake (J3). */
export const ADD_STAKE = [58, 135, 189, 105, 160, 120, 165, 224];

export type OperatorRole = "keeper" | "indexer";

const operatorProgram = (programs: Programs, role: OperatorRole): PublicKey => {
  const id = role === "keeper" ? programs.keeper : programs.indexer;
  if (!id) throw new Error("This site doesn't give the operator programs' addresses yet.");
  return new PublicKey(id);
};

/** An operator's record: found from its signing address. */
export const operatorRecordOf = (programs: Programs, role: OperatorRole, signing: PublicKey): PublicKey =>
  at(operatorProgram(programs, role), seed("operator"), signing.toBytes());

/**
 * Leaving: the owner's wallet takes its operator off duty and starts the wait before the
 * stake can be withdrawn. For a keeper, `lastKeeper` is the keeper last in the keeper list,
 * which moves into the leaving keeper's place (none if the leaving keeper is itself last).
 */
export function leaveInstruction(programs: Programs, role: OperatorRole, owner: PublicKey, signing: PublicKey, lastKeeper: PublicKey | null): TransactionInstruction {
  const program = operatorProgram(programs, role);
  const keys = [
    { pubkey: owner, isSigner: true, isWritable: false },
    { pubkey: at(program, seed("registry")), isSigner: false, isWritable: true },
  ];
  if (role === "keeper") keys.push({ pubkey: at(program, seed("keeper_list")), isSigner: false, isWritable: true });
  keys.push({ pubkey: operatorRecordOf(programs, role, signing), isSigner: false, isWritable: true });
  if (role === "keeper") {
    // An account that isn't needed is passed as the program itself (how Anchor says "none").
    const moved = lastKeeper && !lastKeeper.equals(signing) ? operatorRecordOf(programs, role, lastKeeper) : null;
    keys.push(moved ? { pubkey: moved, isSigner: false, isWritable: true } : { pubkey: program, isSigner: false, isWritable: false });
  }
  return new TransactionInstruction({ programId: program, keys, data: Buffer.from(BEGIN_UNSTAKE) });
}

/** Adding to an operator's stake (75A): `lamports` from the signing wallet into the stake.
 *  It clears the program's "stake short" mark once the stake is back at the requirement. */
export function addStakeInstruction(programs: Programs, role: OperatorRole, funder: PublicKey, signing: PublicKey, lamports: bigint): TransactionInstruction {
  const program = operatorProgram(programs, role);
  const data = new Uint8Array(16);
  data.set(ADD_STAKE, 0);
  new DataView(data.buffer).setBigUint64(8, lamports, true);
  return new TransactionInstruction({
    programId: program,
    keys: [
      { pubkey: funder, isSigner: true, isWritable: true },
      { pubkey: at(program, seed("registry")), isSigner: false, isWritable: true },
      { pubkey: operatorRecordOf(programs, role, signing), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

/** 75A: what to add so a stake is the requirement plus 10% (the requirement rises with the
 *  protocol's assets), rounded up to 0.01 SOL; 0 if it already is. */
export function stakeTopUp(stake: bigint, required: bigint): bigint {
  const target = (required * BigInt(110) + BigInt(99)) / BigInt(100);
  if (stake >= target) return BigInt(0);
  const step = BigInt(10_000_000);
  return ((target - stake + step - BigInt(1)) / step) * step;
}

/** Withdrawing, once the wait is over: the stake and the record's deposit go to the owner's wallet. */
export function withdrawStakeInstruction(programs: Programs, role: OperatorRole, owner: PublicKey, signing: PublicKey): TransactionInstruction {
  const program = operatorProgram(programs, role);
  return new TransactionInstruction({
    programId: program,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: at(program, seed("registry")), isSigner: false, isWritable: true },
      { pubkey: operatorRecordOf(programs, role, signing), isSigner: false, isWritable: true },
    ],
    data: Buffer.from(WITHDRAW_STAKE),
  });
}
