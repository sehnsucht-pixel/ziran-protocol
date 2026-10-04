// The operator kit's questions and answers (operator kit, piece 3): what deploy/operator.sh
// runs for each step. The rules and the chain work are in daemons/src/operator.ts.
//
//   operator.ts join     [--role keeper|indexer] [--name keeper-8] [--rpc http://...]
//   operator.ts watch    --name keeper-8 [--for <seconds>]
//   operator.ts status   [--name keeper-8]
//   operator.ts leave    --name keeper-8
//   operator.ts withdraw --name keeper-8 [--signing-key <file>] [--to <address>]
//
// Anything not given as an option is asked for. The withdrawal key is typed or pasted
// without being shown, is used for the one step, and is never written anywhere.

import { Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as readline from "readline";
import { homeDir, keysDir, loadKeypair, rpcUrl } from "../src/chain";
import {
  OperatorRecord, OperatorRole, WITHDRAWAL_FEE_LEAST, WITHDRAWAL_FEE_MONEY, chain, indexerHealth, keyFromPaste, keyToPaste, leave, listIndexer, makeKeys,
  nameProblem, namesTaken, nextName, nextPort, noteNames, operatorsDir, owedBack, plain, plan, portsInUse, practiceUsdc, readRecord, register, sol, span, standing,
  sweep, waitForFunds, withdraw,
} from "../src/operator";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const say = (text = "") => console.log(text);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One reader for every question. When nobody is at a keyboard (a script, the tests), the
// answers are read as lines from standard input, in order.
const lines: string[] = [];
const waiting: ((line: string) => void)[] = [];
let hidden = false;
let ended = false;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
(rl as any)._writeToOutput = (text: string) => { if (!hidden || text.includes("\n")) (rl as any).output.write(hidden ? "\n" : text); };
rl.on("line", (l) => { const w = waiting.shift(); if (w) w(l); else lines.push(l); });
rl.on("close", () => { ended = true; for (const w of waiting.splice(0)) w(""); });

function ask(question: string, secret = false): Promise<string> {
  process.stdout.write(question);
  hidden = secret;
  return new Promise((resolve) => {
    const done = (l: string) => { hidden = false; resolve(l.trim()); };
    if (lines.length) return done(lines.shift()!);
    if (ended) return done("");
    waiting.push(done);
  });
}

/** The withdrawal key, pasted (not shown) or given as a file's path. */
async function askWithdrawalKey(record: OperatorRecord): Promise<Keypair> {
  for (let tries = 0; tries < 3; tries++) {
    const text = await ask(`Paste ${record.name}'s withdrawal key (the 64 numbers saved at joining; it won't be shown), or the path of a file holding it:\n> `, true);
    const fromFile = text && !text.startsWith("[") && fs.existsSync(text) ? fs.readFileSync(text, "utf8") : text;
    const key = keyFromPaste(fromFile);
    if (!key) { say("That isn't a key: it should be a list of 64 numbers in square brackets."); continue; }
    if (key.publicKey.toBase58() !== record.withdraw) { say(`That is a key, but not this operator's: its address is ${key.publicKey.toBase58()}, and ${record.name}'s withdrawal address is ${record.withdraw}.`); continue; }
    return key;
  }
  throw new Error("no withdrawal key given - nothing was changed");
}

const mustRecord = (name: string | undefined): OperatorRecord => {
  if (!name) throw new Error("say which operator: --name <name>");
  const r = readRecord(name);
  if (!r) throw new Error(`this machine has no operator named ${name} made by this kit (looked in ${operatorsDir()})`);
  return r;
};

async function join() {
  say("Joining the TAO protocol as an operator.\n");
  // 1. The node.
  const rpcGiven = arg("rpc") ?? (await ask(`The Solana node to use [${rpcUrl()}]: `));
  if (rpcGiven) process.env.TAO_RPC = rpcGiven;
  let c = chain();
  try {
    await c.conn.getSlot();
  } catch {
    throw new Error(`no node answers at ${rpcUrl()}`);
  }
  // 2. Keeper or indexer.
  let role = arg("role") as OperatorRole | undefined;
  while (role !== "keeper" && role !== "indexer") {
    role = (await ask("Keeper or indexer? A keeper checks and settles mining and runs the protocol's chores; an indexer reads blessed wallets' transactions and reports them. [keeper/indexer]: ")).toLowerCase() as OperatorRole;
    if (ended && role !== "keeper" && role !== "indexer") throw new Error("no role given");
  }
  // 3. The name.
  const taken = namesTaken(homeDir());
  let name = arg("name");
  let record = name ? readRecord(name) : null;
  if (record && record.role !== role) throw new Error(`${name} is ${record.role === "indexer" ? "an indexer" : "a keeper"} on this machine`);
  while (!record) {
    const suggested = nextName(role, taken);
    name = name ?? ((await ask(`A name for it on this machine [${suggested}]: `)) || suggested);
    const problem = nameProblem(role, name, taken);
    if (!problem) break;
    say(`Not that name: ${problem}.`);
    if (arg("name") || ended) throw new Error(problem);
    name = undefined;
  }
  name = name!;

  const p = await plan(c, role, process.env.TAO_RESULTS_URL ?? "http://127.0.0.1:8780");
  say(`\nThis chain: ${p.practice ? "a practice chain" : "a public Solana network"}, ${span(p.windowSecs)} windows.`);

  if (record?.state === "registered") {
    say(`${name} is already registered. Carrying on from there.`);
    return done(record, rpcGiven);
  }
  if (record && record.state !== "made") throw new Error(`${name} has ${record.state === "left" ? "left" : "withdrawn"} - choose a new name to join again`);

  // 4. The keys.
  if (!record) {
    const port = role === "indexer" ? nextPort(portsInUse(homeDir())) : undefined;
    const made = makeKeys(role, name, port);
    record = made.record;
    say(`
Two keys were made for ${name}.

  The SIGNING key stays on this machine. The daemon uses it every day, and it holds the
  running money. Its address:
      ${record.signing}

  The WITHDRAWAL key is the only key that can take the stake back out, and it receives
  the operator's pay. It is NOT kept on this machine. Save it now, somewhere else - a
  password manager, or a file on another device. It is shown this once:

----- ${name}'s withdrawal key: save everything between these lines -----
${keyToPaste(made.withdrawal)}
----- end of the withdrawal key -----

  Its address (safe to share, kept here): ${record.withdraw}
`);
    for (;;) {
      const a = (await ask("Type  saved  once it is saved somewhere else: ")).toLowerCase();
      if (a === "saved") break;
      if (ended) throw new Error(`the withdrawal key wasn't confirmed as saved. ${name}'s keys were made but nothing was registered; to start over, delete ${path.join(operatorsDir(), `${name}.json`)} and ${path.join(keysDir(), `${name}.json`)}`);
    }
  } else {
    say(`Carrying on with ${name}, made earlier. Signing address ${record.signing}, withdrawal address ${record.withdraw}.`);
  }

  // 5. What to send, and waiting for it.
  const signing = loadKeypair(path.join(keysDir(), `${name}.json`));
  say(`
What ${name} needs before it can register:
    ${sol(p.stake).padEnd(16)} the stake the protocol requires of ${role === "indexer" ? "an indexer" : "a keeper"} today (it comes back when you leave)
    ${sol(p.deposits).padEnd(16)} deposits Solana holds for its records${role === "keeper" ? "" : " (they come back with the stake)"}
    ${sol(p.running).padEnd(16)} running money for transaction fees (${p.measured ? "about 30 days at the rate measured on this chain" : "the least the kit asks for"})
${role === "keeper" ? `    ${sol(p.working).padEnd(16)} working money: a keeper pays the deposits for mining records when the protocol's own float is short, and gets them back as the records close\n` : ""}    ${"-".repeat(16)}
    ${sol(p.total).padEnd(16)} in all

Send at least ${sol(p.total)} to ${name}'s signing address:

    ${record.signing}

${p.practice ? "On this practice chain: in the app, open the wallet sheet, press Send SOL, and paste that address." : "From your own wallet."} This waits until it arrives (Ctrl-C stops the wait; running the same command again carries on).
`);
  await waitForFunds(c, signing.publicKey, p.total, (held) => say(`  ${new Date().toLocaleTimeString()}  the signing address holds ${sol(held)}${held >= p.total ? " - enough" : `, ${sol(p.total - held)} to go`}`));

  // 6. Register (reading the stake again: it can have moved while waiting).
  const now = await plan(c, role, null);
  if (now.stake > p.stake) {
    say(`\nThe stake required went up to ${sol(now.stake)} while waiting.`);
    const more = now.stake + p.total - p.stake;
    await waitForFunds(c, signing.publicKey, more, (held) => say(`  the signing address holds ${sol(held)}; ${sol(more)} is needed now`));
  }
  try {
    const sig = await register(record, signing, now.stake);
    say(`\nRegistered: ${name} staked ${sol(now.stake)}, withdrawal address ${record.withdraw}.\n  transaction ${sig}`);
  } catch (e: any) {
    throw new Error(`the chain refused the registration: ${plain(e)}`);
  }
  record = readRecord(name)!;
  if (role === "keeper" && (await practiceUsdc(c, signing.publicKey, process.env.TAO_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json")))) {
    say("  (practice chain: given stand-in USDC, as this chain's other keepers were, to fill the treasury's conversions)");
  }
  return done(record, rpcGiven);
}

/** Notes the operator's name for the results page, lists an indexer for the keepers, and
 *  tells deploy/operator.sh whom to start. */
function done(record: OperatorRecord, rpcGiven: string) {
  noteNames(homeDir(), record);
  if (record.role === "indexer" && record.port) listIndexer(homeDir(), record.port, true);
  fs.writeFileSync(path.join(operatorsDir(), ".last"), `${record.name} ${record.role} ${record.port ?? "-"} ${rpcGiven || "-"}\n`);
}

async function watch() {
  const record = mustRecord(arg("name"));
  const c = chain();
  const p = await plan(c, record.role, null);
  const limit = Number(arg("for") ?? Math.max(180, 3 * p.windowSecs));
  const signing = new PublicKey(record.signing);
  say(`Watching ${record.name} for its first heartbeat${record.role === "keeper" ? " and its first window on duty" : " and its daemon's answer"} (up to ${span(limit)}; Ctrl-C is safe - 'status' shows the same at any time).`);
  const start = Date.now();
  const first = await standing(c, record.role, signing);
  let beat = false, duty = false, worked = false;
  while ((Date.now() - start) / 1000 < limit) {
    const s = await standing(c, record.role, signing);
    if (!beat && s.heartbeat) { beat = true; say(`  ${new Date().toLocaleTimeString()}  first heartbeat is on the chain`); }
    if (record.role === "keeper") {
      if (!duty && s.onDuty) { duty = true; say(`  ${new Date().toLocaleTimeString()}  on duty for window ${s.window}`); }
      if (duty && !worked && s.landed >= first.landed + 3) { worked = true; say(`  ${new Date().toLocaleTimeString()}  doing its work: ${s.landed - first.landed} transactions landed since the watch began`); }
    } else if (!duty) {
      const h = record.port ? await indexerHealth(record.port) : null;
      if (h) { duty = worked = true; say(`  ${new Date().toLocaleTimeString()}  its daemon answers, following ${h.wallets} blessed wallets`); }
    }
    if (beat && duty && worked) { say(`${record.name} is up and working.`); return 0; }
    await sleep(Math.min(5000, Math.max(1000, p.windowSecs * 20)));
  }
  say(`Not everything was seen in ${span(limit)}: ${[!beat && "no heartbeat yet", !duty && (record.role === "keeper" ? "not yet on duty" : "its daemon doesn't answer"), duty && !worked && "on duty but little work landed yet"].filter(Boolean).join("; ")}. Check again with 'status', and the service's log.`);
  return 3;
}

async function status() {
  const names = arg("name") ? [arg("name")!] : (() => { try { return fs.readdirSync(operatorsDir()).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)); } catch { return []; } })();
  if (!names.length) { say("No operators were set up by this kit on this machine."); return 0; }
  const c = chain();
  for (const name of names.sort()) {
    const r = mustRecord(name);
    const s = await standing(c, r.role, new PublicKey(r.signing));
    say(`${r.name} (${r.role})`);
    say(`  signing address     ${r.signing}   holds ${sol(s.balance)}`);
    say(`  withdrawal address  ${r.withdraw}`);
    if (!s.registered) { say(`  ${r.state === "withdrawn" ? "withdrawn: no longer registered" : "not registered yet"}`); continue; }
    say(`  on the chain        ${s.status}, stake ${sol(s.stake)} (required today: ${sol(s.required)})`);
    say(`  heartbeat           ${s.heartbeat ? `last one ${span(s.heartbeatAgoSecs!)} ago` : "none yet"}`);
    if (r.role === "keeper") say(`  duty                ${s.onDuty ? `on duty for window ${s.window}` : `not on duty for window ${s.window}`}; ${s.landed}${s.landed >= 1000 ? "+" : ""} transactions landed`);
    else say(`  its daemon          ${r.port && (await indexerHealth(r.port)) ? `answers on port ${r.port}` : "doesn't answer"}`);
    if (s.unlocksAt) say(`  leaving             the stake can be withdrawn ${s.unlocksAt <= s.now ? "now" : `in ${span(s.unlocksAt - s.now)}`}`);
  }
  return 0;
}

/** The withdrawal key pays its own fees (11E): waits until it holds enough. */
async function feeMoney(record: OperatorRecord) {
  const c = chain();
  const address = new PublicKey(record.withdraw);
  if ((await c.conn.getBalance(address, "confirmed")) >= WITHDRAWAL_FEE_LEAST) return;
  say(`
The withdrawal key pays the fee for this itself, and its address holds nothing yet.
Send ${sol(WITHDRAWAL_FEE_MONEY)} to the withdrawal address:

    ${record.withdraw}

This waits until it arrives.
`);
  await waitForFunds(c, address, WITHDRAWAL_FEE_LEAST, (held) => say(`  ${new Date().toLocaleTimeString()}  the withdrawal address holds ${sol(held)}`));
}

async function leaveNow() {
  const record = mustRecord(arg("name"));
  const c = chain();
  const s = await standing(c, record.role, new PublicKey(record.signing));
  if (!s.registered) throw new Error(`${record.name} isn't registered on this chain`);
  if (s.status !== "active") throw new Error(`${record.name} is ${s.status}, not active${s.unlocksAt ? ` - its stake can be withdrawn ${s.unlocksAt <= s.now ? "now" : `in ${span(s.unlocksAt - s.now)}`}` : ""}`);
  say(`Leaving: ${record.name} comes off the active list at once and earns no more pay. Its stake of ${sol(s.stake)} can be withdrawn after the protocol's wait. This can't be undone (it can join again as a new operator).`);
  if ((await ask(`Type  leave  to go ahead: `)).toLowerCase() !== "leave") { say("Nothing changed."); return 1; }
  const key = await askWithdrawalKey(record);
  await feeMoney(record);
  let unlocks: number;
  try {
    unlocks = await leave(record, key);
  } catch (e: any) {
    throw new Error(`the chain refused: ${plain(e)}`);
  }
  if (record.role === "indexer" && record.port) listIndexer(homeDir(), record.port, false);
  const now = (await standing(c, record.role, new PublicKey(record.signing))).now;
  say(`\n${record.name} has left. Its stake can be withdrawn in ${span(unlocks - now)} (${new Date(unlocks * 1000).toLocaleString()}), with:  operator.sh withdraw ${record.name}`);
  return 0;
}

async function withdrawNow() {
  let record = mustRecord(arg("name"));
  const c = chain();
  const signing = new PublicKey(record.signing);
  let key: Keypair | null = null;
  if (record.state !== "withdrawn") {
    const s = await standing(c, record.role, signing);
    if (!s.registered) throw new Error(`${record.name} isn't registered on this chain`);
    if (s.status !== "unstaking") throw new Error(`${record.name} hasn't left yet - run 'leave' first`);
    if (s.unlocksAt! > s.now) { say(`Not yet: ${record.name}'s stake can be withdrawn in ${span(s.unlocksAt! - s.now)} (${new Date(s.unlocksAt! * 1000).toLocaleString()}). Nothing changed.`); return 1; }
    key = await askWithdrawalKey(record);
    await feeMoney(record);
    let got: number;
    try {
      got = await withdraw(record, key);
    } catch (e: any) {
      throw new Error(`the chain refused: ${plain(e)}`);
    }
    record = readRecord(record.name)!;
    say(`\nWithdrawn: ${sol(got)} arrived at the withdrawal address (the stake of ${sol(s.stake)} and the record's deposit, less the fee).`);
  } else {
    say(`${record.name}'s stake was withdrawn earlier. Finishing with what its signing key still holds.`);
  }

  // What the signing key still holds follows the stake - but only once nothing more is on
  // its way back to it: the deposits it paid for mining records return as those close, and
  // a destroyed key couldn't be sent them.
  let finished = true;
  const file = arg("signing-key");
  const owed = await owedBack(c, signing);
  if (owed.records > 0) {
    finished = false;
    say(`\n${owed.records} mining record${owed.records === 1 ? "" : "s"} that ${record.name} paid the deposit for ${owed.records === 1 ? "is" : "are"} still open: ${sol(owed.lamports)} returns to its signing address as they close (other keepers close them once their windows have settled). The signing key stays locked on this machine until then. Run this command again later to collect it and remove the key.`);
  } else if (file && fs.existsSync(file)) {
    // With the withdrawal key in hand it goes to the withdrawal address (and on from there,
    // below). On a later run, without that key, it can go straight to an address you name.
    let dest = new PublicKey(record.withdraw);
    const left = await c.conn.getBalance(signing, "confirmed");
    if (!key && left > 5000) {
      const to = arg("to") ?? (await ask(`The signing key holds ${sol(left)}. Send it to which address? Paste one, or press Enter for the withdrawal address: `));
      if (to) { try { dest = new PublicKey(to); } catch { say("That isn't an address: sending it to the withdrawal address."); } }
    }
    const swept = await sweep(loadKeypair(file), dest);
    say(swept ? `The signing key's remaining ${sol(swept)} was sent to ${dest.toBase58() === record.withdraw ? "the withdrawal address too" : dest.toBase58()}.` : "The signing key holds nothing more.");
  } else {
    finished = false;
    say("The signing key wasn't handed over, so what it holds stays where it is.");
  }
  const held = await c.conn.getBalance(new PublicKey(record.withdraw), "confirmed");
  say(`The withdrawal address ${record.withdraw} now holds ${sol(held)}.`);
  if (key) {
    const to = arg("to") ?? (await ask("Send it on to another address? Paste the address, or press Enter to leave it where it is: "));
    if (to) {
      let dest: PublicKey | null = null;
      try { dest = new PublicKey(to); } catch { say("That isn't an address. The SOL stays at the withdrawal address; the saved key still controls it."); }
      if (dest) say(`Sent ${sol(await sweep(key, dest))} to ${dest.toBase58()}.`);
    } else {
      say("It stays there. The withdrawal key you saved controls it.");
    }
  } else {
    say("The withdrawal key you saved controls it.");
  }
  return finished ? 0 : 4;
}

const commands: Record<string, () => Promise<number | void>> = { join, watch, status, leave: leaveNow, withdraw: withdrawNow };

if (require.main === module) {
  const run = commands[process.argv[2] ?? ""];
  if (!run) {
    console.error("usage: operator.ts join | watch --name N | status [--name N] | leave --name N | withdraw --name N");
    process.exit(2);
  }
  run().then((code) => { rl.close(); process.exit(code ?? 0); }).catch((e) => { rl.close(); console.error(`\nSTOPPED: ${e?.message ?? e}`); process.exit(1); });
}
