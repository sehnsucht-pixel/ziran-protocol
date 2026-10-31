// End-to-end check of the operator kit on test timing: a fresh local chain with its 7
// keepers, its indexer, the site (the results server) and a simulation of users; then a
// STRANGER'S keeper and indexer, run from the operator download itself.
//
// It goes the way a newcomer goes (decisions 11P-11X):
//   - the download is built, and the site serves it with the checksum it states;
//   - it is unpacked into a folder of its own, with a data folder of its own - nothing
//     shared with the chain's own daemons but the site's address and the node's;
//   - the packed command makes each operator's signing key, with the owner's WALLET
//     ADDRESS only; the packed daemons start and wait;
//   - the owner's practice wallet presses the faucet and sends each signing address what
//     the site says it takes, through the site's route (Send SOL);
//   - each daemon registers ITSELF once that has arrived, naming the owner's wallet.
// Checked against the chain: not registered while short of the stake; registered within
// seconds of being funded, with the stake required and the owner named; registering took
// what the site said; the keeper heartbeats, comes on duty and votes, finding the indexers
// by the addresses they record on the chain (13A); the indexer records its own address -
// this machine's network address, not the local one - and reports the same transactions
// as the chain's own; windows settle with 8 keepers. Then THE CHAIN'S OWN INDEXER IS
// STOPPED for two whole windows: facts must still be confirmed, read from the stranger's
// indexer alone (on 2026-10-06 they were not: no keeper was reading it); the site and
// the keepers' logs say which indexer doesn't answer, once. Then the owner's wallet
// leaves and withdraws THROUGH THE SITE, with the transactions the Keepers page builds
// (a stranger's wallet can't; not before the wait): the stake and
// the record's deposit arrive at the owner's wallet to the lamport; the operators can be
// removed only then, and only once nothing more is on its way back to their keys; what the
// keys held goes to the owner; nothing arrives at them afterwards; the indexer that left
// is no longer read; 7 keepers and 1 indexer carry on.
// Writes $ZIRAN_HOME/e2e-operator-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-operator.sh

import { ChildProcess, execFileSync, spawn } from "child_process";
import { createHash } from "crypto";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import Database from "better-sqlite3";
import { connect, homeDir, loadKeypair, pdas, rpcUrl } from "../src/chain";
import { readIndexer } from "../src/reports";
import { appModule } from "../src/appcode";
import { OperatorRecord, OperatorRole, chain, indexerHealth, localIndexerUrl as indexerUrl, owedBack, plain, plan, recordsPaidBy, removable, standing, sweep } from "../src/operator";
import { daemonLogProblems, launchDashboard, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const PORT = 8781;
const site = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, "..", "..");
const TIMEOUT_MS = 25 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-operator] ${s}`);

async function main() {
  // The download, built as update.sh builds it.
  execFileSync(path.join(ROOT, "deploy", "package.sh"), { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });

  await setup((s) => log(`setup: ${s}`));
  const payerFile = process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json");
  const { conn, programs: p } = connect(loadKeypair(payerFile));
  const a = pdas(p);
  const failures: string[] = [];
  const started = Date.now();
  const c = chain();

  const children: ChildProcess[] = [launchIndexer(INDEXER_NAME, 8765, true), ...launchKeepers(keeperNames(), true), launchDashboard(PORT)];
  const simLog = fs.openSync(path.join(homeDir(), "sim.log"), "w");
  const sim: ChildProcess = spawn(
    process.execPath,
    ["-r", "ts-node/register/transpile-only", path.join(ROOT, "sim", "src", "sim.ts"), "--scenario", "quick", "--seed", "2033"],
    { env: { ...process.env, NODE_OPTIONS: "--no-deprecation" }, stdio: ["ignore", simLog, simLog] }
  );
  const settled = async () => Number(((await p.mining.account.protocolConfig.fetch(a.config)) as any).windowsSettled);
  const settledTo = async (target: number, what: string) => {
    while ((await settled()) < target) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error(`timed out waiting for ${what}`);
      await sleep(3000);
    }
  };
  const get = async (route: string) => (await fetch(site + route)).json() as Promise<any>;
  const post = async (route: string, body: any) => {
    const r = await fetch(site + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };

  // The owner: a practice wallet that presses the faucet and sends through the site's route.
  const owner = Keypair.generate();
  const ownerSends = async (to: PublicKey, lamports: number) => {
    while ((await conn.getBalance(owner.publicKey, "confirmed")) < lamports + 5000) {
      const r = await post("/api/practice-sol", { address: owner.publicKey.toBase58() });
      if (r.status !== 200 && r.status !== 429) throw new Error(`the faucet answered ${r.status} ${r.text}`);
      await sleep(5200);
    }
    const info = await get("/api/practice");
    const tx = new Transaction({ feePayer: owner.publicKey, recentBlockhash: info.blockhash }).add(SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: to, lamports }));
    tx.sign(owner);
    const r = await post("/api/send", { tx: tx.serialize().toString("base64") });
    if (r.status !== 200) throw new Error(`Send SOL was refused: ${r.status} ${r.text}`);
  };
  // Leaving and withdrawing, as the Keepers page does them: the app's own code builds the
  // transaction (app/src/tx.ts), the wallet signs it, and the site's route passes it on.
  const { leaveInstruction, withdrawStakeInstruction, transactionOf } = appModule("tx");
  const viaSite = async (who: Keypair, build: (info: any, me: PublicKey) => any) => {
    const info = await get("/api/practice");
    const me = new PublicKey(who.publicKey.toBase58());
    const tx = transactionOf(build(info, me), me, info.blockhash);
    tx.sign(who);
    const r = await post("/api/send", { tx: tx.serialize().toString("base64") });
    if (r.status !== 200) throw new Error(JSON.parse(r.text).error ?? r.text);
  };
  /** Returns when the stake can be withdrawn (chain time). */
  const leave = async (role: OperatorRole, signing: PublicKey, who: Keypair): Promise<number> => {
    await viaSite(who, (info, me) => leaveInstruction(info.programs, role, me, new PublicKey(signing.toBase58()), info.lastKeeper ? new PublicKey(info.lastKeeper) : null));
    return (await standing(c, role, signing)).unlocksAt!;
  };
  /** Returns what arrived at the wallet. */
  const withdraw = async (role: OperatorRole, signing: PublicKey, who: Keypair): Promise<number> => {
    const before = await conn.getBalance(who.publicKey, "confirmed");
    await viaSite(who, (info, me) => withdrawStakeInstruction(info.programs, role, me, new PublicKey(signing.toBase58())));
    return (await conn.getBalance(who.publicKey, "confirmed")) - before;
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

  // The stranger's machine: the unpacked download and a data folder of its own.
  const machine = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-stranger-"));
  const pkg = path.join(machine, "ziran-operator");
  const home = path.join(machine, "data");
  // Its address for keepers (14C): this machine's network address when it has one, as a
  // stranger's would be - so its indexer listens beyond the local address and is read there.
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address ?? "127.0.0.1";
  const strangerEnv = { PATH: "/usr/bin:/bin", HOME: home, ZIRAN_HOME: home, ZIRAN_RPC: rpcUrl(), ZIRAN_SITE: site, ZIRAN_PUBLIC_HOST: lan, ZIRAN_LOG_FILES: "1", NODE_OPTIONS: "--no-deprecation" };
  const packed = (...args: string[]) => execFileSync(path.join(pkg, "bin", "node"), ["lib/operator.js", ...args], { cwd: pkg, env: strangerEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const record = (name: string): OperatorRecord => JSON.parse(fs.readFileSync(path.join(home, "operators", `${name}.json`), "utf8"));

  const joined: { role: OperatorRole; name: string; signing: PublicKey; child: ChildProcess; logFile: string; stake: number; deposits: number; port?: number }[] = [];
  const emptied: { name: string; key: PublicKey }[] = [];
  try {
    // The site serves the download it describes.
    for (let i = 0; i < 60; i++) { try { await get("/api/network"); break; } catch { await sleep(1000); } }
    const manifest = await get("/api/download");
    const served = Buffer.from(await (await fetch(`${site}/download/${manifest.file}`)).arrayBuffer());
    const sum = createHash("sha256").update(served).digest("hex");
    if (sum !== manifest.sha256 || served.length !== manifest.bytes) failures.push(`the download served is ${served.length} bytes with checksum ${sum}; the site states ${manifest.bytes} and ${manifest.sha256}`);
    if ((await fetch(`${site}/download/manifest.json`)).status !== 404 || (await fetch(`${site}/download/..%2Fpackage.json`)).status !== 404) failures.push("the download route serves files other than the package");
    fs.writeFileSync(path.join(machine, manifest.file), served);
    execFileSync("tar", ["xzf", manifest.file], { cwd: machine });
    fs.mkdirSync(home, { recursive: true });
    const said = packed("site", "--site", site);
    if (!said.includes(`rpc=${rpcUrl()}`) || !said.includes(`sha256=${manifest.sha256}`) || !said.includes("practice=1")) failures.push(`the packed command read the site's settings as: ${said}`);
    log(`the download: ${(served.length / 1e6).toFixed(1)} MB, version ${manifest.version}, served with the checksum the site states; unpacked into ${machine}`);

    await settledTo(2, "the first two windows to settle");
    log("two windows settled with 7 keepers and 1 indexer; the stranger joins");

    for (const role of ["keeper", "indexer"] as OperatorRole[]) {
      const name = `${role}-1`; // the stranger's own machine has no operators yet
      // The command needs the owner's wallet address, and a real one.
      for (const [bad, says] of [[[], /--owner/], [["--owner", "nonsense"], /isn't a wallet address/]] as [string[], RegExp][]) {
        try { packed("make", "--role", role, "--key-out", path.join(home, "keys", `${name}.json`), ...bad); failures.push(`${name}: made with ${bad.join(" ") || "no owner"}`); } catch (e: any) { if (!says.test(String(e.stderr))) failures.push(`${name}: refused ${bad.join(" ") || "no owner"} saying ${String(e.stderr).slice(0, 120)}`); }
      }
      const made = packed("make", "--role", role, "--owner", owner.publicKey.toBase58(), "--key-out", path.join(home, "keys", `${name}.json`)).trim().split(" ");
      const rec = record(name);
      const signing = new PublicKey(rec.signing);
      if (made[0] !== "MADE" || made[1] !== name || made[4] !== rec.signing || rec.owner !== owner.publicKey.toBase58() || loadKeypair(path.join(home, "keys", `${name}.json`)).publicKey.toBase58() !== rec.signing) failures.push(`${name}: made as ${made.join(" ")}, recorded as ${JSON.stringify(rec)}`);
      // An indexer's port: not the one the chain's own indexer already listens on.
      if (role === "indexer" && rec.port !== 8766) failures.push(`${name}: given port ${rec.port} (8765 is taken on this machine)`);
      try { packed("make", "--role", role, "--owner", owner.publicKey.toBase58(), "--name", name, "--key-out", path.join(home, "keys", `${name}-again.json`)); failures.push(`${name}: made a second time`); } catch (e: any) { if (!/already in use/.test(String(e.stderr))) failures.push(`${name}: a second making refused saying ${String(e.stderr).slice(0, 120)}`); }

      // The packed daemon starts with nothing: it waits, registered nowhere.
      const logFile = path.join(machine, `${name}.log`);
      const out = fs.openSync(logFile, "w");
      const child = spawn(path.join(pkg, "bin", "node"), [`lib/${role}.js`, "--name", name], { cwd: pkg, env: { ...strangerEnv, ...(rec.port ? { ZIRAN_INDEXER_PORT: String(rec.port) } : {}) }, stdio: ["ignore", out, out] });

      // What the site says it takes is what the chain requires.
      const quoted = await get(`/api/operator-plan?role=${role}`);
      const mine = await plan(c, role);
      if (quoted.stake !== mine.stake || quoted.deposits !== mine.deposits || quoted.toRegister !== mine.toRegister || quoted.total !== quoted.stake + quoted.deposits + quoted.running + quoted.working || (role === "keeper" ? quoted.working < 1_000_000_000 : quoted.working !== 0))
        failures.push(`${name}: the site quotes ${JSON.stringify(quoted)}; the chain requires stake ${mine.stake}, deposits ${mine.deposits}`);

      // Short of the stake: it stays unregistered, and says what it is waiting for.
      await ownerSends(signing, quoted.stake - 1_000_000);
      await sleep(8000);
      if ((await standing(c, role, signing)).registered) failures.push(`${name}: registered while holding less than the stake`);
      if (child.exitCode !== null) failures.push(`${name}: its daemon exited while waiting to be funded`);
      if (!/not registered yet: waiting for SOL/.test(fs.readFileSync(logFile, "utf8"))) failures.push(`${name}: its log doesn't say it is waiting for SOL`);

      // The rest arrives: it registers itself, naming the owner's wallet.
      await ownerSends(signing, quoted.total - (quoted.stake - 1_000_000));
      let st = await standing(c, role, signing);
      for (let i = 0; i < 20 && !st.registered; i++) { await sleep(1500); st = await standing(c, role, signing); }
      if (!st.registered || st.status !== "active" || st.stake !== quoted.stake || st.owner !== owner.publicKey.toBase58()) failures.push(`${name}: after being funded it stands ${JSON.stringify(st)}`);
      // Registering took the stake, the deposits and little else (its first heartbeat's fee may be in).
      const spent = quoted.total - st.balance;
      // (A keeper starts paying mining records' deposits at once, so only an indexer has an upper bound.)
      // (28B: a keeper that joins after Genesis has started pays the deposit for its line in
      // the duty list when it is seasoned and goes onto it, not when it registers.)
      const line = role === "keeper" ? (await c.conn.getMinimumBalanceForRentExemption(32)) - (await c.conn.getMinimumBalanceForRentExemption(0)) : 0;
      if (spent < quoted.stake + quoted.deposits - line + 5000 || (role === "indexer" && spent > quoted.stake + quoted.deposits + 200_000)) failures.push(`${name}: ${spent} lamports left its signing key on registering; the site said ${quoted.stake} + ${quoted.deposits} and fees`);
      joined.push({ role, name, signing, child, logFile, stake: quoted.stake, deposits: quoted.deposits, port: rec.port });
      log(`${name} joined: made with the owner's address only; sent ${quoted.total} lamports (${quoted.stake} stake, ${quoted.deposits} deposits, ${quoted.running} running, ${quoted.working} working); it registered itself`);
    }

    // First heartbeat and first duty.
    for (const j of joined) {
      // Each window draws 7 of the 8 keepers at random, so a newly seasoned keeper can
      // miss a draw or two: wait through several windows (6 minutes), not just one or two.
      let ok = false;
      const waitFrom = Date.now();
      for (let i = 0; i < 180 && !ok; i++) {
        const st = await standing(c, j.role, j.signing);
        ok = st.heartbeat && (j.role === "keeper" ? st.onDuty : !!(await indexerHealth(j.port!)));
        if (!ok) await sleep(2000);
      }
      if (!ok) failures.push(`${j.name}: no heartbeat${j.role === "keeper" ? " or never on duty" : " or its daemon doesn't answer"} within 6 minutes`);
      else if (j.role === "keeper") log(`${j.name}: heartbeating and on duty ${Math.round((Date.now() - waitFrom) / 1000)} s after it joined`);
      // 28B: it joined after Genesis started, so it was seasoned (24 seconds on this build)
      // before it could be drawn - put on the duty list by its own daemon, which says so.
      if (j.role === "keeper") {
        const said = fs.readFileSync(j.logFile, "utf8");
        if (!/SEASONED: on the duty list/.test(said)) failures.push(`${j.name}: on duty, but its log never says it was seasoned`);
        if (!(await standing(c, "keeper", j.signing)).seasoned) failures.push(`${j.name}: on duty, but not on the duty list`);
      }
    }
    // While three windows settle: what each keeper is owed back (the deposits it paid for
    // open mining records) is read the way the kit reads it before destroying a key, and
    // checked against a plain reading of every record.
    const keeperKeys: PublicKey[] = [...JSON.parse(fs.readFileSync(path.join(homeDir(), "setup.json"), "utf8")).keepers.map((k: any) => new PublicKey(k.signing)), joined[0].signing];
    let owedSeen = 0;
    const kinds = { days: 0, entries: 0, checked: 0 };
    // Counted from when the stranger's keeper is on duty, so its votes fall inside them.
    const from = await settled();
    while ((await settled()) < from + 3) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out waiting for three windows to settle with 8 keepers");
      // Every record that remembers who paid its deposit, read plainly.
      const paid: PublicKey[] = [
        ...(await p.mining.account.participation.all()).map((x: any) => x.account.rentPayer),
        ...(await p.mining.account.miningFact.all()).map((x: any) => x.account.rentPayer),
        ...(await p.treasury.account.payoutDay.all()).map((x: any) => x.account.opener),
        ...(await p.treasury.account.payoutEntry.all()).map((x: any) => x.account.rentPayer),
      ];
      kinds.days += (await p.treasury.account.payoutDay.all()).length; kinds.entries += (await p.treasury.account.payoutEntry.all()).length;
      for (const k of keeperKeys) {
        let o = await owedBack(c, k);
        // (The records are found, then their SOL read: one that closes between the two reads
        // counts as a record with nothing in it. Read again before calling that a fault.)
        if (o.records > 0 && !(o.lamports > 0)) o = await owedBack(c, k);
        const mine = paid.filter((x) => x.equals(k)).length;
        owedSeen = Math.max(owedSeen, o.records);
        // Records open and close between the two readings, so they may differ a little -
        // but a keeper with many open records can't read as owed nothing, nor the reverse.
        if ((mine > 20 && o.records === 0) || (mine === 0 && o.records > 20)) failures.push(`what a keeper is owed back reads ${o.records} records, a plain reading of every record finds ${mine}`);
        if (o.records > 0 && !(o.lamports > 0)) failures.push(`${o.records} records owed back but no lamports`);
      }
      // The payout records, which are few and slow to change: the kit's way of finding them
      // (by where the payer sits in the record) must find exactly the ones a plain reading does.
      for (const [name, account, field] of [["payout day", p.treasury.account.payoutDay, "opener"], ["payout entry", p.treasury.account.payoutEntry, "rentPayer"]] as [string, any, string][]) {
        const all: any[] = await account.all();
        if (!all.length) continue;
        const payer: PublicKey = all[0].account[field];
        const plainKeys = all.filter((x) => x.account[field].equals(payer)).map((x) => x.publicKey.toBase58()).sort();
        const found = (await recordsPaidBy(c, payer)).map((x) => x.toBase58());
        const missing = plainKeys.filter((x) => !found.includes(x));
        const again = (await account.all()).map((x: any) => x.publicKey.toBase58());
        if (missing.some((x) => again.includes(x))) failures.push(`a ${name} paid for by ${payer.toBase58()} isn't found by the kit's reading of what that key is owed`);
        else kinds.checked++;
      }
      await sleep(4000);
    }
    {
      const [k, ix] = joined;
      const votes = new Database(path.join(home, "data", `${k.name}.sqlite`), { readonly: true }).prepare("SELECT COUNT(*) n FROM votes WHERE result = 'voted'").get() as any;
      if (!(votes.n > 0)) failures.push("the stranger's keeper never voted (it finds the indexers on the chain)");
      const health = await indexerHealth(ix.port!);
      if (!health || !(health.wallets > 0) || health.signing !== ix.signing.toBase58()) failures.push(`the stranger's indexer answers ${JSON.stringify(health)}`);
      // It reports what the chain's own indexer reports, for a settled window.
      const w = (await settled()) - 1;
      // (Each answer is signed by the indexer giving it, and read only if it is - 15A.)
      const ownSigning: string = JSON.parse(fs.readFileSync(path.join(homeDir(), "setup.json"), "utf8")).indexer.signing;
      const facts = async (port: number, signing: string) => (await readIndexer(indexerUrl(port), signing, w)).facts.map((f) => f.signature).sort();
      const [one, two] = [await facts(8765, ownSigning), await facts(ix.port!, ix.signing.toBase58())];
      const bare: any = await (await fetch(`${indexerUrl(ix.port!)}/facts?window=${w}`)).json();
      if (Array.isArray(bare) || bare.by !== ix.signing.toBase58() || typeof bare.sig !== "string" || bare.facts.some((f: any) => typeof f.sig !== "string")) failures.push("the stranger's indexer gives an answer that isn't signed");
      if (!one.length || one.join() !== two.join()) failures.push(`for window ${w} the chain's indexer reports ${one.length} transactions and the stranger's ${two.length}, not the same ones`);
      // It recorded its own address on the chain - so every keeper reads it (13A).
      const mineUrl = `http://${lan}:${ix.port}`;
      // What the site quotes for an indexer's record is what the chain holds for it (the
      // record is larger since it carries the address).
      const recordInfo = await conn.getAccountInfo(a.indexerOperator(ix.signing), "confirmed");
      const recordRent = await conn.getMinimumBalanceForRentExemption(recordInfo!.data.length);
      if (ix.deposits !== recordRent || recordInfo!.lamports !== recordRent + ix.stake) failures.push(`the indexer's record holds ${recordInfo!.lamports} lamports in ${recordInfo!.data.length} bytes (rent ${recordRent}); the site quoted deposits of ${ix.deposits} and a stake of ${ix.stake}`);
      const onChain = (await standing(c, "indexer", ix.signing)).endpoint;
      if (onChain !== mineUrl) failures.push(`the stranger's indexer recorded "${onChain}" on the chain, not ${mineUrl}`);
      if (!fs.readFileSync(ix.logFile, "utf8").includes(`recorded on the chain: keepers read this indexer at ${mineUrl}`)) failures.push("the stranger's indexer doesn't say its address is recorded");
      if (!/its reports were read \d+ times from/.test(fs.readFileSync(ix.logFile, "utf8"))) failures.push("the stranger's indexer doesn't say its reports were read");
      const net = await get("/api/network");
      if ([...net.indexers].sort().join() !== [indexerUrl(8765), mineUrl].sort().join()) failures.push(`the chain's indexer addresses read ${JSON.stringify(net.indexers)}`);
      if (!/reading 2 indexers: /.test(fs.readFileSync(k.logFile, "utf8"))) failures.push("the stranger's keeper doesn't say it reads 2 indexers");
      // The site's announce route is gone: nobody is listed by asking.
      const gone = await post("/api/indexer-announce", { port: ix.port });
      if (gone.status === 200) failures.push("the site still takes an indexer's announcement");
      const state = await get("/api/state");
      // Counted work (17A): the stranger's keeper opened its work record by itself, its
      // protocol work is counted on it, and the kit's status says so.
      const kp = joined.find((x) => x.role === "keeper")!;
      const work = (await standing(c, "keeper", kp.signing)).counted;
      if (!work || work.today + work.before === 0) failures.push(`${kp.name}: no protocol work counted for its fee refund (${JSON.stringify(work)})`);
      const refundLine = packed("status", "--name", kp.name);
      if (!/fee refund\s+\d+ transactions of protocol work counted so far today/.test(refundLine)) failures.push(`the kit's status for ${kp.name} says nothing of its counted work: ${refundLine.replace(/\s+/g, " ")}`);
      // 46J: and what it was paid against its bills (paid from the payouts' own logs).
      if (!/pay vs costs\s+last 24 hours: paid .+ from \d+ payout days?/.test(refundLine)) failures.push(`the kit's status for ${kp.name} doesn't set its pay against its costs: ${refundLine.replace(/\s+/g, " ")}`);
      if (state.keepers.length !== 8 || state.indexers.length !== 2 || [...state.keepers, ...state.indexers].some((o: any) => o.status !== "active")) failures.push(`the results page lists ${state.keepers.length} keepers and ${state.indexers.length} indexers`);
      if (state.protocol.paused) failures.push("the protocol is paused with 8 keepers");
      for (const o of state.indexers) if (!o.endpoint || !o.readable?.ok) failures.push(`the site shows indexer ${o.name} as ${JSON.stringify({ endpoint: o.endpoint, readable: o.readable })}`);
      log(`with 8 keepers and 2 indexers: 3 more windows settled; the stranger's keeper voted ${votes.n} times; both indexers report the same ${one.length} transactions for window ${w}; the site lists both; up to ${owedSeen} open records owed back to one keeper at a time; payout records found by the kit's reading ${kinds.checked} times`);
      if (kinds.checked === 0) failures.push("no payout record was open while the kit's reading of them could be checked");
    }

    // The chain's own indexer is stopped for two whole windows (the 2026-10-06 finding:
    // the stranger's indexers were heartbeating and being paid while no keeper read them,
    // so stopping the one that was read stopped every vote). The stranger's indexer must
    // carry the network alone.
    {
      const [k, ix] = joined;
      const participantsOf = async (w: number) => Number(((await p.mining.account.miningWindow.fetch(a.window(w))) as any).participants);
      const before = await settled();
      const usual = Math.min(await participantsOf(before - 1), await participantsOf(before - 2));
      await stopAll([children[0]]);
      const firstAlone = Number(((await p.mining.account.protocolConfig.fetch(a.config)) as any).nextWindowIndex);
      log(`the chain's own indexer is stopped; windows ${firstAlone} and ${firstAlone + 1} open and settle with the stranger's indexer alone`);
      await settledTo(firstAlone + 2, "two windows to settle with the chain's own indexer stopped");
      const alone = [await participantsOf(firstAlone), await participantsOf(firstAlone + 1)];
      if (usual > 0 && alone.some((n) => n === 0)) failures.push(`with only the stranger's indexer running, windows ${firstAlone} and ${firstAlone + 1} confirmed attempts from ${alone.join(" and ")} wallets (the two windows before: at least ${usual})`);
      const state = await get("/api/state");
      const shown = (signing: string) => state.indexers.find((o: any) => o.address === signing)?.readable;
      const ownSigning = JSON.parse(fs.readFileSync(path.join(homeDir(), "setup.json"), "utf8")).indexer.signing;
      if (shown(ownSigning)?.ok !== false || !/doesn't answer at/.test(shown(ownSigning)?.why ?? "")) failures.push(`with the chain's indexer stopped the site shows it as ${JSON.stringify(shown(ownSigning))}`);
      if (shown(ix.signing.toBase58())?.ok !== true) failures.push(`with the chain's indexer stopped the site shows the stranger's as ${JSON.stringify(shown(ix.signing.toBase58()))}`);
      // 13D: the keeper says which indexer stopped answering - once, not every second.
      const said = (fs.readFileSync(k.logFile, "utf8").match(/doesn't answer \(/g) ?? []).length;
      if (said < 1 || said > 3) failures.push(`the stranger's keeper said an indexer doesn't answer ${said} times while one was stopped for two windows`);
      if (/only 1 of the 2 indexers answers/.test(fs.readFileSync(k.logFile, "utf8")) === false) failures.push("the stranger's keeper doesn't say it is down to one indexer");
      children[0] = launchIndexer(INDEXER_NAME, 8765, true);
      let back = false;
      for (let i = 0; i < 60 && !back; i++) { back = /answers again/.test(fs.readFileSync(k.logFile, "utf8")); if (!back) await sleep(2000); }
      if (!back) failures.push("the stranger's keeper never said the chain's indexer answers again");
      log(`with the chain's own indexer stopped: windows ${firstAlone} and ${firstAlone + 1} confirmed attempts from ${alone.join(" and ")} wallets (before: at least ${usual}); the site showed it unreachable and the stranger's readable; the keeper said so ${said} time(s); it answers again`);
    }

    // Heartbeating, but where no keeper can reach it - the state the dev's own indexers
    // were in on 2026-10-06, staked and counted for pay with nobody reading them. Since
    // 13M that is not counted: pay needs a majority of the keepers on duty to have
    // reached it. The stranger's indexer is restarted saying it lives at an address
    // where nothing answers; it goes on heartbeating.
    {
      const ix = joined[1];
      const period = (await plan(c, "indexer")).heartbeatSecs;
      const stand = () => standing(c, "indexer", ix.signing);
      let st = await stand();
      if (!(st.reachedNow || st.reachedBefore)) failures.push(`the stranger's indexer, read by every keeper, isn't marked reached: ${JSON.stringify({ now: st.reachedNow, before: st.reachedBefore, marks: st.marksNow })}`);
      const start = (extra: Record<string, string>) => spawn(path.join(pkg, "bin", "node"), ["lib/indexer.js", "--name", ix.name], { cwd: pkg, env: { ...strangerEnv, ZIRAN_INDEXER_PORT: String(ix.port), ...extra }, stdio: ["ignore", fs.openSync(ix.logFile, "a"), fs.openSync(ix.logFile, "a")] });
      const nowhere = "http://127.0.0.1:9";
      await stopAll([ix.child]);
      ix.child = start({ ZIRAN_INDEXER_URL: nowhere });
      for (let i = 0; i < 60 && (await stand()).endpoint !== nowhere; i++) await sleep(1000);
      if ((await stand()).endpoint !== nowhere) failures.push("the restarted indexer didn't record its new address");
      await sleep((4 * period + 4) * 1000); // four whole periods of heartbeats nobody can follow up
      st = await stand();
      if (!st.heartbeat || st.heartbeatAgoSecs! > 2 * period) failures.push(`the unreachable indexer stopped heartbeating (last ${st.heartbeatAgoSecs} s ago)`);
      if (st.reachedNow || st.reachedBefore) failures.push(`an indexer no keeper can reach is still marked reached: ${JSON.stringify({ now: st.reachedNow, before: st.reachedBefore, marks: st.marksNow })}`);
      const shownNow = (await get("/api/state")).indexers.find((o: any) => o.address === ix.signing.toBase58());
      if (shownNow?.readable?.ok !== false || !(shownNow.uptime < shownNow.heartbeatUptime)) failures.push(`the site shows the unreachable indexer as ${JSON.stringify({ readable: shownNow?.readable, uptimeForPay: shownNow?.uptime, heartbeats: shownNow?.heartbeatUptime })}`);
      if (!/NOT COUNTED FOR PAY/.test(fs.readFileSync(ix.logFile, "utf8"))) failures.push("the unreachable indexer's own log doesn't say its periods aren't counted for pay");
      const said = packed("status", "--name", ix.name);
      if (!/NOT BEING READ BY KEEPERS/.test(said) || !/NOT reached - not counted for pay/.test(said)) failures.push(`the kit's status for the unreachable indexer reads: ${said.replace(/\s+/g, " ").slice(0, 400)}`);
      const [payBefore, beatsBefore] = [shownNow?.uptime, shownNow?.heartbeatUptime];
      // Back where keepers can reach it: marked again within a few periods.
      await stopAll([ix.child]);
      ix.child = start({});
      let back = false;
      for (let i = 0; i < 90 && !back; i++) { back = (await stand()).reachedNow; if (!back) await sleep(1000); }
      if (!back) failures.push("back at its real address, the stranger's indexer was never marked reached again");
      log(`an indexer that heartbeats where no keeper can reach it: not marked reached for 4 periods, uptime for pay ${payBefore}% against ${beatsBefore}% by heartbeats alone; its log, the site and the kit's status all say so; reachable again, it is marked again`);
    }

    // The owner leaves and withdraws, through the site as the Keepers page does; then removal.
    const stranger = Keypair.generate();
    await ownerSends(stranger.publicKey, 20_000_000);
    for (const j of joined) {
      const rec = record(j.name);
      const key = loadKeypair(path.join(home, "keys", `${j.name}.json`));
      await refusal(`${j.name}: another wallet leaving it`, () => leave(j.role, j.signing, stranger), /Only the wallet named as this operator's owner/);
      await refusal(`${j.name}: its own signing key leaving it`, () => leave(j.role, j.signing, key), /Only the wallet named as this operator's owner/);
      await refusal(`${j.name}: withdrawing before leaving`, () => withdraw(j.role, j.signing, owner), /hasn't left yet/);
      let can = await removable(c, rec);
      if (can.ok || !/still active/.test(can.why)) failures.push(`${j.name}: removable while active: ${JSON.stringify(can)}`);
      const unlocks = await leave(j.role, j.signing, owner);
      let st = await standing(c, j.role, j.signing);
      if (st.status !== "unstaking" || st.unlocksAt !== unlocks) failures.push(`${j.name}: after leaving it stands ${JSON.stringify(st)}`);
      await refusal(`${j.name}: withdrawing before the wait is over`, () => withdraw(j.role, j.signing, owner), /wait before the stake can be withdrawn isn't over/);
      can = await removable(c, rec);
      if (can.ok || !/hasn't been withdrawn yet/.test(can.why)) failures.push(`${j.name}: removable before its stake is withdrawn: ${JSON.stringify(can)}`);
      await refusal(`${j.name}: another wallet withdrawing it`, () => withdraw(j.role, j.signing, stranger), /Only the wallet named as this operator's owner/);
      while ((await standing(c, j.role, j.signing)).now < unlocks) await sleep(1000);
      const got = await withdraw(j.role, j.signing, owner);
      // The stake and the operator record's deposit, less the one fee. (A keeper's line in
      // the keeper list stays with the list.)
      const recordDeposit = j.role === "keeper" ? j.deposits - 32 * 6960 : j.deposits;
      if (got !== j.stake + recordDeposit - 5000) failures.push(`${j.name}: ${got} lamports arrived at the owner's wallet; the stake ${j.stake} + the record's deposit ${recordDeposit} - a 5,000 fee is ${j.stake + recordDeposit - 5000}`);
      if ((await standing(c, j.role, j.signing)).registered) failures.push(`${j.name}: after withdrawing it is still registered`);
      await stopAll([j.child]);
      // The key is emptied (and, on a real machine, destroyed) only once nothing more is on
      // its way back to it.
      const owedAtWithdrawal = (await owedBack(c, j.signing)).records;
      for (let i = 0; i < 150; i++) {
        can = await removable(c, rec);
        if (can.ok) break;
        if (!/still open/.test(can.why)) { failures.push(`${j.name}: not removable after withdrawing: ${can.why}`); break; }
        await sleep(2000);
      }
      if (!can.ok) failures.push(`${j.name}: never became removable`);
      const left = await conn.getBalance(j.signing, "confirmed");
      const ownerBefore = await conn.getBalance(owner.publicKey, "confirmed");
      // A keeper's work record (17A) is closed by now - by its own daemon when it left -
      // so its deposit is in what the key holds (or `sweep` closes it first, if the
      // daemon never got to it: either way the owner gets it).
      const recordsOf = j.role === "keeper" ? [a.keeperWork(j.signing), a.choreTally(j.signing)] : [];
      const open = (await Promise.all(recordsOf.map((r) => conn.getAccountInfo(r, "confirmed")))).filter((r) => r);
      const workLeft = open.reduce((x, r) => x + r!.lamports, 0);
      if (workLeft > 0) log(`${j.name}: ${open.length} of its work record and chore tally still open at removal; the kit closes them`);
      const swept = await sweep(key, owner.publicKey);
      for (const r of recordsOf) if (await conn.getAccountInfo(r, "confirmed")) failures.push(`${j.name}: its work record or chore tally is still open after it was removed - its deposit is stranded`);
      if (swept !== left + workLeft - 5000 * (1 + open.length) || (await conn.getBalance(j.signing, "confirmed")) !== 0 || (await conn.getBalance(owner.publicKey, "confirmed")) - ownerBefore !== swept) failures.push(`${j.name}: its signing key held ${left}; ${swept} was sent to the owner and ${await conn.getBalance(j.signing, "confirmed")} is left`);
      emptied.push({ name: j.name, key: j.signing });
      log(`${j.name}: the owner left and withdrew ${got} lamports (stake + record deposit - fee); ${owedAtWithdrawal} records were still owed to its key then; once none were, its remaining ${swept} went to the owner; 5 kinds of request refused`);
    }

    // Back to 7 keepers and 1 indexer, and the protocol carries on.
    const kr: any = await p.keeper.account.keeperRegistry.fetch(a.keeperRegistry);
    const ir: any = await p.indexer.account.indexerRegistry.fetch(a.indexerRegistry);
    if (Number(kr.activeCount) !== 7 || Number(ir.activeCount) !== 1) failures.push(`${kr.activeCount} keepers and ${ir.activeCount} indexers are active after the two left`);
    const then = await settled();
    await settledTo(then + 2, "two windows to settle after the two left");
    if (((await p.mining.account.protocolConfig.fetch(a.config)) as any).paused) failures.push("the protocol is paused");
    const net = await get("/api/network");
    if (net.indexers.join() !== indexerUrl(8765)) failures.push(`after the stranger's indexer left, the site still lists ${JSON.stringify(net.indexers)}`);
    // Nothing was stranded: no SOL arrived at a signing key after it was emptied.
    for (const o of emptied) {
      const late = await conn.getBalance(o.key, "confirmed");
      if (late !== 0) failures.push(`${o.name}: ${late} lamports arrived at its signing key after the key was emptied`);
    }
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
    // A failed run keeps the stranger's daemon logs beside the report, to see why.
    if (failures.length) for (const j of joined) try { fs.copyFileSync(j.logFile, path.join(homeDir(), `stranger-${j.name}.log`)); } catch { /* none */ }
    fs.rmSync(machine, { recursive: true, force: true });
  }
}

main().then((ok) => process.exit(ok ? 0 : 1));
