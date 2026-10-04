// Joining and leaving as an operator (operator kit, piece 3; decisions 10V-10Y, 11B-11J).
//
// What `deploy/operator.sh` does on a machine, step by step, the same on a practice chain
// as it will be on devnet and mainnet:
//   join      - makes the operator's two keys: the SIGNING key, which stays on this machine
//               and which the daemon uses every day, and the WITHDRAWAL key, which is shown
//               once to be saved somewhere else and is not kept here (10X);
//             - reads from the chain what must be staked, and says exactly how much SOL to
//               send to the signing key (the stake, the deposits Solana holds for the new
//               records, and running money for fees - 11G);
//             - waits until that SOL has arrived (the operator sends it himself - 10Y);
//             - registers; then the service is started and its first heartbeat and first
//               duty are watched for.
//   leave     - with the withdrawal key pasted back in (11D): takes the operator off duty
//               and starts the wait before its stake can be taken out.
//   withdraw  - with the withdrawal key again, once the wait is over: the stake and the
//               record's deposit go to the withdrawal key's address, and what is left in the
//               signing key follows it.
//
// Nothing here needs systemd or root: deploy/operator.sh does those parts (locking the
// signing key to the machine, the service). The end-to-end check
// (daemons/scripts/e2e-operator.ts) drives these same functions against a real chain.

import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { TOKEN_PROGRAM_ID, connect, errorCode, homeDir, keysDir, listedKeepers, loadKeypair, pdas } from "./chain";
import { ataIx } from "./cranks";
import { isPracticeChain } from "./relay";
import { timingFor } from "./timing";

export type OperatorRole = "keeper" | "indexer";

/** What the kit remembers about an operator it set up: never the withdrawal key itself. */
export interface OperatorRecord {
  role: OperatorRole;
  name: string;
  /** The signing key's address. */
  signing: string;
  /** The withdrawal key's address (only the address). */
  withdraw: string;
  /** An indexer's port on this machine. */
  port?: number;
  state: "made" | "registered" | "left" | "withdrawn";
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

// ---- plain rules (no chain; tests/operator.ts) ---------------------------------------------

/** A name the services can carry: "keeper-8", "indexer-2", or the operator's own choice. */
export function nameProblem(role: OperatorRole, name: string, taken: string[]): string | null {
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(name)) return "a name is 2 to 31 lowercase letters, digits and dashes, starting with a letter";
  if (!name.startsWith(`${role}-`)) return `a ${role}'s name starts with "${role}-" (the services are told apart by it)`;
  if (taken.includes(name)) return `the name ${name} is already in use on this machine`;
  return null;
}

/** The next free name of the usual kind: keeper-8 after keeper-1..7. */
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

/** Running money (11G): about 30 days of transaction fees at the measured rate, never less
 *  than 0.05 SOL, rounded up to a hundredth. `feesSolPerDay` is per production day
 *  (/api/costs); `pace` is how many times faster than production this chain's clock runs,
 *  since a fast practice chain spends a production day's fees in a fraction of a real day. */
export const RUNNING_DAYS = 30;
export const RUNNING_FLOOR_LAMPORTS = 50_000_000;
export function runningMoney(feesSolPerDay: number | null, pace: number): number {
  const measured = feesSolPerDay && feesSolPerDay > 0 ? Math.ceil(feesSolPerDay * Math.max(1, pace) * RUNNING_DAYS * 100) * 10_000_000 : 0;
  return Math.max(RUNNING_FLOOR_LAMPORTS, measured);
}

/** Working money, keepers only. A keeper pays the deposit for each mining record it is
 *  first to report, when the protocol's own deposit float is short, and gets it back as
 *  the records close a window or two later; a keeper without it can't vote (found in this
 *  kit's first rehearsal: a keeper given fee money alone ran dry inside five windows).
 *  Two windows of the measured attempts, each at one record's deposit; never less than
 *  1 SOL nor more than 3. */
export const WORKING_FLOOR_LAMPORTS = 1_000_000_000;
export const WORKING_CAP_LAMPORTS = 3_000_000_000;
export function workingMoney(attemptsPerWindow: number | null, recordDeposit: number): number {
  const measured = attemptsPerWindow && attemptsPerWindow > 0 ? Math.ceil((2 * attemptsPerWindow * recordDeposit) / 10_000_000) * 10_000_000 : 0;
  return Math.min(WORKING_CAP_LAMPORTS, Math.max(WORKING_FLOOR_LAMPORTS, measured));
}

/** A key pasted back in: the 64 numbers shown at joining (the form of a Solana key file).
 *  Null if it isn't one. */
export function keyFromPaste(text: string): Keypair | null {
  try {
    const numbers = JSON.parse(text.trim());
    if (!Array.isArray(numbers) || numbers.length !== 64 || numbers.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const kp = Keypair.fromSecretKey(Uint8Array.from(numbers));
    return kp;
  } catch {
    return null;
  }
}

export const keyToPaste = (k: Keypair) => JSON.stringify(Array.from(k.secretKey));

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

/** Adds an operator's name to the machine's list of names (setup.json), which the results
 *  page reads; and an indexer's address to the list keepers read (indexers.json). */
export function noteNames(home: string, r: OperatorRecord) {
  const file = path.join(home, "setup.json");
  let setup: any = {};
  try { setup = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* a machine with no local setup */ }
  const key = r.role === "keeper" ? "keepers" : "indexers";
  const list: any[] = (setup[key] ?? []).filter((x: any) => x.name !== r.name);
  list.push({ name: r.name, signing: r.signing, cold: r.withdraw });
  setup[key] = list;
  fs.writeFileSync(file, JSON.stringify(setup, null, 2));
}

export const indexerUrl = (port: number) => `http://127.0.0.1:${port}`;

export function listIndexer(home: string, port: number, on: boolean) {
  const file = path.join(home, "indexers.json");
  let urls: string[] = [];
  try { urls = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* none yet */ }
  urls = urls.filter((u) => u !== indexerUrl(port));
  if (on) urls.push(indexerUrl(port));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(urls, null, 2));
  fs.renameSync(tmp, file);
}

/** The ports of indexers this machine already lists. */
export function portsInUse(home: string): number[] {
  try {
    return (JSON.parse(fs.readFileSync(path.join(home, "indexers.json"), "utf8")) as string[]).map((u) => Number(new URL(u).port)).filter((n) => n > 0);
  } catch {
    return [];
  }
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
   *  list): returned with the stake when it is withdrawn, except the list's line. */
  deposits: number;
  /** Money for transaction fees (runningMoney). */
  running: number;
  /** A keeper's working money (workingMoney); 0 for an indexer. */
  working: number;
  /** Whether `running` came from measured figures or is the floor. */
  measured: boolean;
  total: number;
  /** This chain's rhythm. */
  windowSecs: number;
  heartbeatSecs: number;
  practice: boolean;
}

/** What joining takes right now, read from the chain (and, for running money, from the
 *  results server's measured costs if one answers at `costsUrl`). */
export async function plan(c: Chain, role: OperatorRole, costsUrl: string | null): Promise<Plan> {
  const cfg: any = await c.p.mining.account.protocolConfig.fetchNullable(c.a.config);
  if (!cfg) throw new Error("this node doesn't have the TAO protocol on it (no protocol record found) - check the node's address");
  const registry: any = await registryAccount(c, role).fetch(registryOf(c, role));
  const stake = n(registry.requiredStakeLamports);
  const recordBytes: number = operatorAccount(c, role).size;
  const deposits = (await c.conn.getMinimumBalanceForRentExemption(recordBytes)) + (role === "keeper" ? (await c.conn.getMinimumBalanceForRentExemption(32)) - (await c.conn.getMinimumBalanceForRentExemption(0)) : 0);
  const windowSecs = n(cfg.windowDurationSecs);
  let fees: number | null = null, pace = 1, attemptsPerWindow: number | null = null;
  if (costsUrl) {
    try {
      const costs: any = await (await fetch(`${costsUrl.replace(/\/$/, "")}/api/costs`, { signal: AbortSignal.timeout(4000) })).json();
      if (costs?.ready) {
        fees = costs.atThisSize?.[role]?.feesSol ?? null;
        pace = costs.stretch?.pace ?? 1;
        if (costs.stretch?.chainSecs > 0) attemptsPerWindow = costs.stretch.facts / (costs.stretch.chainSecs / costs.stretch.windowSecs);
      }
    } catch { /* no results server here: the floor */ }
  }
  const running = runningMoney(fees, pace);
  const working = role === "keeper" ? workingMoney(attemptsPerWindow, await c.conn.getMinimumBalanceForRentExemption(c.p.mining.account.miningFact.size)) : 0;
  return {
    role, stake, deposits, running, working, measured: running > RUNNING_FLOOR_LAMPORTS, total: stake + deposits + running + working,
    windowSecs, heartbeatSecs: timingFor(windowSecs).heartbeatPeriodSecs, practice: isPracticeChain(await c.conn.getGenesisHash()),
  };
}

/** The names of operators this machine already knows: its key files, its kit records and
 *  the names in setup.json. */
export function namesTaken(home: string): string[] {
  const names = new Set<string>();
  for (const dir of [path.join(home, "keys"), path.join(home, "operators")]) {
    try { for (const f of fs.readdirSync(dir)) if (f.endsWith(".json")) names.add(f.slice(0, -5)); } catch { /* none */ }
  }
  try {
    const setup = JSON.parse(fs.readFileSync(path.join(home, "setup.json"), "utf8"));
    for (const x of [...(setup.keepers ?? []), ...(setup.indexers ?? []), ...(setup.indexer ? [setup.indexer] : [])]) if (x?.name) names.add(x.name);
  } catch { /* none */ }
  return [...names];
}

// ---- joining -----------------------------------------------------------------------------------

/** Makes the two keys. The signing key is written to $TAO_HOME/keys/<name>.json (deploy/
 *  operator.sh then locks it to the machine and deletes that file); the withdrawal key is
 *  returned to be shown once, and only its address is kept. */
export function makeKeys(role: OperatorRole, name: string, port?: number): { record: OperatorRecord; withdrawal: Keypair } {
  const existing = readRecord(name);
  if (existing) throw new Error(`${name} was already made on this machine (its record is in ${recordFile(name)})`);
  const file = path.join(keysDir(), `${name}.json`);
  if (fs.existsSync(file)) throw new Error(`a key file for ${name} already exists (${file})`);
  fs.mkdirSync(keysDir(), { recursive: true, mode: 0o700 });
  const signing = Keypair.generate(), withdrawal = Keypair.generate();
  fs.writeFileSync(file, keyToPaste(signing), { mode: 0o600 });
  const record: OperatorRecord = { role, name, signing: signing.publicKey.toBase58(), withdraw: withdrawal.publicKey.toBase58(), state: "made", ...(port ? { port } : {}) };
  writeRecord(record);
  return { record, withdrawal };
}

/** Waits until `address` holds `lamports`. `tick` is told what has arrived so far, each time
 *  it changes. Returns false if `giveUp` says to stop first. */
export async function waitForFunds(c: Chain, address: PublicKey, lamports: number, tick: (held: number) => void, giveUp: () => boolean = () => false): Promise<boolean> {
  let last = -1;
  for (;;) {
    const held = await c.conn.getBalance(address, "confirmed");
    if (held !== last) tick(held);
    last = held;
    if (held >= lamports) return true;
    if (giveUp()) return false;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** Registers the operator: its signing key stakes `stake` and names the withdrawal address. */
export async function register(record: OperatorRecord, signing: Keypair, stake: number): Promise<string> {
  if (signing.publicKey.toBase58() !== record.signing) throw new Error("that isn't this operator's signing key");
  const c = chain(signing);
  const me = signing.publicKey;
  const accounts: any = { authority: me, registry: registryOf(c, record.role), operator: operatorOf(c, record.role, me), systemProgram: SystemProgram.programId };
  if (record.role === "keeper") accounts.keeperList = c.a.keeperList;
  const sig = await prog(c, record.role).methods.register(new anchor.BN(stake), new PublicKey(record.withdraw)).accounts(accounts).signers([signing]).rpc();
  writeRecord({ ...record, state: "registered" });
  return sig;
}

/**
 * Practice chains only: a keeper fills the treasury's SOL-to-USDC conversions from stand-in
 * USDC of its own (on mainnet it will route through Jupiter instead). The practice chain's
 * setup gives each of its keepers some; this gives a joining keeper the same, if the key
 * that made the stand-in USDC is on this machine (`payerFile`). Returns whether it did.
 */
export async function practiceUsdc(c: Chain, keeper: PublicKey, payerFile: string): Promise<boolean> {
  if (!isPracticeChain(await c.conn.getGenesisHash()) || !fs.existsSync(payerFile)) return false;
  const payer = loadKeypair(payerFile);
  const treasury: any = await c.p.treasury.account.treasury.fetch(c.a.treasury);
  const usdc: PublicKey = treasury.usdcMint;
  const mint = await c.conn.getAccountInfo(usdc);
  // A token mint keeps its authority at bytes 4-36 (after a 4-byte "there is one" marker).
  if (!mint || mint.data.readUInt32LE(0) !== 1 || !new PublicKey(mint.data.subarray(4, 36)).equals(payer.publicKey)) return false;
  const data = Buffer.alloc(9);
  data.writeUInt8(7, 0); // MintTo
  data.writeBigUInt64LE(BigInt(1_000_000) * BigInt(1_000_000), 1); // 1,000,000 stand-in USDC, as the setup gives
  const ata = anchor.utils.token.associatedAddress({ mint: usdc, owner: keeper });
  await sendAndConfirmTransaction(c.conn, new Transaction().add(
    ataIx(payer.publicKey, keeper, usdc),
    new TransactionInstruction({
      programId: TOKEN_PROGRAM_ID,
      keys: [{ pubkey: usdc, isSigner: false, isWritable: true }, { pubkey: ata, isSigner: false, isWritable: true }, { pubkey: payer.publicKey, isSigner: true, isWritable: false }],
      data,
    })
  ), [payer], { commitment: "confirmed" });
  return true;
}

// ---- how it stands -----------------------------------------------------------------------------

export interface Standing {
  registered: boolean;
  status: string | null;
  stake: number;
  required: number;
  withdraw: string | null;
  /** The signing key's SOL. */
  balance: number;
  /** Whether a heartbeat has landed since it registered, and how long ago the last was. */
  heartbeat: boolean;
  heartbeatAgoSecs: number | null;
  /** A keeper: whether it is on duty in the newest window, and which window that is. */
  onDuty: boolean;
  window: number | null;
  /** Transactions its signing key has landed (up to 1,000 counted). */
  landed: number;
  /** When its stake can be withdrawn (unstaking only), and the chain's time now. */
  unlocksAt: number | null;
  now: number;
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
    withdraw: op ? op.withdrawAuthority.toBase58() : null,
    balance: await c.conn.getBalance(signing, "confirmed"),
    heartbeat: beats, heartbeatAgoSecs: beats ? Math.max(0, now - n(op.lastHeartbeatPeriod) * period) : null,
    onDuty, window,
    landed: (await c.conn.getSignaturesForAddress(signing, { limit: 1000 }, "confirmed")).length,
    unlocksAt: op && n(op.unstakeUnlocksAt) > 0 ? n(op.unstakeUnlocksAt) : null, now,
  };
}

/** Whether an indexer's own daemon answers on this machine, and how many wallets it follows. */
export async function indexerHealth(port: number): Promise<{ wallets: number; windowsKnown: number } | null> {
  try {
    const r = await fetch(`${indexerUrl(port)}/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? ((await r.json()) as any) : null;
  } catch {
    return null;
  }
}

// ---- leaving -----------------------------------------------------------------------------------

/** What the withdrawal key needs for its own transactions' fees (11E): the operator sends it
 *  this from his wallet before leaving. */
export const WITHDRAWAL_FEE_MONEY = 10_000_000;
/** The least it can go ahead with: two transactions' fees, and the deposit an address must keep. */
export const WITHDRAWAL_FEE_LEAST = 1_000_000;

function checkWithdrawalKey(record: OperatorRecord, key: Keypair) {
  if (key.publicKey.toBase58() !== record.withdraw) throw new Error(`that key's address is ${key.publicKey.toBase58()}, but ${record.name}'s withdrawal address is ${record.withdraw} - it is a different key`);
}

/** Takes the operator off duty and starts the wait (begin_unstake), signed by its
 *  withdrawal key. Returns when the stake can be withdrawn (chain time). */
export async function leave(record: OperatorRecord, withdrawal: Keypair): Promise<number> {
  checkWithdrawalKey(record, withdrawal);
  const c = chain(withdrawal);
  const signing = new PublicKey(record.signing);
  const accounts: any = { withdrawAuthority: withdrawal.publicKey, registry: registryOf(c, record.role), operator: operatorOf(c, record.role, signing) };
  if (record.role === "keeper") {
    // The keeper last in the list moves into the leaving keeper's place.
    const listed = await listedKeepers(c.conn, c.p, c.a.keeperList);
    const last = listed[listed.length - 1];
    accounts.keeperList = c.a.keeperList;
    accounts.movedOperator = last && !last.equals(signing) ? c.a.keeperOperator(last) : null;
  }
  await prog(c, record.role).methods.beginUnstake().accounts(accounts).signers([withdrawal]).rpc();
  writeRecord({ ...record, state: "left" });
  const op: any = await operatorAccount(c, record.role).fetch(operatorOf(c, record.role, signing));
  return n(op.unstakeUnlocksAt);
}

/** Takes the stake out, once the wait is over: it and the record's deposit go to the
 *  withdrawal key's address. Returns what arrived there. */
export async function withdraw(record: OperatorRecord, withdrawal: Keypair): Promise<number> {
  checkWithdrawalKey(record, withdrawal);
  const c = chain(withdrawal);
  const before = await c.conn.getBalance(withdrawal.publicKey, "confirmed");
  await prog(c, record.role).methods.withdraw()
    .accounts({ withdrawAuthority: withdrawal.publicKey, registry: registryOf(c, record.role), operator: operatorOf(c, record.role, new PublicKey(record.signing)) })
    .signers([withdrawal]).rpc();
  writeRecord({ ...record, state: "withdrawn" });
  return (await c.conn.getBalance(withdrawal.publicKey, "confirmed")) - before;
}

/** Sends everything `from` holds to `to`, less the one transaction's fee. Returns what was
 *  sent (0 if there was nothing worth sending). */
export async function sweep(from: Keypair, to: PublicKey): Promise<number> {
  const c = chain(from);
  const held = await c.conn.getBalance(from.publicKey, "confirmed");
  const lamports = held - 5000;
  if (lamports <= 0) return 0;
  await sendAndConfirmTransaction(c.conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports })), [from], { commitment: "confirmed" });
  return lamports;
}

/** What is still owed back to a signing key: the mining records it paid the deposit for
 *  that haven't closed yet. Each returns its deposit to that key when it closes, so the key
 *  mustn't be destroyed while any are open. (Reads every open mining record: fine on a
 *  practice chain; a busy public network will want this narrowed.) */
export async function owedBack(c: Chain, signing: PublicKey): Promise<{ records: number; lamports: number }> {
  const facts: any[] = (await c.p.mining.account.miningFact.all()).filter((f: any) => f.account.rentPayer.equals(signing));
  // A participation record keeps its payer 66 bytes in (after the wallet, the window and its counts).
  const parts: any[] = await c.p.mining.account.participation.all([{ memcmp: { offset: 66, bytes: signing.toBase58() } }]);
  const keys: PublicKey[] = [...facts, ...parts].map((x) => x.publicKey);
  let lamports = 0;
  for (let i = 0; i < keys.length; i += 100) for (const info of await c.conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed")) lamports += info?.lamports ?? 0;
  return { records: keys.length, lamports };
}

/** A program's refusal, for the person at the keyboard. */
export function plain(e: any): string {
  const code = errorCode(e);
  const known: Record<string, string> = {
    StakeBelowRequirement: "the stake required went up since it was read - run it again",
    StakeBelowFloor: "that is less than the least stake",
    CooldownActive: "the wait before the stake can be withdrawn isn't over yet",
    NotActive: "this operator isn't on the active list (it may have left already)",
    NotUnstaking: "this operator hasn't left yet - run 'leave' first",
    "already in use": "this signing key is already registered",
    "insufficient lamports": "the key doesn't hold enough SOL for this",
    "insufficient funds": "the key doesn't hold enough SOL for this",
  };
  return known[code] ?? code;
}
