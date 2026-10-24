// Shared chain access for the Ziran Protocol daemons (step 5): the connection, the six programs
// (from the interface files in daemons/idl - decision TTTTT), every PDA the daemons
// use, key files, and the on-chain clock.

import * as anchor from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SystemProgram,
} from "@solana/web3.js";
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { FAILED_WHEN_RAN, SteadyProvider } from "./send";

export const IDL_DIR = path.join(__dirname, "..", "idl");

export const TOKEN_PROGRAM_ID = anchor.utils.token.TOKEN_PROGRAM_ID;
export const ASSOCIATED_TOKEN_PROGRAM_ID = anchor.utils.token.ASSOCIATED_PROGRAM_ID;
export const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
export { SystemProgram };

/** Where keys, databases and logs live: outside the repo (decision RRRRR). */
export function homeDir(): string {
  return process.env.ZIRAN_HOME ?? path.join(os.homedir(), ".ziran", "localnet");
}
export const keysDir = () => path.join(homeDir(), "keys");
export const coldDir = () => path.join(homeDir(), "cold");
export const dataDir = () => path.join(homeDir(), "data");
export const logsDir = () => path.join(homeDir(), "logs");

export function rpcUrl(): string {
  return process.env.ZIRAN_RPC ?? "http://127.0.0.1:8899";
}

export function loadKeypair(file: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
}

/** Loads `dir/name.json`, or creates it (0600) if `create` is set. */
export function keyFile(dir: string, name: string, create = false): Keypair {
  const file = path.join(dir, `${name}.json`);
  if (fs.existsSync(file)) return loadKeypair(file);
  if (!create) throw new Error(`missing key file ${file}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const kp = Keypair.generate();
  fs.writeFileSync(file, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return kp;
}

/**
 * A daemon's signing key (step 5e, decision PPPPPP). Run as a systemd service, the key
 * is an encrypted credential that systemd decrypts at start into a private, memory-only
 * folder ($CREDENTIALS_DIRECTORY), under the daemon's own name - so no readable key
 * file sits on the disk. Otherwise (local runs, tests) it's $ZIRAN_HOME/keys/<name>.json.
 */
export function signingKey(name: string): Keypair {
  const creds = process.env.CREDENTIALS_DIRECTORY;
  if (creds) {
    const file = path.join(creds, name);
    try {
      return loadKeypair(file);
    } catch (e: any) {
      // Say exactly what went wrong: a missing credential and an unreadable one need
      // different fixes.
      if (e?.code === "ENOENT") throw new Error(`no credential named "${name}" in $CREDENTIALS_DIRECTORY (${creds})`);
      throw new Error(`can't read the credential "${name}" in ${creds}: ${e?.code ?? e?.message ?? e}`);
    }
  }
  return keyFile(keysDir(), name);
}

/**
 * Whether daemons also write their own log files under $ZIRAN_HOME/logs. Under systemd
 * (ZIRAN_LOG_FILES=0) the system log already keeps every line, capped in size (SSSSSS);
 * a second, never-trimmed copy would grow without limit on long runs.
 */
export const logFilesEnabled = () => process.env.ZIRAN_LOG_FILES !== "0";

// Deliberately untyped, as in the tests: typed Anchor clients would need the build's
// generated types, and `Program<any>` makes the TS compiler choke on Anchor's generics.
/** 46B/49A (dev, 2026-10-16): the most of a wallet's transactions that count in one window -
 *  ziran-mining's MAX_ATTEMPTS_PER_WINDOW (tests/attempt-cap.ts holds them equal). */
export const MAX_ATTEMPTS_PER_WINDOW = 50;
/** Test only (the simulator's end-to-end check proves the CHAIN holds the cap): the indexer
 *  and keepers report and vote past it. Never set on a real network. */
export const TEST_IGNORE_CAP = process.env.ZIRAN_TEST_IGNORE_CAP === "1";
/** 51I, tests only: the results server treats a practice chain as devnet (real wallets, no
 *  practice wallet or practice SOL), so the real-wallet path can be tested on a local chain. */
export const TEST_AS_DEVNET = process.env.ZIRAN_TEST_AS_DEVNET === "1";

export interface Programs {
  mining: any;
  keeper: any;
  indexer: any;
  treasury: any;
  amm: any;
  governance: any;
  /** The practice exchange (ziran-practice-exchange): on practice chains and devnet only.
   *  The program object always exists; whether it is set up is the chain's to say. */
  exchange: any;
  /** 47A: the outside DEX (ziran-outside-dex): on practice chains only - a market the
   *  protocol doesn't own, for the simulator's outside providers, traders and arbitrage. */
  outside: any;
}

/** How often this process's node has refused a request for being over its plan's limit
 *  (HTTP 429), since it started (decision 21C). Counted where every request passes. */
export const nodeStats = { refused: 0 };

/** `fetch`, counting the node's over-the-limit refusals on the way through. */
export const countingFetch = (inner: typeof fetch = fetch): typeof fetch => (async (input: any, init?: any) => {
  const res = await inner(input, init);
  if (res.status === 429) nodeStats.refused++;
  return res;
}) as typeof fetch;

export function connect(signer: Keypair): { conn: Connection; provider: anchor.AnchorProvider; programs: Programs } {
  const conn = new Connection(rpcUrl(), { commitment: "confirmed", fetch: countingFetch() as any });
  // 27A: every .rpc() is sent until it lands, checked by asking the node (send.ts).
  const provider = new SteadyProvider(conn, new anchor.Wallet(signer), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const load = (name: string): any =>
    new anchor.Program(JSON.parse(fs.readFileSync(path.join(IDL_DIR, `${name}.json`), "utf8")), provider);
  const programs: Programs = {
    mining: load("ziran_mining"),
    keeper: load("ziran_keeper"),
    indexer: load("ziran_indexer"),
    treasury: load("ziran_treasury"),
    amm: load("ziran_amm"),
    governance: load("ziran_governance"),
    exchange: load("ziran_practice_exchange"),
    outside: load("ziran_outside_dex"),
  };
  return { conn, provider, programs };
}

/** The chores the treasury counts toward a keeper's fee refund (32B) - the same list as
 *  the program's `chore_kind`, which is the one that decides. */
export const COUNTED_CHORES: Record<"treasury" | "amm" | "keeper" | "governance", string[]> = {
  treasury: ["pairLiquidity", "beginUsdcConversion", "pairUsdcLiquidity", "observePrice", "openPayoutDay", "rollCall", "payOperator", "closePayoutDay", "refreshStakeRequirements", "routeEternalZiran", "burnChapter"],
  amm: ["collectProtocolFees"],
  keeper: ["season", "standDown", "returnToDuty"],
  governance: ["finalizeProposal", "executeProposal", "closeVote"],
};

/** Says whether an instruction is one of the counted chores, by its program and tag. */
export function choreMatcher(p: Programs): (ix: { programId: PublicKey; data: Buffer }) => boolean {
  const flat = (name: string) => name.replace(/_/g, "").toLowerCase();
  const tags = new Set<string>();
  for (const [prog, names] of Object.entries(COUNTED_CHORES)) {
    const program = (p as any)[prog];
    for (const name of names) {
      const ix = program.idl.instructions.find((i: any) => flat(i.name) === flat(name));
      if (!ix) throw new Error(`no instruction ${name} in ${prog}`);
      tags.add(`${program.programId.toBase58()}:${Buffer.from(ix.discriminator).toString("hex")}`);
    }
  }
  return (ix) => tags.has(`${ix.programId.toBase58()}:${Buffer.from(ix.data.subarray(0, 8)).toString("hex")}`);
}

/** A fact record's seed (39I): sha256(signature || wallet || landing slot, little-endian),
 *  as ziran-mining's `fact_seed`. */
export function factSeed(sig: Buffer, wallet: PublicKey, slot: number | bigint): Buffer {
  return createHash("sha256").update(sig).update(wallet.toBuffer()).update(u64Le(slot)).digest();
}

export function u64Le(n: number | bigint | anchor.BN): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n.toString()));
  return b;
}

/** Every address the daemons derive. */
export function pdas(p: Programs) {
  const at = (prog: any, ...seeds: Buffer[]) =>
    PublicKey.findProgramAddressSync(seeds, prog.programId)[0];
  const s = (x: string) => Buffer.from(x);
  const m = (...seeds: Buffer[]) => at(p.mining, ...seeds);
  const t = (...seeds: Buffer[]) => at(p.treasury, ...seeds);
  const a = (...seeds: Buffer[]) => at(p.amm, ...seeds);
  const ziranMint = m(s("ziran_mint"));
  return {
    config: m(s("config")),
    genesis: m(s("genesis")),
    ziranMint,
    mintAuthority: m(s("mint_authority")),
    treasuryZiran: m(s("treasury_ziran")),
    treasuryNotifier: m(s("treasury_notifier")),
    /** The practice exchange, its stand-in USDC and the vault its SOL goes into (13Q). */
    exchange: at(p.exchange, s("exchange")),
    exchangeUsdc: at(p.exchange, s("usdc")),
    exchangeSolVault: at(p.exchange, s("sol_vault")),
    /** 47A: an outside pool for two tokens (the lower address first), its vaults and LP mint. */
    outsidePool: (x: PublicKey, y: PublicKey) => at(p.outside, s("pool"), x.toBuffer(), y.toBuffer()),
    outsideAcct: (seed: "vault_x" | "vault_y" | "lp_mint", pool: PublicKey) => at(p.outside, s(seed), pool.toBuffer()),
    /** A keeper's work record (decision 17A). */
    keeperWork: (k: PublicKey) => m(s("work"), k.toBuffer()),
    /** A keeper's chore tally in the treasury (32B), and the account a fee refund is
     *  unwrapped through during one payout (35A). */
    choreTally: (k: PublicKey) => t(s("chores"), k.toBuffer()),
    unwrap: (entry: PublicKey) => t(s("unwrap"), entry.toBuffer()),
    window: (i: number | bigint) => m(s("window"), u64Le(i)),
    blessing: (w: PublicKey) => m(s("blessing"), w.toBuffer()),
    participation: (i: number | bigint, w: PublicKey) => m(s("participation"), u64Le(i), w.toBuffer()),
    /** A fact record (39I): its address includes the wallet and the landing slot. */
    fact: (i: number | bigint, sig: Buffer, wallet: PublicKey, slot: number | bigint) => m(s("fact"), u64Le(i), factSeed(sig, wallet, slot)),
    keeperRegistry: at(p.keeper, s("registry")),
    keeperList: at(p.keeper, s("keeper_list")),
    /** ziran-mining's PDA that tells ziran-keeper Genesis has started (29A). */
    genesisMarker: m(s("genesis_marker")),
    keeperOperator: (hot: PublicKey) => at(p.keeper, s("operator"), hot.toBuffer()),
    indexerRegistry: at(p.indexer, s("registry")),
    indexerOperator: (hot: PublicKey) => at(p.indexer, s("operator"), hot.toBuffer()),
    treasury: t(s("treasury")),
    treasuryAuthority: t(s("authority")),
    solReserve: t(s("sol_reserve")),
    usdcReserve: t(s("usdc_reserve")),
    pendingSol: t(s("pending_sol")),
    /** ziran-mining's PDA that signs slashes (double reports, false facts - 28C). */
    slasher: m(s("slasher")),
    pairingSol: t(s("pairing_sol")),
    usdcQueueSol: t(s("usdc_queue_sol")),
    usdcQueueZiran: t(s("usdc_queue_ziran")),
    /** Where the Eternal Journey's ZIRAN fee share waits to be burned at a chapter's end. */
    burnVault: t(s("burn_vault")),
    usdcQueueUsdc: t(s("usdc_queue_usdc")),
    opPool: (role: "keeper_pool" | "indexer_pool", mint: PublicKey) => t(s(role), mint.toBuffer()),
    /** The deposit float and its book (ziran-treasury, MMMMMMMM), and ziran-mining's notifier
     *  PDA that signs the float's reimbursements. */
    depositFloat: t(s("deposit_float")),
    floatBook: t(s("float_book")),
    miningNotifier: m(s("treasury_notifier")),
    /** ziran-treasury's price log for one pool (LLLLLLLL). */
    priceLog: (pool: PublicKey) => t(s("price_log"), pool.toBuffer()),
    ammConfig: a(s("amm_config")),
    pool: (quote: PublicKey) => a(s("pool"), quote.toBuffer()),
    poolAcct: (seed: string, pool: PublicKey) => a(s(seed), pool.toBuffer()),
    ziranAccountOf: (owner: PublicKey) => anchor.utils.token.associatedAddress({ mint: ziranMint, owner }),
  };
}
export type Pdas = ReturnType<typeof pdas>;

/** The on-chain clock (what Clock::get() returns to programs). */
export async function chainClock(conn: Connection): Promise<{ slot: number; now: number }> {
  const info = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed");
  if (!info) throw new Error("Clock sysvar not found");
  return {
    slot: Number(info.data.readBigUInt64LE(0)),
    now: Number(info.data.readBigInt64LE(32)),
  };
}

/** Whether a keeper's registration is on the duty list (28B): a founding keeper, or one
 *  that has served its seasoning. The program's `is_seasoned` (its stake aside). */
export function keeperSeasoned(op: any): boolean {
  return !!op && "active" in op.status && Number(op.listIndex) < STOOD_DOWN;
}

/** ziran-mining's WINDOW_RETENTION_WINDOWS (33B): a window's record is retired - closed, its
 *  deposit returned - once this many newer windows have opened. */
export const WINDOW_RETENTION_WINDOWS = 56;

/** ziran-keeper's STOOD_DOWN: the `list_index` of a keeper taken off the duty list for
 *  absence (30B). One more (0xffffffff) is a keeper not on the list for any other reason. */
export const STOOD_DOWN = 0xfffffffe;
/** ziran-keeper's STAND_DOWN_PERIODS: heartbeat periods missed in a row before a keeper on
 *  the duty list can be stood down; and MIN_ON_DUTY, the fewest the list is left with. */
export const STAND_DOWN_PERIODS = 8;
export const MIN_ON_DUTY = 3;

/** Whether a keeper was taken off the duty list for absence and hasn't come back (30B). */
export function keeperStoodDown(op: any): boolean {
  return !!op && "active" in op.status && Number(op.listIndex) === STOOD_DOWN;
}

/** The duty list's entries - the seasoned keepers (raw layout: 16-byte header, then 32-byte keys). */
export async function listedKeepers(conn: Connection, p: Programs, list: PublicKey): Promise<PublicKey[]> {
  const info = await conn.getAccountInfo(list, "confirmed");
  if (!info) return [];
  const count = info.data.readUInt32LE(8);
  return Array.from({ length: count }, (_, i) => new PublicKey(info.data.subarray(16 + 32 * i, 48 + 32 * i)));
}

/** The Anchor error code of a failed call, if there is one. */
export function errorCode(e: any): string {
  if (e?.error?.errorCode?.code) return e.error.errorCode.code;
  // A failure that isn't an Error (a plain object from the node, say) prints as
  // "[object Object]": show what it holds instead, so the log gives the real reason.
  const shown = (x: unknown): string => {
    const t = String(x);
    if (t !== "[object Object]") return t;
    try { return JSON.stringify(x) ?? t; } catch { return t; }
  };
  const text = [String(e?.message ?? ""), String(e?.transactionMessage ?? ""), ...(e?.logs ?? e?.transactionLogs ?? []), shown(e)].join("\n");
  const code = text.match(/Error Code: (\w+)/)?.[1];
  if (code) return code;
  // Passed simulation, then failed when it ran: nearly always another daemon did the
  // same thing a moment earlier (a race). The fee for the failed transaction is paid.
  if (text.includes("Unknown action") || text.includes(FAILED_WHEN_RAN)) return "lost a race on-chain (failed after passing simulation)";
  return (
    text.match(/(already in use|Blockhash not found|insufficient (funds|lamports)|AccountNotInitialized)/)?.[1] ??
    text.split("\n").find((l) => l.trim().length > 0)?.slice(0, 160) ??
    "unknown error"
  );
}

// --- where keepers read indexers (decisions 13A, 14A-14C) ---------------------------
//
// Each indexer records one web address in its own on-chain record; keepers read every
// active indexer's address from the chain. No site keeps a list.

/** The longest address the program accepts (ziran-indexer's MAX_ENDPOINT_LEN). */
export const MAX_ENDPOINT_LEN = 128;

/** The program's own rule for an address, so a bad one is caught before it costs a fee. */
export function endpointIsValid(url: string): boolean {
  if (url === "") return true;
  const rest = url.startsWith("https://") ? url.slice(8) : url.startsWith("http://") ? url.slice(7) : null;
  return url.length <= MAX_ENDPOINT_LEN && /^[\x21-\x7e]+$/.test(url) && rest !== null && rest !== "" && !rest.startsWith("/");
}

/** The address this machine's indexer on `port` is read at: ZIRAN_INDEXER_URL if given,
 *  otherwise this machine's address (ZIRAN_PUBLIC_HOST, asked for once when the operator
 *  software is installed) with the port. With neither, the machine's own local address -
 *  right only when the keepers run on this same machine (a practice chain). */
export function indexerUrl(port: number): string {
  const whole = (process.env.ZIRAN_INDEXER_URL ?? "").trim().replace(/\/+$/, "");
  if (whole) return whole;
  let host = (process.env.ZIRAN_PUBLIC_HOST ?? "").trim() || "127.0.0.1";
  if (host.includes(":") && !host.startsWith("[")) host = `[${host}]`; // a bare IPv6 address
  return `http://${host}:${port}`;
}

/** Whether `url` names this machine's own local address (nothing else can reach it). */
export function isLocalUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "[::1]" || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h);
  } catch {
    return false;
  }
}

/** GETs `url` and parses its answer as JSON - within `ms`, without following a redirect,
 *  and reading at most `maxBytes`: the address is whatever its operator recorded on the
 *  chain, so the reader protects itself from an answer that never ends. */
export async function fetchJson(url: string, ms: number, maxBytes: number): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), redirect: "error" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!res.body) return JSON.parse(await res.text());
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body as any) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`its answer is larger than ${maxBytes} bytes`);
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export interface IndexerAddress { signing: string; url: string }

/** Every active indexer that has recorded an address, from the chain, in a fixed order. */
export async function indexerAddresses(programs: any): Promise<IndexerAddress[]> {
  return addressesOf(await programs.indexer.account.indexerOperator.all());
}
/** The same, from a list of indexer records already read (45C: the keeper's operator book). */
export function addressesOf(all: { publicKey: PublicKey; account: any }[]): IndexerAddress[] {
  return all
    .filter((x) => "active" in x.account.status && typeof x.account.endpoint === "string" && endpointIsValid(x.account.endpoint) && x.account.endpoint !== "")
    .map((x) => ({ signing: (x.account.authority as PublicKey).toBase58(), url: (x.account.endpoint as string).replace(/\/+$/, "") }))
    .sort((x, y) => x.signing.localeCompare(y.signing));
}

/** How the operations share of the protocol's fees is split, read from the figures the
 *  exchange program was built with (its interface file carries them): percent of the
 *  operations share to keepers and to indexers; the treasury keeps the rest. */
export function opsSplit(amm: { idl: any }): { treasuryPct: number; keeperPct: number; indexerPct: number } {
  const of = (name: string) => {
    // (The client library may hand the name back re-spelled: OPS_KEEPER_PCT or opsKeeperPct.)
    const plain = (x: string) => x.replace(/_/g, "").toLowerCase();
    const c = (amm.idl.constants ?? []).find((x: any) => plain(String(x.name)) === plain(name));
    if (!c) throw new Error(`the exchange program's interface has no ${name}`);
    return Number(c.value);
  };
  const keeperPct = of("OPS_KEEPER_PCT"), indexerPct = of("OPS_INDEXER_PCT");
  return { treasuryPct: 100 - keeperPct - indexerPct, keeperPct, indexerPct };
}
/** Of the fees the protocol's own liquidity earns, the percent that pays for operations
 *  (ziran-amm's OPS_SHARE_NUM / OPS_SHARE_DEN). */
export const OPS_SHARE_PCT = 40;

/** The Solana node's address as the machine ASKING reaches it (14F). The site uses a node
 *  at a local address (127.0.0.1) when both live on one machine; handed to another
 *  machine, that address would point the newcomer at itself. So when the node's address
 *  is local and the asker reached the site at some other address, the node is at that
 *  same address (its own port). `given` - a setting naming the node's public address
 *  outright - wins over both. */
export function nodeAddressFor(rpc: string, askedHost: string | undefined, given?: string): string {
  if (given) return given;
  if (!isLocalUrl(rpc) || !askedHost) return rpc;
  try {
    const asked = new URL(`http://${askedHost}`);
    if (isLocalUrl(asked.href)) return rpc;
    const node = new URL(rpc);
    node.hostname = asked.hostname;
    return node.href.replace(/\/$/, "");
  } catch {
    return rpc;
  }
}

/** Whether a Solana node answers at `rpc` from this machine, within a few seconds. */
export async function nodeAnswers(rpc: string, timeoutMs = 4000): Promise<boolean> {
  try {
    const r = await fetch(rpc, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }), signal: AbortSignal.timeout(timeoutMs) });
    return typeof ((await r.json()) as any)?.result === "string";
  } catch {
    return false;
  }
}
