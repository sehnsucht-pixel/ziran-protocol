// End-to-end check of the operator kit (operator kit, piece 3) on test timing: a fresh
// local chain with its 7 keepers, its indexer, the results server and a simulation of
// users; then an EIGHTH KEEPER and a SECOND INDEXER join the way a person does it with
// deploy/operator.sh, and later leave and withdraw. Everything the kit does on the chain
// is done here by the same functions (daemons/src/operator.ts); only the machine's own
// parts (locking the key, the service) are stood in for by starting the daemons directly.
//
// The SOL is found and sent as the dev will do it: a practice wallet presses the practice
// chain's faucet and sends through the results server's route ("Send SOL").
//
// It checks, against the chain:
//   joining   - what the kit says to send is what registering takes; an underfunded key
//               can't register; after registering the operator is active with the stake
//               required and the withdrawal address named; the withdrawal key is nowhere
//               on the machine; the new keeper heartbeats, comes on duty and votes; the
//               new indexer heartbeats and serves the wallets; the keepers already
//               running pick up the new indexer; windows go on settling with 8 keepers;
//   leaving   - a key that isn't the withdrawal key changes nothing; leaving takes the
//               operator off the active list; withdrawing before the wait is refused;
//               after it, the stake and the record's deposit arrive at the withdrawal
//               address to the lamport; what the signing key had left follows it;
//               windows go on settling with 7 keepers and the protocol isn't paused.
// Writes $TAO_HOME/e2e-operator-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-operator.sh

import { ChildProcess, spawn } from "child_process";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import { connect, dataDir, homeDir, keysDir, loadKeypair, pdas } from "../src/chain";
import {
  OperatorRole, WITHDRAWAL_FEE_MONEY, chain, indexerHealth, indexerUrl, keyToPaste, leave, listIndexer, makeKeys, namesTaken, nextName, nextPort, noteNames,
  owedBack, plain, plan, portsInUse, practiceUsdc, readRecord, register, standing, sweep, withdraw,
} from "../src/operator";
import { daemonLogProblems, launchDashboard, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const PORT = 8781;
const base = `http://127.0.0.1:${PORT}`;
const TIMEOUT_MS = 20 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-operator] ${s}`);

async function main() {
  await setup((s) => log(`setup: ${s}`));
  const payerFile = process.env.TAO_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json");
  const { conn, programs: p } = connect(loadKeypair(payerFile));
  const a = pdas(p);
  const failures: string[] = [];
  const started = Date.now();
  const c = chain();

  const children: ChildProcess[] = [launchIndexer(INDEXER_NAME, 8765, true), ...launchKeepers(keeperNames(), true), launchDashboard(PORT)];
  const simLog = fs.openSync(path.join(homeDir(), "sim.log"), "w");
  const sim: ChildProcess = spawn(
    process.execPath,
    ["-r", "ts-node/register/transpile-only", path.join(__dirname, "..", "..", "sim", "src", "sim.ts"), "--scenario", "quick", "--seed", "2033"],
    { env: { ...process.env, NODE_OPTIONS: "--no-deprecation" }, stdio: ["ignore", simLog, simLog] }
  );
  const settled = async () => Number(((await p.mining.account.protocolConfig.fetch(a.config)) as any).windowsSettled);
  const settledTo = async (target: number, what: string) => {
    while ((await settled()) < target) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error(`timed out waiting for ${what}`);
      await sleep(3000);
    }
  };

  // The dev: a practice wallet that presses the faucet and sends through the route.
  const dev = Keypair.generate();
  const post = async (route: string, body: any) => {
    const r = await fetch(base + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  const devSends = async (to: PublicKey, lamports: number) => {
    while ((await conn.getBalance(dev.publicKey, "confirmed")) < lamports + 5000) {
      const r = await post("/api/practice-sol", { address: dev.publicKey.toBase58() });
      if (r.status !== 200 && r.status !== 429) throw new Error(`the faucet answered ${r.status} ${r.text}`);
      await sleep(5200);
    }
    const info: any = await (await fetch(`${base}/api/practice`)).json();
    const tx = new Transaction({ feePayer: dev.publicKey, recentBlockhash: info.blockhash }).add(SystemProgram.transfer({ fromPubkey: dev.publicKey, toPubkey: to, lamports }));
    tx.sign(dev);
    const r = await post("/api/send", { tx: tx.serialize().toString("base64") });
    if (r.status !== 200) throw new Error(`Send SOL was refused: ${r.status} ${r.text}`);
  };
  const refusal = async (what: string, run: () => Promise<unknown>, says: RegExp) => {
    try {
      await run();
      failures.push(`${what}: went through`);
    } catch (e: any) {
      const text = `${e?.message ?? e} | ${plain(e)}`;
      if (!says.test(text)) failures.push(`${what}: refused, but saying "${text.slice(0, 200)}"`);
    }
  };
  /** Every file under $TAO_HOME (but the chain's own ledger) that contains `text`. */
  const filesHolding = (text: string): string[] => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, f.name);
        if (f.isDirectory()) { if (f.name !== "ledger") walk(full); } else if (f.isFile() && fs.statSync(full).size < 5_000_000 && fs.readFileSync(full).includes(text)) found.push(full);
      }
    };
    walk(homeDir());
    return found;
  };

  const owed: { name: string; key: PublicKey; records: number }[] = [];
  const joined: { role: OperatorRole; name: string; withdrawal: Keypair; child: ChildProcess; stake: number; deposits: number }[] = [];
  try {
    await settledTo(2, "the first two windows to settle");
    log("two windows settled with 7 keepers and 1 indexer; joining");

    for (const role of ["keeper", "indexer"] as OperatorRole[]) {
      // What the person is told.
      const name = nextName(role, namesTaken(homeDir()));
      if (name !== (role === "keeper" ? "keeper-8" : "indexer-2")) failures.push(`the next ${role} would be named ${name}`);
      const pl = await plan(c, role, base);
      const required = Number(((await (role === "keeper" ? p.keeper.account.keeperRegistry.fetch(a.keeperRegistry) : p.indexer.account.indexerRegistry.fetch(a.indexerRegistry))) as any).requiredStakeLamports);
      if (pl.stake !== required || !pl.practice || pl.total !== pl.stake + pl.deposits + pl.running + pl.working) failures.push(`${name}: the plan is ${JSON.stringify(pl)}, the chain requires ${required}`);
      if (role === "keeper" ? pl.working < 1_000_000_000 : pl.working !== 0) failures.push(`${name}: working money is ${pl.working}`);

      // The keys: the signing key on the machine, the withdrawal key nowhere on it.
      const port = role === "indexer" ? nextPort(portsInUse(homeDir())) : undefined;
      const { record, withdrawal } = makeKeys(role, name, port);
      const signing = loadKeypair(path.join(keysDir(), `${name}.json`));
      if (signing.publicKey.toBase58() !== record.signing || withdrawal.publicKey.toBase58() !== record.withdraw || record.state !== "made") failures.push(`${name}: its record is ${JSON.stringify(record)}`);
      const secret = keyToPaste(withdrawal);
      const leaked = [...filesHolding(secret), ...filesHolding(secret.slice(1, 60))];
      if (leaked.length) failures.push(`${name}: the withdrawal key is on the machine, in ${leaked.join(", ")}`);
      await refusal(`${name}: making its keys a second time`, async () => makeKeys(role, name, port), /already made/);

      // Short of what it takes: registering is refused and nothing is staked.
      await devSends(signing.publicKey, pl.stake - 1_000_000);
      await refusal(`${name}: registering with less than the stake`, () => register(record, signing, pl.stake), /insufficient|doesn't hold enough|custom program error: 0x1/);
      if ((await standing(c, role, signing.publicKey)).registered || readRecord(name)!.state !== "made") failures.push(`${name}: registered, or recorded as registered, without the stake`);
      await refusal(`${name}: registering with another key`, () => register(record, Keypair.generate(), pl.stake), /isn't this operator's signing key/);

      // The rest arrives: it holds exactly what the kit asked for, and registers.
      await devSends(signing.publicKey, pl.total - (pl.stake - 1_000_000));
      const before = await conn.getBalance(signing.publicKey, "confirmed");
      if (before !== pl.total) failures.push(`${name}: holds ${before} after the sends, the kit asked for ${pl.total}`);
      await register(record, signing, pl.stake);
      const after = await conn.getBalance(signing.publicKey, "confirmed");
      // Registering took the stake, the deposits and one fee - what the kit said it would.
      if (before - after !== pl.stake + pl.deposits + 5000) failures.push(`${name}: registering took ${before - after} lamports, the kit said ${pl.stake} + ${pl.deposits} + a 5,000 fee`);
      const st = await standing(c, role, signing.publicKey);
      if (!st.registered || st.status !== "active" || st.stake !== pl.stake || st.withdraw !== record.withdraw || readRecord(name)!.state !== "registered") failures.push(`${name}: after registering it stands ${JSON.stringify(st)}`);
      if (role === "keeper" && !(await practiceUsdc(c, signing.publicKey, payerFile))) failures.push(`${name}: wasn't given stand-in USDC`);
      noteNames(homeDir(), readRecord(name)!);
      if (port) listIndexer(homeDir(), port, true);

      // The service (stood in for): the daemon starts with the signing key.
      const child = role === "keeper" ? launchKeepers([name], true)[0] : launchIndexer(name, port!, true);
      joined.push({ role, name, withdrawal, child, stake: pl.stake, deposits: pl.deposits });
      log(`${name} joined: sent ${pl.total} lamports (${pl.stake} stake, ${pl.deposits} deposits, ${pl.running} running, ${pl.working} working), registered, daemon started`);
    }

    // First heartbeat and first duty.
    const from = await settled();
    for (const j of joined) {
      const rec = readRecord(j.name)!;
      const key = new PublicKey(rec.signing);
      let ok = false;
      for (let i = 0; i < 90 && !ok; i++) {
        const st = await standing(c, j.role, key);
        ok = st.heartbeat && (j.role === "keeper" ? st.onDuty : !!(await indexerHealth(rec.port!)));
        if (!ok) await sleep(2000);
      }
      if (!ok) failures.push(`${j.name}: no heartbeat${j.role === "keeper" ? " or never on duty" : " or its daemon doesn't answer"} within 3 minutes`);
    }
    // While they settle: what each keeper is owed back (the deposits it paid for open
    // mining records) is read the way the kit reads it before destroying a key, and
    // checked against a plain reading of every record.
    const setupFile = JSON.parse(fs.readFileSync(path.join(homeDir(), "setup.json"), "utf8"));
    const keeperKeys: PublicKey[] = setupFile.keepers.map((k: any) => new PublicKey(k.signing));
    let owedSeen = 0;
    while ((await settled()) < from + 3) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out waiting for three windows to settle with 8 keepers");
      const parts: any[] = await p.mining.account.participation.all();
      const facts: any[] = await p.mining.account.miningFact.all();
      for (const k of keeperKeys) {
        const o = await owedBack(c, k);
        const again: any[] = await p.mining.account.participation.all();
        const lo = Math.min(parts.length, again.length) === 0 ? 0 : 1;
        const mineBefore = parts.filter((x) => x.account.rentPayer.equals(k)).length + facts.filter((x) => x.account.rentPayer.equals(k)).length;
        owedSeen = Math.max(owedSeen, o.records);
        // Records open and close between the two readings, so they may differ a little -
        // but a keeper with many open records can't read as owed nothing, nor the reverse.
        if ((mineBefore > 20 && o.records === 0) || (mineBefore === 0 && o.records > 20 && lo)) failures.push(`what a keeper is owed back reads ${o.records} records, a plain reading of every record finds ${mineBefore}`);
        if (o.records > 0 && !(o.lamports > 0)) failures.push(`${o.records} records owed back but no lamports`);
      }
      await sleep(4000);
    }
    log(`deposits owed back to keepers, read while 8 were working: up to ${owedSeen} open records for one keeper at a time`);
    {
      const votes = new Database(path.join(dataDir(), "keeper-8.sqlite"), { readonly: true }).prepare("SELECT COUNT(*) n FROM votes WHERE result = 'voted'").get() as any;
      if (!(votes.n > 0)) failures.push("keeper-8 never voted");
      const second = joined.find((j) => j.role === "indexer")!;
      const health = await indexerHealth(readRecord(second.name)!.port!);
      if (!health || !(health.wallets > 0)) failures.push(`indexer-2 answers ${JSON.stringify(health)}`);
      // It reports what the first indexer reports, for a settled window.
      const w = (await settled()) - 1;
      const facts = async (port: number) => ((await (await fetch(`${indexerUrl(port)}/facts?window=${w}`)).json()) as any[]).map((f) => f.signature).sort();
      const [one, two] = [await facts(8765), await facts(readRecord(second.name)!.port!)];
      if (!one.length || one.join() !== two.join()) failures.push(`for window ${w} indexer-1 reports ${one.length} transactions and indexer-2 ${two.length}, not the same ones`);
      // The keepers already running read the new indexer too (its address joined their list).
      const list = JSON.parse(fs.readFileSync(path.join(homeDir(), "indexers.json"), "utf8"));
      if (list.length !== 2) failures.push(`the keepers' list of indexers is ${JSON.stringify(list)}`);
      const state: any = await (await fetch(`${base}/api/state`)).json();
      const names = [...state.keepers, ...state.indexers].map((o: any) => `${o.name}:${o.status}`).sort().join();
      const want = [...keeperNames(), "keeper-8", INDEXER_NAME, "indexer-2"].map((n) => `${n}:active`).sort().join();
      if (names !== want) failures.push(`the results page lists ${names}`);
      if (state.protocol.paused) failures.push("the protocol is paused with 8 keepers");
      log(`with 8 keepers and 2 indexers: 3 more windows settled; keeper-8 voted ${votes.n} times; both indexers report the same ${one.length} transactions for window ${w}; the results page names all ten`);
    }

    // Leaving and withdrawing.
    for (const j of joined) {
      const rec = readRecord(j.name)!;
      const signing = loadKeypair(path.join(keysDir(), `${j.name}.json`));
      await refusal(`${j.name}: leaving with a key that isn't its withdrawal key`, () => leave(rec, Keypair.generate()), /different key/);
      await refusal(`${j.name}: leaving with its signing key`, () => leave(rec, signing), /different key/);
      await refusal(`${j.name}: withdrawing before leaving`, () => withdraw(rec, j.withdrawal), /hasn't left yet|NotUnstaking|doesn't hold enough|insufficient|not found|no record of a prior credit/);
      if ((await standing(c, j.role, signing.publicKey)).status !== "active") failures.push(`${j.name}: a refused leave or withdrawal changed its status`);
      await devSends(j.withdrawal.publicKey, WITHDRAWAL_FEE_MONEY);
      const unlocks = await leave(rec, j.withdrawal);
      let st = await standing(c, j.role, signing.publicKey);
      if (st.status !== "unstaking" || st.unlocksAt !== unlocks || readRecord(j.name)!.state !== "left") failures.push(`${j.name}: after leaving it stands ${JSON.stringify(st)}`);
      await refusal(`${j.name}: withdrawing before the wait is over`, () => withdraw(readRecord(j.name)!, j.withdrawal), /wait before the stake can be withdrawn isn't over/);
      if (j.role === "indexer") listIndexer(homeDir(), rec.port!, false);
      await stopAll([j.child]);
      while ((await standing(c, j.role, signing.publicKey)).now < unlocks) await sleep(1000);
      const got = await withdraw(readRecord(j.name)!, j.withdrawal);
      // The stake and the operator record's deposit, less the one fee. (A keeper's line in
      // the keeper list stays with the list.)
      const recordDeposit = j.role === "keeper" ? j.deposits - 32 * 6960 : j.deposits;
      if (got !== j.stake + recordDeposit - 5000) failures.push(`${j.name}: ${got} lamports arrived at the withdrawal address; the stake ${j.stake} + the record's deposit ${recordDeposit} - a 5,000 fee is ${j.stake + recordDeposit - 5000}`);
      st = await standing(c, j.role, signing.publicKey);
      if (st.registered || readRecord(j.name)!.state !== "withdrawn") failures.push(`${j.name}: after withdrawing it is still registered`);
      // The deposits the keeper paid for mining records come back to its signing key as
      // the records close: the key is only emptied (and, on a real machine, destroyed)
      // once none are open.
      const owedAtWithdrawal = await owedBack(c, signing.publicKey);
      for (let i = 0; i < 150 && (await owedBack(c, signing.publicKey)).records > 0; i++) await sleep(2000);
      const still = await owedBack(c, signing.publicKey);
      if (still.records > 0) failures.push(`${j.name}: ${still.records} records it paid for never closed`);
      owed.push({ name: j.name, key: signing.publicKey, records: owedAtWithdrawal.records });
      const left = await conn.getBalance(signing.publicKey, "confirmed");
      const swept = await sweep(signing, j.withdrawal.publicKey);
      if (swept !== left - 5000 || (await conn.getBalance(signing.publicKey, "confirmed")) !== 0) failures.push(`${j.name}: its signing key held ${left}; ${swept} was sent on and ${await conn.getBalance(signing.publicKey, "confirmed")} is left`);
      const devBefore = await conn.getBalance(dev.publicKey, "confirmed");
      const home = await sweep(j.withdrawal, dev.publicKey);
      if ((await conn.getBalance(dev.publicKey, "confirmed")) - devBefore !== home || (await conn.getBalance(j.withdrawal.publicKey, "confirmed")) !== 0) failures.push(`${j.name}: sending the withdrawn SOL on to the dev's wallet didn't add up`);
      log(`${j.name} left and withdrew: ${got} lamports to the withdrawal address (stake + record deposit - fee), ${swept} more from the signing key, ${home} sent on to the dev's wallet; 4 kinds of request refused`);
    }

    // Back to 7 keepers and 1 indexer, and the protocol carries on.
    const kr: any = await p.keeper.account.keeperRegistry.fetch(a.keeperRegistry);
    const ir: any = await p.indexer.account.indexerRegistry.fetch(a.indexerRegistry);
    if (Number(kr.activeCount) !== 7 || Number(ir.activeCount) !== 1) failures.push(`${kr.activeCount} keepers and ${ir.activeCount} indexers are active after the two left`);
    const then = await settled();
    await settledTo(then + 2, "two windows to settle after the two left");
    if (((await p.mining.account.protocolConfig.fetch(a.config)) as any).paused) failures.push("the protocol is paused");
    // Nothing was stranded: no SOL arrived at a signing key after it was emptied.
    for (const o of owed) {
      const late = await conn.getBalance(o.key, "confirmed");
      if (late !== 0) failures.push(`${o.name}: ${late} lamports arrived at its signing key after the key was emptied`);
    }
    if (!owed.some((o) => o.records > 0)) log("note: no deposits were still owed to keeper-8 when it withdrew (the wait for them wasn't exercised this run)");
    else log(`deposits owed back when withdrawing: ${owed.map((o) => `${o.name} ${o.records} records`).join(", ")}; all returned before the signing keys were emptied, and nothing arrived after`);
    failures.push(...daemonLogProblems([...keeperNames(), INDEXER_NAME]));
    children.forEach((ch, k) => { if (ch.exitCode !== null) failures.push(`daemon ${k} exited`); });
    if (sim.exitCode !== null) failures.push("the simulator exited");

    const report = { result: failures.length === 0 ? "PASS" : "FAIL", failures, minutes: Math.round((Date.now() - started) / 6000) / 10, windowsSettled: await settled() };
    fs.writeFileSync(path.join(homeDir(), "e2e-operator-report.json"), JSON.stringify(report, null, 2));
    log(`${report.result}${failures.length ? ": " + failures.slice(0, 10).join("; ") : ""}`);
    return failures.length === 0;
  } catch (e: any) {
    log(`FAIL: ${e?.message ?? e}${failures.length ? " (and: " + failures.slice(0, 10).join("; ") + ")" : ""}`);
    return false;
  } finally {
    sim.kill("SIGTERM");
    await stopAll([...joined.map((j) => j.child), ...children]);
  }
}

main().then((ok) => process.exit(ok ? 0 : 1));
