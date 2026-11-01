// Being an operator - a keeper or an indexer - on a machine of your own (operator kit;
// decisions 10V-10Y, 11G, 11J, 11P-11X).
//
// Who does what (11P-11R):
//   THE OWNER'S WALLET, on the site: sends the operator its SOL, and later leaves and
//     withdraws. It is the only key that can take the stake out, and the stake comes back
//     to it. It never comes near the operator's machine - only its address does.
//   THE MACHINE, with one command (`ziran-operator join <role> --owner <wallet address>`):
//     makes the operator's SIGNING key, locks it to the machine, and starts the service.
//     The daemon then waits until its signing address has been sent what registering takes,
//     registers itself with the owner's wallet named as the withdrawal address, and goes
//     to work. Nothing about money is typed into the machine.
//   When the owner has left and withdrawn on the site, `ziran-operator remove <name>` sends
//     what the signing key still holds to the owner's wallet and destroys the key - but not
//     while mining records it paid deposits for are still open (their deposits return to it).
//
// Nothing here needs systemd or root: the `ziran-operator` command (deploy/package/) does
// the machine's own parts. The end-to-end check (daemons/scripts/e2e-operator.ts) drives
// these same functions against a real chain.

import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { sendAndConfirmTransaction } from "./send";
import * as fs from "fs";
import * as path from "path";
import { costsDir, lastDay } from "./meter";
import { connect, dataDir, errorCode, homeDir, keeperSeasoned, keeperStoodDown, keysDir, pdas, rpcUrl } from "./chain";
import { isPracticeChain } from "./relay";
import { presentIn, timingFor } from "./timing";

export type OperatorRole = "keeper" | "indexer";

/** What the machine remembers about an operator set up on it. No key is in it. */
export interface OperatorRecord {
  role: OperatorRole;
  name: string;
  /** The signing key's address. */
  signing: string;
  /** The owner's wallet: the withdrawal address named at registration. */
  owner: string;
  /** An indexer's port on this machine. */
  port?: number;
}

export const operatorsDir = () => path.join(homeDir(), "operators");
const recordFile = (name: string) => path.join(operatorsDir(), `${name}.json`);

export function readRecord(name: string): OperatorRecord | null {
  try {
    return JSON.parse(fs.readFileSync(recordFile(name), "utf8"));
  } catch {
    return null;
  }
}

export function writeRecord(r: OperatorRecord) {
  fs.mkdirSync(operatorsDir(), { recursive: true });
  const tmp = `${recordFile(r.name)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(r, null, 2));
  fs.renameSync(tmp, recordFile(r.name));
}

export function removeRecord(name: string) {
  try { fs.unlinkSync(recordFile(name)); } catch { /* already gone */ }
}

export function allRecords(): OperatorRecord[] {
  try {
    return fs.readdirSync(operatorsDir()).filter((f) => f.endsWith(".json")).map((f) => readRecord(f.slice(0, -5))).filter((r): r is OperatorRecord => !!r).sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
  } catch {
    return [];
  }
}

// ---- plain rules (no chain; tests/operator.ts) ---------------------------------------------

/** A name the services can carry: "keeper-1", "indexer-2", or the operator's own choice. */
export function nameProblem(role: OperatorRole, name: string, taken: string[]): string | null {
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(name)) return "a name is 2 to 31 lowercase letters, digits and dashes, starting with a letter";
  if (!name.startsWith(`${role}-`)) return `a ${role}'s name starts with "${role}-" (the services are told apart by it)`;
  if (taken.includes(name)) return `the name ${name} is already in use on this machine`;
  return null;
}

/** The next free name of the usual kind: keeper-1, keeper-2 ... */
export function nextName(role: OperatorRole, taken: string[]): string {
  let i = 1;
  while (taken.includes(`${role}-${i}`)) i++;
  return `${role}-${i}`;
}

/** The first free port for an indexer on this machine, from 8765 up. */
export function nextPort(used: number[]): number {
  let p = 8765;
  while (used.includes(p)) p++;
  return p;
}

/** The owner's wallet address as typed, or why it can't be one. */
export function ownerProblem(owner: string | undefined): string | null {
  if (!owner) return "say whose operator this is: --owner <your wallet's address> (the site shows the whole command with it filled in)";
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) return "that isn't a wallet address";
  try {
    new PublicKey(owner);
  } catch {
    return "that isn't a wallet address";
  }
  return null;
}

/** Running money (11G): about 30 days of transaction fees at the measured rate, never less
 *  than 0.05 SOL, rounded up to a hundredth. `feesSolPerDay` is per production day
 *  (/api/costs); `pace` is how many times faster than production this chain's clock runs,
 *  since a fast practice chain spends a production day's fees in a fraction of a real day. */
export const RUNNING_DAYS = 30;
export const RUNNING_FLOOR_LAMPORTS = 50_000_000;
/** 22F: a signing key warns "top it up" below this - well under the running money the site sends
 *  (RUNNING_FLOOR_LAMPORTS), so a newly funded operator doesn't warn from its first fee on. */
export const LOW_BALANCE_WARN_LAMPORTS = 20_000_000;
export function runningMoney(feesSolPerDay: number | null, pace: number): number {
  const measured = feesSolPerDay && feesSolPerDay > 0 ? Math.ceil(feesSolPerDay * Math.max(1, pace) * RUNNING_DAYS * 100) * 10_000_000 : 0;
  return Math.max(RUNNING_FLOOR_LAMPORTS, measured);
}

/** Working money, keepers only. A keeper pays the deposit for each mining record it is
 *  first to report, when the protocol's own deposit float is short, and gets it back as
 *  the records close a window or two later; a keeper without it can't vote (found in the
 *  kit's first rehearsal: a keeper given fee money alone ran dry inside five windows).
 *  Two windows of the records it may front, each at one record's deposit; never less than
 *  1 SOL nor more than 3. The records: in windows counted one wallet at a time, one tally
 *  per wallet (74C, dev 2026-11-01 - the blessed wallets, all of them taking part, the safe
 *  side); in windows counted one transaction at a time, one fact per attempt (70I's
 *  overestimate on a tally chain, which this replaces). */
export const WORKING_FLOOR_LAMPORTS = 1_000_000_000;
export const WORKING_CAP_LAMPORTS = 3_000_000_000;
export function workingMoney(recordsPerWindow: number | null, recordDeposit: number): number {
  const measured = recordsPerWindow && recordsPerWindow > 0 ? Math.ceil((2 * recordsPerWindow * recordDeposit) / 10_000_000) * 10_000_000 : 0;
  return Math.min(WORKING_CAP_LAMPORTS, Math.max(WORKING_FLOOR_LAMPORTS, measured));
}

/** What the signing key must hold beyond the stake and deposits before it registers itself:
 *  enough for the registration's own fee and its first transactions. */
export const REGISTER_MARGIN_LAMPORTS = 10_000_000;
/** The size of an indexer's record on the chain, address included. ziran-indexer's own unit
 *  test (`record_size`) holds the program to this figure, and the operator end-to-end check
 *  compares it with a real record. */
export const INDEXER_RECORD_BYTES = 699;

/** A key as a Solana key file holds it (64 numbers), or null if the text isn't one. */
export function keyFromText(text: string): Keypair | null {
  try {
    const numbers = JSON.parse(text.trim());
    if (!Array.isArray(numbers) || numbers.length !== 64 || numbers.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    return Keypair.fromSecretKey(Uint8Array.from(numbers));
  } catch {
    return null;
  }
}

export const keyToText = (k: Keypair) => JSON.stringify(Array.from(k.secretKey));

export const sol = (lamports: number | bigint) => {
  const text = (Number(lamports) / LAMPORTS_PER_SOL).toFixed(9).replace(/0+$/, "").replace(/\.$/, "");
  return `${text} SOL`;
};

/** How long, in words: "16 hours 48 minutes". */
export function span(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  if (s < 90) return `${s} seconds`;
  const d = Math.floor(s / 86_400), h = Math.floor((s % 86_400) / 3600), m = Math.round((s % 3600) / 60);
  const part = (n: number, w: string) => (n ? `${n} ${w}${n === 1 ? "" : "s"}` : "");
  return [part(d, "day"), part(h, "hour"), d ? "" : part(m, "minute")].filter(Boolean).join(" ");
}

/** An indexer's daemon as this machine itself reaches it (not the address keepers use). */
export const localIndexerUrl = (port: number) => `http://127.0.0.1:${port}`;

/** The ports of this machine's own indexers. */
export function portsInUse(): number[] {
  return allRecords().map((r) => r.port ?? 0).filter((n) => n > 0);
}

/** The names already used on this machine: its operators and any key files. */
export function namesTaken(): string[] {
  const names = new Set<string>(allRecords().map((r) => r.name));
  try { for (const f of fs.readdirSync(keysDir())) if (f.endsWith(".json")) names.add(f.slice(0, -5)); } catch { /* none */ }
  return [...names];
}

// ---- reading the chain -----------------------------------------------------------------------

const n = (x: any) => Number(x.toString());
const variant = (x: any) => Object.keys(x)[0];

export interface Chain {
  conn: Connection;
  p: ReturnType<typeof connect>["programs"];
  a: ReturnType<typeof pdas>;
}

/** A connection that signs as `signer` (or as nobody in particular, for reading). */
export function chain(signer: Keypair = Keypair.generate()): Chain {
  const { conn, programs } = connect(signer);
  return { conn, p: programs, a: pdas(programs) };
}

const prog = (c: Chain, role: OperatorRole) => (role === "keeper" ? c.p.keeper : c.p.indexer);
const registryOf = (c: Chain, role: OperatorRole) => (role === "keeper" ? c.a.keeperRegistry : c.a.indexerRegistry);
const operatorOf = (c: Chain, role: OperatorRole, signing: PublicKey) => (role === "keeper" ? c.a.keeperOperator(signing) : c.a.indexerOperator(signing));
const operatorAccount = (c: Chain, role: OperatorRole) => (role === "keeper" ? c.p.keeper.account.keeperOperator : c.p.indexer.account.indexerOperator);
const registryAccount = (c: Chain, role: OperatorRole) => (role === "keeper" ? c.p.keeper.account.keeperRegistry : c.p.indexer.account.indexerRegistry);

export interface Plan {
  role: OperatorRole;
  /** What the chain requires staked right now. */
  stake: number;
  /** The deposits Solana holds for the operator's record (and a keeper's line in the keeper
   *  list - paid when it registers, or, joining after Genesis has started, when it is
   *  seasoned and goes onto the list, 28B): returned with the stake when it is withdrawn,
   *  except the list's line. */
  deposits: number;
  /** Money for transaction fees (runningMoney). */
  running: number;
  /** A keeper's working money (workingMoney); 0 for an indexer. */
  working: number;
  /** Whether `running` came from measured figures or is the floor. */
  measured: boolean;
  total: number;
  /** The least the signing key must hold before it registers itself. */
  toRegister: number;
  /** This chain's rhythm. */
  windowSecs: number;
  heartbeatSecs: number;
  practice: boolean;
}

/** What `/api/costs` measured, as far as the plan needs it. */
export interface MeasuredCosts {
  feesSolPerDay: number | null;
  pace: number;
  attemptsPerWindow: number | null;
  /** 74C: blessed wallets at the end of the measured stretch. */
  wallets: number | null;
}

/** What becoming an operator takes right now, read from the chain; `costs` (the site's
 *  measured figures) sizes the running and working money, which otherwise are the floors. */
export async function plan(c: Chain, role: OperatorRole, costs: MeasuredCosts | null = null): Promise<Plan> {
  const cfg: any = await c.p.mining.account.protocolConfig.fetchNullable(c.a.config);
  if (!cfg) throw new Error("this node doesn't have the Ziran Protocol on it (no protocol record found) - check the node's address");
  const registry: any = await registryAccount(c, role).fetch(registryOf(c, role));
  const stake = n(registry.requiredStakeLamports);
  // An indexer's record carries its address (14A), a piece of text the client library
  // can't size, so its size is given here as the program makes it (INDEXER_RECORD_BYTES).
  const recordBytes: number = role === "indexer" ? INDEXER_RECORD_BYTES : operatorAccount(c, role).size;
  const deposits = (await c.conn.getMinimumBalanceForRentExemption(recordBytes)) + (role === "keeper" ? (await c.conn.getMinimumBalanceForRentExemption(32)) - (await c.conn.getMinimumBalanceForRentExemption(0)) : 0);
  const windowSecs = n(cfg.windowDurationSecs);
  const running = runningMoney(costs?.feesSolPerDay ?? null, costs?.pace ?? 1);
  // 74C: what the keeper fronts depends on how the next window is counted.
  const byWallet = new anchor.BN(cfg.tallyFromWindow.toString()).lte(new anchor.BN(cfg.nextWindowIndex.toString()));
  const working = role !== "keeper" ? 0 : byWallet
    ? workingMoney(costs?.wallets ?? null, await c.conn.getMinimumBalanceForRentExemption(c.p.mining.account.walletTally.size))
    : workingMoney(costs?.attemptsPerWindow ?? null, await c.conn.getMinimumBalanceForRentExemption(c.p.mining.account.miningFact.size));
  return {
    role, stake, deposits, running, working, measured: running > RUNNING_FLOOR_LAMPORTS, total: stake + deposits + running + working,
    toRegister: stake + deposits + REGISTER_MARGIN_LAMPORTS,
    windowSecs, heartbeatSecs: timingFor(windowSecs).heartbeatPeriodSecs, practice: isPracticeChain(await c.conn.getGenesisHash()),
  };
}

/** The site's measured costs for a role, read from its `/api/costs` answer. */
export function measuredFrom(costs: any, role: OperatorRole): MeasuredCosts | null {
  if (!costs?.ready) return null;
  const s = costs.stretch;
  return {
    feesSolPerDay: costs.atThisSize?.[role]?.feesSol ?? null, pace: s?.pace ?? 1,
    attemptsPerWindow: s?.chainSecs > 0 ? s.facts / (s.chainSecs / s.windowSecs) : null,
    wallets: s?.wallets > 0 ? s.wallets : null,
  };
}

// ---- setting up ------------------------------------------------------------------------------

/** Makes an operator on this machine: its signing key, written to `keyOut` (the
 *  `ziran-operator` command then locks it to the machine and destroys that file), and its
 *  record, with the owner's wallet address. */
export function makeOperator(role: OperatorRole, name: string, owner: string, port?: number, keyOut: string = path.join(keysDir(), `${name}.json`)): OperatorRecord {
  const bad = ownerProblem(owner) ?? nameProblem(role, name, namesTaken());
  if (bad) throw new Error(bad);
  fs.mkdirSync(path.dirname(keyOut), { recursive: true, mode: 0o700 });
  const signing = Keypair.generate();
  if (signing.publicKey.toBase58() === owner) throw new Error("the owner's wallet can't be the signing key");
  fs.writeFileSync(keyOut, keyToText(signing), { mode: 0o600, flag: "wx" });
  const record: OperatorRecord = { role, name, signing: signing.publicKey.toBase58(), owner, ...(port ? { port } : {}) };
  writeRecord(record);
  return record;
}

/** Registers the operator: its signing key stakes `stake` and names the owner's wallet as
 *  the withdrawal address. */
export async function register(record: OperatorRecord, signing: Keypair, stake: number): Promise<string> {
  if (signing.publicKey.toBase58() !== record.signing) throw new Error("that isn't this operator's signing key");
  const c = chain(signing);
  const me = signing.publicKey;
  const accounts: any = { authority: me, registry: registryOf(c, record.role), operator: operatorOf(c, record.role, me), systemProgram: SystemProgram.programId };
  if (record.role === "keeper") accounts.keeperList = c.a.keeperList;
  return prog(c, record.role).methods.register(new anchor.BN(stake), new PublicKey(record.owner)).accounts(accounts).signers([signing]).rpc();
}

/**
 * What a daemon does before it starts work, when it was set up by this kit: if its
 * signing key isn't registered yet, it waits until the key holds what registering takes
 * and registers itself, naming the owner's wallet. Returns once the operator is on the
 * chain (at once if it already is, or if this daemon has no kit record - the practice
 * chain's own daemons are registered by its setup). `stopped` lets a shutdown end the wait.
 */
export async function ensureRegistered(name: string, role: OperatorRole, signing: Keypair, log: (text: string) => void, stopped: () => boolean = () => false): Promise<boolean> {
  const record = readRecord(name);
  if (!record || record.role !== role) return true;
  if (record.signing !== signing.publicKey.toBase58()) throw new Error(`the key given to ${name} isn't the one its record names (${record.signing})`);
  const c = chain(signing);
  let told = -1;
  for (;;) {
    if (await operatorAccount(c, role).fetchNullable(operatorOf(c, role, signing.publicKey))) return true;
    let pl: Plan;
    try {
      pl = await plan(c, role);
    } catch (e: any) {
      log(`can't read the chain yet (${String(e?.message ?? e).slice(0, 120)}) - trying again`);
      if (stopped()) return false;
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    const held = await c.conn.getBalance(signing.publicKey, "confirmed");
    if (held >= pl.toRegister) {
      try {
        const sig = await register(record, signing, pl.stake);
        log(`registered: staked ${sol(pl.stake)}, owner ${record.owner} (transaction ${sig})`);
        return true;
      } catch (e: any) {
        log(`registering was refused (${plain(e)}) - trying again`);
      }
    } else if (held !== told) {
      told = held;
      log(`not registered yet: waiting for SOL at the signing address ${record.signing} - it holds ${sol(held)}, registering takes ${sol(pl.toRegister)} (the site shows what to send in all)`);
    }
    if (stopped()) return false;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

// ---- how it stands -----------------------------------------------------------------------------

export interface Standing {
  registered: boolean;
  status: string | null;
  stake: number;
  required: number;
  /** The withdrawal address on the chain (the owner's wallet). */
  owner: string | null;
  /** The signing key's SOL. */
  balance: number;
  /** Whether a heartbeat has landed since it registered, and how long ago the last was. */
  heartbeat: boolean;
  heartbeatAgoSecs: number | null;
  /** A keeper: whether it is on duty in the newest window, and which window that is. */
  onDuty: boolean;
  window: number | null;
  /** A keeper (28B): whether it is on the duty list - a founding keeper, or one that has
   *  served its seasoning - and, if it isn't yet, when its 14 days are up (chain time). */
  seasoned: boolean;
  seasonsAt: number | null;
  /** A keeper (30B): taken off the duty list after 8 heartbeat periods missed in a row;
   *  it goes back on with its next heartbeat. */
  stoodDown: boolean;
  /** Transactions its signing key has landed (up to 1,000 counted). */
  landed: number;
  /** When its stake can be withdrawn (unstaking only), and the chain's time now. */
  unlocksAt: number | null;
  now: number;
  /** An indexer: the address it has recorded on the chain for keepers to read it at
   *  ("" if none yet; null for a keeper or an unregistered indexer). */
  endpoint: string | null;
  /** An indexer (13K-13M): whether a majority of the keepers on duty reached it in the
   *  period under way and in the one before; how many have marked it so far this period;
   *  and how many strikes for false reports stand against it (3 take the stake). */
  reachedNow: boolean;
  reachedBefore: boolean;
  marksNow: number;
  strikes: number;
  /** A keeper (17A): the transactions of protocol work counted for it in the payout day
   *  under way and in the one before (heartbeats, one a period, come on top at the
   *  payout); null if it has no work record on the chain yet. */
  counted: { today: number; before: number } | null;
}

/** 21D: what this operator's own counters (its file on this machine) say about the last
 *  24 hours; null if it hasn't run for a whole hour yet. */
export function nodeUse(name: string, nowSecs: number = Math.floor(Date.now() / 1000)) {
  try {
    return lastDay(JSON.parse(fs.readFileSync(path.join(costsDir(), `${name}.json`), "utf8")), nowSecs);
  } catch {
    return null;
  }
}

export async function standing(c: Chain, role: OperatorRole, signing: PublicKey): Promise<Standing> {
  const op: any = await operatorAccount(c, role).fetchNullable(operatorOf(c, role, signing));
  const registry: any = await registryAccount(c, role).fetch(registryOf(c, role));
  const cfg: any = await c.p.mining.account.protocolConfig.fetch(c.a.config);
  const period = timingFor(n(cfg.windowDurationSecs)).heartbeatPeriodSecs;
  const slot = await c.conn.getSlot("confirmed");
  const now = (await c.conn.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);
  let onDuty = false, window: number | null = null;
  const next = n(cfg.nextWindowIndex);
  if (role === "keeper" && next > 0) {
    window = next - 1;
    const w: any = await c.p.mining.account.miningWindow.fetchNullable(c.a.window(window));
    if (w) {
      const list: PublicKey[] = w.rotationDrawn ? w.rotation.slice(0, n(w.rotationLen)) : w.inheritedRotation.slice(0, n(w.inheritedLen));
      onDuty = list.some((k) => k.equals(signing));
    }
  }
  const beats = op ? BigInt(op.presenceBits.toString()) !== BigInt(0) : false;
  return {
    registered: !!op, status: op ? variant(op.status) : null, stake: op ? n(op.stakeLamports) : 0, required: n(registry.requiredStakeLamports),
    owner: op ? op.withdrawAuthority.toBase58() : null,
    balance: await c.conn.getBalance(signing, "confirmed"),
    heartbeat: beats, heartbeatAgoSecs: beats ? Math.max(0, now - n(op.lastHeartbeatPeriod) * period) : null,
    onDuty, window,
    seasoned: role === "keeper" && keeperSeasoned(op),
    stoodDown: role === "keeper" && keeperStoodDown(op),
    seasonsAt: role === "keeper" && op && !keeperSeasoned(op) && !keeperStoodDown(op) ? n(op.registeredAt) + timingFor(n(cfg.windowDurationSecs)).seasoningSecs : null,
    landed: (await c.conn.getSignaturesForAddress(signing, { limit: 1000 }, "confirmed")).length,
    unlocksAt: op && n(op.unstakeUnlocksAt) > 0 ? n(op.unstakeUnlocksAt) : null, now,
    endpoint: op && role === "indexer" ? String(op.endpoint ?? "") : null,
    ...(op && role === "indexer" ? (() => {
      const nowPeriod = Math.floor(now / period);
      const bits = BigInt(op.reachedBits.toString());
      return {
        reachedNow: presentIn(bits, n(op.lastReachedPeriod), nowPeriod), reachedBefore: presentIn(bits, n(op.lastReachedPeriod), nowPeriod - 1),
        marksNow: n(op.marksPeriod) === nowPeriod ? (op.marks as any[]).length : 0, strikes: n(op.strikeCount),
      };
    })() : { reachedNow: false, reachedBefore: false, marksNow: 0, strikes: 0 }),
    counted: role === "keeper" ? await (async () => {
      // Two tallies, added together at the roll call: ziran-mining's (17A) and the
      // treasury's count of the chores done in the other programs (32B).
      const rec: any = await c.p.mining.account.keeperWork.fetchNullable(c.a.keeperWork(signing));
      const chores: any = await c.p.treasury.account.choreTally.fetchNullable(c.a.choreTally(signing));
      if (!rec && !chores) return null;
      const day = Math.floor(Math.floor(now / period) / 8);
      const at = (r: any, d: number) => (!r ? 0 : d === n(r.day) ? n(r.now) : d === n(r.day) - 1 ? n(r.prev) : 0);
      return { today: at(rec, day) + at(chores, day), before: at(rec, day - 1) + at(chores, day - 1) };
    })() : null,
  };
}

/** What to give as this machine's address (14C): a name or an IP address, nothing else -
 *  no "http://", no port, no path. Returns the cleaned address, or null if it isn't one. */
export function cleanHost(text: string): string | null {
  let h = text.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  const v6 = h.match(/^\[([0-9a-fA-F:]+)\](?::\d+)?$/); // [IPv6] or [IPv6]:port
  if (v6) return v6[1].includes(":") ? `[${v6[1]}]` : null;
  if ((h.match(/:/g) ?? []).length >= 2) return /^[0-9a-fA-F:]+$/.test(h) ? `[${h}]` : null; // a bare IPv6 address
  h = h.replace(/:\d+$/, ""); // name:port or IPv4:port
  return /^[A-Za-z0-9]([A-Za-z0-9.-]{0,98}[A-Za-z0-9])?$/.test(h) ? h : null;
}

/** Whether an indexer's own daemon answers on this machine, and how many wallets it follows. */
export async function indexerHealth(port: number): Promise<{ wallets: number; windowsKnown: number; signing?: string } | null> {
  try {
    const r = await fetch(`${localIndexerUrl(port)}/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? ((await r.json()) as any) : null;
  } catch {
    return null;
  }
}

// ---- removing the operator from the machine --------------------------------------------------

/** The records whose deposit returns to whoever paid it, when they close - and where in each
 *  the payer's address sits. A keeper pays for all four in the course of its work:
 *    - a mining record (or, in a tally window, a wallet's tally) and a wallet's window
 *      record, when the protocol's deposit float is short (closed a window or two later);
 *    - a payout day it opens and the payout entries it adds (closed a day later);
 *    - an accusation it opens against an indexer (closed once decided, or two windows on).
 *  (A mining record's payer comes after a list of varying length, so those are read whole
 *  and sorted here: fine on a practice chain; a busy public network will want it narrowed.) */
export async function recordsPaidBy(c: Chain, signing: PublicKey): Promise<PublicKey[]> {
  const at = (offset: number) => [{ memcmp: { offset, bytes: signing.toBase58() } }];
  const facts: any[] = (await c.p.mining.account.miningFact.all()).filter((f: any) => f.account.rentPayer.equals(signing));
  // 66: a wallet's tally record, the same way (its payer, too, comes after its votes).
  const tallies: any[] = (await c.p.mining.account.walletTally.all()).filter((t: any) => t.account.rentPayer.equals(signing));
  const parts: any[] = await c.p.mining.account.participation.all(at(66)); // after the wallet, the window and its counts
  const days: any[] = await c.p.treasury.account.payoutDay.all(at(77)); // after the role, the day and its totals
  const entries: any[] = await c.p.treasury.account.payoutEntry.all(at(73)); // after the day, the operator and its weight
  const accusations: any[] = await c.p.mining.account.accusation.all(at(40)); // after the accused indexer: the keeper who opened it
  return [...facts, ...tallies, ...parts, ...days, ...entries, ...accusations].map((x) => x.publicKey);
}

/** What is still owed back to a signing key: the open records it paid the deposit for
 *  (recordsPaidBy). Each returns its deposit to that key when it closes, so the key mustn't
 *  be destroyed while any are open. */
export async function owedBack(c: Chain, signing: PublicKey): Promise<{ records: number; lamports: number }> {
  const keys = await recordsPaidBy(c, signing);
  let lamports = 0;
  for (let i = 0; i < keys.length; i += 100) for (const info of await c.conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed")) lamports += info?.lamports ?? 0;
  return { records: keys.length, lamports };
}

/** Closes a keeper's work record (17A) and chore tally (32B) if still open, returning their
 *  deposits to the signing key. Its daemon does this itself once the keeper has left; this
 *  is for a key whose daemon was stopped first. Does nothing while the keeper is still
 *  active. Returns how many it closed. */
export async function closeWorkRecord(c: Chain, signing: Keypair): Promise<number> {
  const keeper = signing.publicKey, keeperOperator = c.a.keeperOperator(keeper);
  let closed = 0;
  const work = c.a.keeperWork(keeper);
  if (await c.conn.getAccountInfo(work, "confirmed")) {
    try {
      await c.p.mining.methods.closeKeeperWork().accounts({ keeper, keeperOperator, work }).signers([signing]).rpc();
      closed++;
    } catch { /* still an active keeper */ }
  }
  const tally = c.a.choreTally(keeper);
  if (await c.conn.getAccountInfo(tally, "confirmed")) {
    try {
      await c.p.treasury.methods.closeChoreTally().accounts({ keeper, keeperOperator, tally }).signers([signing]).rpc();
      closed++;
    } catch { /* still an active keeper */ }
  }
  return closed;
}

/** Sends everything `from` holds to `to`, less the one transaction's fee. Returns what was
 *  sent (0 if there was nothing worth sending). A keeper's work record, if still open, is
 *  closed first, so its deposit goes along. */
export async function sweep(from: Keypair, to: PublicKey): Promise<number> {
  const c = chain(from);
  await closeWorkRecord(c, from);
  const held = await c.conn.getBalance(from.publicKey, "confirmed");
  const lamports = held - 5000;
  if (lamports <= 0) return 0;
  await sendAndConfirmTransaction(c.conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports })), [from], { commitment: "confirmed" });
  return lamports;
}

/** Whether an operator can be removed from this machine now, and if not, why. It can when
 *  it isn't on the chain (never registered, or its owner has withdrawn) and nothing is on
 *  its way back to its signing key. */
export async function removable(c: Chain, record: OperatorRecord): Promise<{ ok: true } | { ok: false; why: string }> {
  const s = await standing(c, record.role, new PublicKey(record.signing));
  if (s.registered) {
    if (s.status === "active") return { ok: false, why: `${record.name} is still active. Its owner leaves and withdraws on the site first; then it can be removed here.` };
    if (s.status === "unstaking") return { ok: false, why: `${record.name} has left, but its stake hasn't been withdrawn yet${s.unlocksAt && s.unlocksAt > s.now ? ` (possible in ${span(s.unlocksAt - s.now)})` : " (possible now)"}. Withdraw on the site first.` };
    // Slashed: its stake is gone and its record stays for good. Nothing more comes of
    // it, so what its signing key still holds can go back to its owner.
    if (s.status !== "slashed") return { ok: false, why: `${record.name} is ${s.status} on the chain.` };
  }
  const owed = await owedBack(c, new PublicKey(record.signing));
  if (owed.records > 0) return { ok: false, why: `${owed.records} record${owed.records === 1 ? "" : "s"} that ${record.name} paid the deposit for ${owed.records === 1 ? "is" : "are"} still open: ${sol(owed.lamports)} returns to its signing address as they close (mining records once their windows have settled, payout records a day after). Its key stays until then - run this again later.` };
  return { ok: true };
}

/** A program's refusal, for the person at the keyboard. */
export function plain(e: any): string {
  const code = errorCode(e);
  const known: Record<string, string> = {
    StakeBelowRequirement: "the stake required went up since it was read",
    StakeBelowFloor: "that is less than the least stake",
    CooldownActive: "the wait before the stake can be withdrawn isn't over yet",
    NotActive: "this operator isn't on the active list (it may have left already)",
    NotUnstaking: "this operator hasn't left yet",
    "already in use": "this signing key is already registered",
    "insufficient lamports": "the key doesn't hold enough SOL for this",
    "insufficient funds": "the key doesn't hold enough SOL for this",
  };
  return known[code] ?? code;
}

// --- a practice chain that was replaced ----------------------------------------------
// An operator's own records (which windows it has settled, which transactions it has
// read) belong to one chain. A practice chain is wiped and started again now and then,
// and the operators on other machines aren't: left alone, a keeper would skip the new
// chain's first windows as "settled long ago". So each daemon remembers which chain its
// records are from - by the chain's first-block hash, which no two chains share - and
// starts them afresh when it finds itself on another.

/** What to do with an operator's records: `before` is the chain they were last used on
 *  (null: never noted), `now` the chain the node is on. Records nobody noted a chain for
 *  are kept on a public network (they can only be that network's) and set aside on a
 *  practice chain (they may be from an earlier one, and a practice chain's are cheap). */
export function recordsVerdict(before: string | null, now: string, hasRecords: boolean): "keep" | "set-aside" {
  if (!hasRecords || before === now) return "keep";
  if (before !== null) return "set-aside";
  return isPracticeChain(now) ? "set-aside" : "keep";
}

/** Run by a daemon before it opens its records. Sets them aside (never deletes them) if
 *  they are another chain's, and notes this chain. */
export async function recordsForThisChain(name: string, log: (text: string) => void): Promise<void> {
  const now = await new Connection(rpcUrl(), "confirmed").getGenesisHash();
  fs.mkdirSync(dataDir(), { recursive: true });
  const note = path.join(dataDir(), `${name}.chain`);
  const before = fs.existsSync(note) ? fs.readFileSync(note, "utf8").trim() || null : null;
  const files = [`${name}.sqlite`, `${name}.sqlite-wal`, `${name}.sqlite-shm`].filter((f) => fs.existsSync(path.join(dataDir(), f)));
  if (recordsVerdict(before, now, files.length > 0) === "set-aside") {
    const aside = path.join(dataDir(), `another-chain-${(before ?? "unnoted").slice(0, 8)}-${Date.now()}`);
    fs.mkdirSync(aside, { recursive: true });
    for (const f of files) fs.renameSync(path.join(dataDir(), f), path.join(aside, f));
    log(`THIS IS A DIFFERENT CHAIN than this operator's records are from (${before ? `they were chain ${before.slice(0, 8)}...'s` : "no chain was noted for them, and this is a practice chain"}; this one is ${now.slice(0, 8)}...): starting its records afresh. The old ones are kept in ${aside}`);
  }
  if (before !== now) fs.writeFileSync(note, now + "\n");
}

// --- an indexer inside WSL (19E) --------------------------------------------------------
// Linux under Windows (WSL) usually sits behind Windows on a private address of its own:
// a keeper on another machine can reach the Windows machine, not the Linux inside it.
// Windows has to pass the indexer's port through, and let it in. Both need Windows'
// administrator rights, which nothing inside WSL has - so the kit prints the commands.

/** What to tell the owner of an indexer inside WSL. `wslIp`: the Linux side's own address;
 *  `winIp`: the Windows machine's address on the home network (null if it couldn't be
 *  found). When the two are the same, WSL shares Windows' address ("mirrored" networking)
 *  and nothing needs passing through - only letting in. */
export function windowsSteps(port: number, wslIp: string, winIp: string | null): string[] {
  const mirrored = winIp !== null && winIp === wslIp;
  const rule = `New-NetFirewallRule -DisplayName "Ziran Protocol indexer ${port}" -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${port} -RemoteAddress LocalSubnet`;
  const hyperv = `New-NetFirewallHyperVRule -Name "ZIRAN-indexer-${port}" -DisplayName "Ziran Protocol indexer ${port}" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts ${port}`;
  const forward = `netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=${port} connectaddress=${wslIp} connectport=${port}`;
  const lines = [
    "This Linux runs inside Windows (WSL). Keepers on other machines reach the WINDOWS machine,",
    `so Windows has to let port ${port} in${mirrored ? "" : " and pass it on to this Linux"}. Nothing here can do that:`,
    "open PowerShell on Windows AS ADMINISTRATOR (right-click, Run as administrator) and paste:",
    "",
  ];
  if (mirrored) lines.push(`  ${rule}`, `  ${hyperv}`, "", "(This WSL shares Windows' own address, so nothing needs passing on.)");
  else lines.push(`  ${forward}`, `  ${rule}`, "",
    `The first line passes port ${port} on to this Linux at ${wslIp}; the second lets the home network in.`,
    "NOTE: this Linux's address changes when Windows or WSL restarts. After a restart, run",
    "  sudo ziran-operator windows",
    "again and paste what it prints (it replaces the first line's old address).");
  lines.push("", winIp
    ? `The address to give keepers is the Windows machine's: ${winIp}`
    : "The address to give keepers is the WINDOWS machine's address on your network (in PowerShell: ipconfig - the IPv4 Address of your Wi-Fi or Ethernet), not this Linux's.");
  lines.push(`To check from another machine on the network:  curl http://${winIp ?? "<the Windows machine's address>"}:${port}/health`);
  return lines;
}
