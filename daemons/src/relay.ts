// The practice wallet's way to the chain (step 6b-ii-a, decisions PPPPPPPPP, RRRRRRRRR,
// SSSSSSSSS): what the results server will pass on, and what it refuses.
//
// The app in a browser reaches the practice chain through the results server (the node
// itself listens on every address the tower has - the firewall decides who else reaches
// it, piece 4b), which
//   - passes on a transaction the browser already signed (POST /api/send), and
//   - asks the practice chain's own faucet for practice SOL (POST /api/practice-sol).
// The server holds no keys: it can't sign anything, so it can't move anyone's funds. It
// only decides whether to pass on what it is given, and it passes on very little:
// one of the actions built so far, signed by exactly one wallet, for that wallet.
// The list grows as each action of the app is built (RRRRRRRRR): blessing (6b-ii-a),
// swapping (6b-ii-b), adding and removing liquidity (6b-ii-c), acceleration and voting
// (6b-ii-d), making a proposal (6b-ii-e), sending SOL (operator kit, 10Y), an operator's
// owner leaving and withdrawing (11Q). A pool action may bring a
// fixed set of helper steps with it, each only for the signing wallet's own accounts
// (VVVVVVVVV, ZZZZZZZZZ; see helperProblem).
//
// Practice SOL exists only on a practice chain. Passing on a signed transaction exists on
// a practice chain and, since 51C (2026-10-18), on devnet - where the browser's own wallet
// (Phantom, Solflare, Backpack...) signed it; the server checks it the same way. On testnet
// and mainnet both routes answer "not here".
//
// Everything in this file is plain arithmetic and decoding - no chain, no network - so
// tests/relay.ts can check every refusal without one.

import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedMessage } from "@solana/web3.js";

const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");

/** The public clusters' first-block hashes. A chain with any other one is a practice chain. */
export const PUBLIC_CLUSTERS: Record<string, string> = {
  "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d": "mainnet",
  EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: "devnet",
  "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY": "testnet",
};

/** Closed unless we know: no hash read yet counts as "not a practice chain". */
export const isPracticeChain = (genesisHash: string | null): boolean => !!genesisHash && !(genesisHash in PUBLIC_CLUSTERS);

export type Network = "practice" | "devnet" | "testnet" | "mainnet";

/** Which network a chain is, from its first block's hash (null: not read yet).
 *  `asDevnet` (tests only, ZIRAN_TEST_AS_DEVNET=1): a practice chain is treated as devnet, so
 *  a test can run the real-wallet path on a local chain. It never turns a public chain into
 *  anything else. */
export function networkOf(genesisHash: string | null, asDevnet = false): Network | null {
  if (!genesisHash) return null;
  const pub = PUBLIC_CLUSTERS[genesisHash] as Network | undefined;
  if (pub) return pub;
  return asDevnet ? "devnet" : "practice";
}

/** 51C: where the server passes on a transaction the browser signed - the practice chain
 *  (the practice wallet) and devnet (a real wallet). Not testnet or mainnet. */
export const sendsOpenOn = (n: Network | null): boolean => n === "practice" || n === "devnet";

/** 51D: how the app signs on each network: the practice wallet on a practice chain, a real
 *  wallet on devnet, nothing (read-only) elsewhere. */
export const signingOn = (n: Network | null): "practice" | "wallet" | null => (n === "practice" ? "practice" : n === "devnet" ? "wallet" : null);

/** The programs a transaction's steps belong to, other than the ones the route knows (for
 *  the server's log, when it refuses one - a wallet may add steps of its own). */
export function programsIn(raw: Buffer, known: PublicKey[]): string[] {
  try {
    const tx = Transaction.from(raw);
    const k = new Set([...known, ComputeBudgetProgram.programId, SystemProgram.programId, TOKEN_PROGRAM, ASSOCIATED_TOKEN_PROGRAM].map((x) => x.toBase58()));
    return [...new Set(tx.instructions.map((ix) => ix.programId.toBase58()))].filter((x) => !k.has(x));
  } catch {
    return [];
  }
}

/** A Solana transaction's largest size on the wire. */
export const MAX_TX_BYTES = 1232;
/** The largest request body either route reads (a full transaction in base64, with room). */
export const MAX_BODY_BYTES = 4096;

/** Practice SOL (SSSSSSSSS): 1 SOL a press, refused while the wallet holds 5 or more. */
// 19F: enough that one wallet can fund a full set of operators (three keepers and an
// indexer or two come to 10 SOL and more) in a few presses. A practice chain's SOL is free.
export const FAUCET_LAMPORTS = 5_000_000_000;
export const FAUCET_CAP_LAMPORTS = 25_000_000_000;

/** One action the route passes on: a program's instruction, named for people. */
export interface Action {
  name: string;
  program: PublicKey;
  /** The instruction's 8-byte discriminator, from the program's interface file. */
  discriminator: Buffer;
  /** Where in the instruction's accounts the acting wallet sits (it must be the signer). */
  walletIndex: number;
  /** Whether the helper steps (helperProblem) may come along with it. */
  helpers: boolean;
  /** A further limit on the instruction itself: returns what's wrong, or null. */
  limit?: (data: Buffer) => string | null;
}

/** The kinds of proposal the app makes (GGGGGGGGGG): the six settings and a wind-down
 *  (settings 0-6). Code upgrades, the emergency fix and the freeze (7-9) need program code
 *  uploaded first and aren't made from the page, so the route doesn't pass them on.
 *  create_proposal's data: 8 bytes of name, the proposal's number (8), then the setting (1). */
export const LAST_PROPOSABLE_SETTING = 6;
const proposalLimit = (data: Buffer): string | null =>
  data.length >= 17 && data[16] <= LAST_PROPOSABLE_SETTING ? null : "that kind of proposal isn't made from this page";

/** The actions built so far, from the programs' interface files (daemons/idl). */
export function actionsFrom(idls: { mining: any; amm: any; governance: any; keeper?: any; indexer?: any }): Action[] {
  const ix = (idl: any, name: string) => {
    const found = idl.instructions.find((i: any) => i.name === name);
    if (!found) throw new Error(`the interface file has no instruction "${name}"`);
    return { program: new PublicKey(idl.address), discriminator: Buffer.from(found.discriminator), walletIndex: found.accounts.findIndex((a: any) => a.signer) };
  };
  return [
    { name: "bless", ...ix(idls.mining, "bless_wallet"), helpers: false },
    { name: "swap", ...ix(idls.amm, "swap"), helpers: true },
    { name: "add liquidity", ...ix(idls.amm, "add_liquidity"), helpers: true },
    { name: "remove liquidity", ...ix(idls.amm, "remove_liquidity"), helpers: true },
    { name: "accelerate", ...ix(idls.mining, "accelerate"), helpers: false },
    { name: "vote", ...ix(idls.governance, "cast_vote"), helpers: false },
    { name: "propose", ...ix(idls.governance, "create_proposal"), helpers: false, limit: proposalLimit },
    // An operator's owner (operator kit, 11Q): taking it off duty, and taking its stake out.
    // The programs let only the wallet named as its withdrawal address do either.
    ...(idls.keeper ? [{ name: "leave as keeper", ...ix(idls.keeper, "begin_unstake"), helpers: false }, { name: "withdraw keeper stake", ...ix(idls.keeper, "withdraw"), helpers: false }] : []),
    ...(idls.indexer ? [{ name: "leave as indexer", ...ix(idls.indexer, "begin_unstake"), helpers: false }, { name: "withdraw indexer stake", ...ix(idls.indexer, "withdraw"), helpers: false }] : []),
    // 75A: adding to an operator's stake - anyone may fund it (J3); the wallet pays.
    ...(idls.keeper ? [{ name: "add keeper stake", ...ix(idls.keeper, "add_stake"), helpers: false }] : []),
    ...(idls.indexer ? [{ name: "add indexer stake", ...ix(idls.indexer, "add_stake"), helpers: false }] : []),
  ];
}

/** Sending SOL (10Y, 11A): the one action that isn't a Ziran Protocol program's - a plain transfer of
 *  the signing wallet's own SOL to any other address, alone in its transaction. At least
 *  0.001 SOL, so an address that holds nothing can keep what it gets (Solana refuses to
 *  leave an account with less than its deposit, about 0.00089 SOL). */
export const SEND_SOL = "send SOL";
/** 75G: turning a wallet's wrapped SOL back into plain SOL - closing its own wrapped-SOL
 *  account, alone in its transaction, everything in it returning to the wallet. */
export const UNWRAP = "unwrap SOL";
/** 75H: USDC for SOL in one transaction, through the protocol's two pools: USDC for ZIRAN in
 *  ZIRAN/USDC, then ZIRAN for SOL in ZIRAN/SOL - exactly two swaps, with their helper steps. */
export const EXCHANGE = "exchange USDC for SOL";
export const MIN_SEND_LAMPORTS = 1_000_000;

/** Every action the route passes on, by name. */
export const actionNames = (actions: Action[]): string[] => [...actions.map((a) => a.name), SEND_SOL, UNWRAP, EXCHANGE];

/** If `ix` is a plain SOL transfer: null when the route passes it on for `wallet`, otherwise
 *  what's wrong. Undefined if it isn't a plain transfer at all. */
export function sendSolProblem(ix: TransactionInstruction, wallet: PublicKey): string | null | undefined {
  if (!ix.programId.equals(SystemProgram.programId) || ix.data.length !== 12 || ix.data.readUInt32LE(0) !== 2 || ix.keys.length !== 2) return undefined;
  if (!ix.keys[0].pubkey.equals(wallet) || !ix.keys[0].isSigner) return "it sends SOL from a wallet that didn't sign it";
  if (ix.keys[1].pubkey.equals(wallet)) return "that is the wallet's own address";
  if (ix.data.readBigUInt64LE(4) < BigInt(MIN_SEND_LAMPORTS)) return `the least that can be sent is ${MIN_SEND_LAMPORTS / 1e9} SOL`;
  return null;
}

export type Checked =
  | { ok: true; wallet: string; action: string; signature: Buffer }
  | { ok: false; why: string };

const no = (why: string): Checked => ({ ok: false, why });

/** A wallet's account for one token (its associated token account). */
export function tokenAccountOf(wallet: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([wallet.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM)[0];
}

/**
 * The helper steps a pool action (a swap, adding or removing liquidity) may bring along
 * (VVVVVVVVV, ZZZZZZZZZ), so that a wallet only ever sees SOL: the pools hold "wrapped
 * SOL", and the action wraps what it puts in and unwraps what it gets inside the same
 * transaction. Exactly four steps are allowed, each only on the signing
 * wallet's own accounts:
 *   1. opening the wallet's own account for a token (paid by the wallet, owned by it);
 *   2. moving SOL from the wallet into its own wrapped-SOL account;
 *   3. telling the token program that account received SOL;
 *   4. closing that wrapped-SOL account, with everything in it returning to the wallet.
 * Returns null if `ix` is one of them for `wallet`, otherwise what's wrong.
 */
export function helperProblem(ix: TransactionInstruction, wallet: PublicKey): string | null {
  const key = (i: number) => ix.keys[i]?.pubkey;
  const is = (i: number, k: PublicKey) => !!key(i) && key(i).equals(k);
  const wrapped = tokenAccountOf(wallet, NATIVE_MINT);
  const notOwn = "a step in it touches an account that isn't the signing wallet's own";
  if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM)) {
    if (ix.data.length !== 1 || ix.data[0] !== 1 || ix.keys.length !== 6) return "a step in it isn't one a pool action needs";
    return is(0, wallet) && is(2, wallet) && is(1, tokenAccountOf(wallet, key(3))) && is(4, SystemProgram.programId) && is(5, TOKEN_PROGRAM) ? null : notOwn;
  }
  if (ix.programId.equals(SystemProgram.programId)) {
    // A plain transfer: instruction number 2, then the amount.
    if (ix.data.length !== 12 || ix.data.readUInt32LE(0) !== 2 || ix.keys.length !== 2) return "a step in it isn't one a pool action needs";
    return is(0, wallet) && is(1, wrapped) ? null : "it sends SOL somewhere other than the wallet's own wrapped-SOL account";
  }
  if (ix.programId.equals(TOKEN_PROGRAM)) {
    if (ix.data.length === 1 && ix.data[0] === 17 && ix.keys.length === 1) return is(0, wrapped) ? null : notOwn;
    if (ix.data.length === 1 && ix.data[0] === 9 && ix.keys.length === 3) return is(0, wrapped) && is(1, wallet) && is(2, wallet) ? null : notOwn;
    return "a step in it isn't one a pool action needs";
  }
  return "it does something this page can't do yet - only the actions built so far are passed on";
}

/**
 * Whether the route passes this transaction on. It must be:
 *  - a whole, ordinary transaction no larger than the chain accepts;
 *  - signed by exactly one wallet, with a signature that checks out (so nobody can
 *    send in another wallet's name, and no second party is involved);
 *  - exactly one action from the list, acting for that same wallet; the only other
 *    instructions allowed are the fee and computing-allowance settings and, with a swap,
 *    its helper steps (helperProblem);
 *  - or one plain transfer of that wallet's own SOL, alone (sendSolProblem).
 */
export function checkTransaction(raw: Buffer, actions: Action[]): Checked {
  if (raw.length === 0) return no("nothing was sent");
  if (raw.length > MAX_TX_BYTES) return no("that is larger than a transaction can be");
  let tx: Transaction;
  try {
    // The message starts after the signatures: one count byte, then 64 bytes each.
    const count = raw[0];
    if (count !== 1) return no(count === 0 ? "the transaction isn't signed" : "only transactions signed by one wallet are passed on");
    const version = VersionedMessage.deserializeMessageVersion(raw.subarray(1 + 64));
    if (version !== "legacy") return no("only ordinary (legacy) transactions are passed on");
    tx = Transaction.from(raw);
  } catch {
    return no("that isn't a transaction");
  }
  const payer = tx.feePayer;
  if (!payer || tx.signatures.length !== 1 || !tx.signatures[0].signature) return no("the transaction isn't signed");
  if (!tx.signatures[0].publicKey.equals(payer)) return no("the transaction isn't signed by the wallet that pays for it");
  let good = false;
  try {
    good = tx.verifySignatures(true);
  } catch {
    good = false;
  }
  if (!good) return no("the signature doesn't match the transaction");
  // Re-encoding must give back the same bytes: nothing may ride along after the transaction.
  if (!tx.serialize({ requireAllSignatures: true, verifySignatures: false }).equals(raw)) return no("that isn't a transaction");

  const actionOf = (ix: TransactionInstruction) => actions.find((a) => a.program.equals(ix.programId) && ix.data.length >= 8 && ix.data.subarray(0, 8).equals(a.discriminator));
  const others = tx.instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId));
  // 75G - unwrapping: closing the wallet's own wrapped-SOL account, and nothing else.
  if (others.length === 1 && others[0].programId.equals(TOKEN_PROGRAM) && others[0].data.length === 1 && others[0].data[0] === 9) {
    const problem = helperProblem(others[0], payer);
    if (problem) return no(problem);
    return { ok: true, wallet: payer.toBase58(), action: UNWRAP, signature: Buffer.from(tx.signatures[0].signature) };
  }
  // Sending SOL: one plain transfer and nothing else.
  if (others.length === 1 && !actionOf(others[0])) {
    const problem = sendSolProblem(others[0], payer);
    if (problem === null) return { ok: true, wallet: payer.toBase58(), action: SEND_SOL, signature: Buffer.from(tx.signatures[0].signature) };
    if (problem) return no(problem);
  }
  let found: Action | null = null;
  let swaps = 0;
  for (const ix of others) {
    const action = actionOf(ix);
    if (!action) continue;
    if (action.name === "swap") swaps++;
    // 75H: the one pair allowed - two swaps, as the exchange of USDC for SOL.
    if (found && !(found.name === "swap" && action.name === "swap" && swaps === 2)) return no("one action at a time");
    const wallet = ix.keys[action.walletIndex];
    if (!wallet || !wallet.isSigner || !wallet.pubkey.equals(payer)) return no("the action isn't for the wallet that signed it");
    const over = action.limit?.(ix.data);
    if (over) return no(over);
    found = action;
  }
  for (const ix of others) {
    if (actionOf(ix)) continue;
    // Anything else must be a helper step of an action that allows them, on the wallet's own accounts.
    const problem = found?.helpers ? helperProblem(ix, payer) : "it does something this page can't do yet - only the actions built so far are passed on";
    if (problem) return no(problem);
  }
  if (!found) return no("the transaction does nothing");
  if (swaps === 2) {
    const problem = exchangeProblem(others.filter((ix) => actionOf(ix)));
    if (problem) return no(problem);
    return { ok: true, wallet: payer.toBase58(), action: EXCHANGE, signature: Buffer.from(tx.signatures[0].signature) };
  }
  return { ok: true, wallet: payer.toBase58(), action: found.name, signature: Buffer.from(tx.signatures[0].signature) };
}

/**
 * 75H: two swaps pass on only as the exchange of USDC for SOL - first a buy of ZIRAN in one
 * pool, then a sale of ZIRAN, of no more than the first's least output, in another: ziran-amm's
 * swap data is its name, the amount in, the least out, then 1 for a sale.
 */
export function exchangeProblem(swaps: TransactionInstruction[]): string | null {
  if (swaps.length !== 2) return "one action at a time";
  const [buy, sell] = swaps;
  if (buy.data.length < 25 || sell.data.length < 25) return "that isn't an exchange";
  if (buy.data[24] !== 0 || sell.data[24] !== 1) return "two swaps pass on only as an exchange of USDC for SOL: a buy of ZIRAN, then its sale";
  // Account 2 of a swap is its pool: they must be two different pools.
  if (buy.keys[2]?.pubkey.equals(sell.keys[2]?.pubkey)) return "an exchange goes through two different pools";
  if (sell.data.readBigUInt64LE(8) > buy.data.readBigUInt64LE(16)) return "an exchange sells no more ZIRAN than its buy is sure to give";
  return null;
}

/** Practice SOL: how much to give a wallet holding `balance`, or why not. */
export function faucetDecision(balance: number): { give: number } | { why: string } {
  if (balance >= FAUCET_CAP_LAMPORTS) return { why: `this wallet already holds ${FAUCET_CAP_LAMPORTS / 1e9} SOL or more - spend some first` };
  return { give: FAUCET_LAMPORTS };
}

/**
 * A page from somewhere else must not be able to use these routes through someone's
 * browser. Browsers say where a request came from (the Origin header); it has to be this
 * same server. A request with no Origin isn't from a web page (a script on the home
 * network): the checks above still apply to it.
 */
export function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** How often one wallet (or one sender) may use a route: a gap between uses and a count a minute. */
export class Limiter {
  private readonly seen = new Map<string, number[]>();
  private readonly perMinute: number;
  private readonly gapMs: number;
  constructor(perMinute: number, gapMs: number) {
    this.perMinute = perMinute;
    this.gapMs = gapMs;
  }

  /** True if `key` may go now (and counts it). */
  allow(key: string, nowMs: number): boolean {
    const recent = (this.seen.get(key) ?? []).filter((t) => nowMs - t < 60_000);
    const ok = recent.length < this.perMinute && (recent.length === 0 || nowMs - recent[recent.length - 1] >= this.gapMs);
    if (ok) recent.push(nowMs);
    this.seen.set(key, recent);
    // Forget quiet keys, so the table can't grow without limit.
    if (this.seen.size > 5000) for (const [k, v] of this.seen) if (v.every((t) => nowMs - t >= 60_000)) this.seen.delete(k);
    return ok;
  }
}

/** A program's refusal, in plain words. `code` is what daemons/src/chain.ts errorCode() gives. */
export function plainRefusal(code: string): string {
  const known: Record<string, string> = {
    WindowNotOpen: "No window is open right now. Blessings open with the next window.",
    BlessingSlotsFull: "This window's blessing slots are all taken. Blessings open again with the next window.",
    BlessingEnded: "Blessing ended with Genesis: the blessed wallets are fixed now.",
    BlessedWalletCapReached: "Every blessing there will ever be has been given.",
    ProtocolPaused: "The protocol is paused.",
    WoundDown: "The protocol has been wound down.",
    "already in use": "That was already done: a wallet is blessed once, and votes once on a proposal.",
    "insufficient funds": "The wallet doesn't hold enough for this.",
    "insufficient lamports": "The wallet doesn't hold enough SOL for this.",
    SlippageExceeded: "The pool moved by more than the slippage you allowed. Nothing was done.",
    PoolNotOpen: "That pool isn't open yet.",
    DepositTooSmall: "That amount is too small, or more than the pool can give.",
    Paused: "The protocol is paused.",
    AccelerationCooldown: "The cooldown between accelerations hasn't passed yet.",
    MaxAccelerationsReached: "This wallet has used all its accelerations.",
    AlreadyFullyMatured: "This wallet is already fully matured.",
    AccelerationEnded: "Acceleration ended with Genesis.",
    VotingClosed: "Voting on this proposal has closed.",
    BlessedAfterProposal: "Only wallets blessed before the proposal opened may vote on it.",
    ProposalIdMismatch: "Someone else made a proposal a moment ago, so the number moved on. Please try again.",
    ValueOutOfBounds: "That value is outside the setting's allowed range.",
    ParameterBusy: "That setting already has an open proposal.",
    ProposerBusy: "This wallet already has an open proposal.",
    AccountNotInitialized: "An account this needs doesn't exist yet. If this wallet isn't blessed, bless it first.",
    ConstraintHasOne: "Only the wallet named as this operator's owner can do that.",
    NotActive: "This operator isn't active (it may have left already).",
    NotUnstaking: "This operator hasn't left yet. Leave first; the stake can be withdrawn after the wait.",
    CooldownActive: "The wait before the stake can be withdrawn isn't over yet.",
    MovedOperatorMismatch: "The list of keepers changed a moment ago. Please try again.",
    MovedOperatorRequired: "The list of keepers changed a moment ago. Please try again.",
    "Blockhash not found": "That took too long to arrive. Please try again.",
  };
  if (code.includes("already been processed")) return "That transaction was already sent, and it went through.";
  return known[code] ?? `The chain refused it: ${code}`;
}
