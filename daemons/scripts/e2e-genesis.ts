// End-to-end check of a chain that starts with nobody running it (decisions 13N, 13P,
// 19B), on test timing.
//
// The setup initializes the six programs and stops there: no keeper, no indexer, Genesis
// not started. The site and a simulation of users run from the start, as on the tower.
// Then ONE OWNER'S WALLET joins operators from the operator download, the way a person
// does it: the packed command makes each signing key, the wallet presses the faucet and
// sends each key what the site says it takes, each daemon registers itself.
//
// Checked, step by step, against the chain and the daemons' own logs:
//   - with 2 keepers: Genesis is not started, and they say they are waiting for a third;
//   - with 3 keepers and no indexer: not started, and they say no indexer has joined;
//   - with an indexer that is staked and heartbeating but answers at an address where
//     nothing listens: STILL not started (19B) - the program alone would allow it - and
//     the keepers say no indexer answers them;
//   - with the indexer back at its real address: Genesis is started, by exactly one
//     keeper; the others' attempts, if any, cost them nothing;
//   - then the protocol runs by itself: window 0 opens after the countdown, the simulated
//     users are blessed and mine, and three windows settle with attempts confirmed;
//   - a keeper whose records are noted as another chain's sets them aside when it starts
//     (a practice chain that was replaced), keeps the old ones, and carries on working.
// Writes $ZIRAN_HOME/e2e-genesis-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-genesis.sh

import { ChildProcess, execFileSync, spawn } from "child_process";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { connect, homeDir, loadKeypair, pdas, rpcUrl } from "../src/chain";
import { OperatorRecord, OperatorRole, chain, standing } from "../src/operator";
import { launchDashboard, stopAll } from "./launch-keepers";
import { setup } from "./localnet-setup";

const PORT = 8781;
const site = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, "..", "..");
const TIMEOUT_MS = 15 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-genesis] ${s}`);

async function main() {
  execFileSync(path.join(ROOT, "deploy", "package.sh"), { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });

  const made = await setup((s) => log(`setup: ${s}`), false);
  const payerFile = process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json");
  const { conn, programs: p } = connect(loadKeypair(payerFile));
  const a = pdas(p);
  const failures: string[] = [];
  const started = Date.now();
  const c = chain();
  // A step's line says what was found only if nothing was found wrong in it; otherwise it
  // says what was (the run goes on, to find everything, and fails at the end).
  let judged = 0;
  const step = (found: string) => {
    if (failures.length > judged) log(`NOT AS IT SHOULD BE: ${failures.slice(judged).join("; ")}`);
    else log(found);
    judged = failures.length;
  };
  const config = async (): Promise<any> => p.mining.account.protocolConfig.fetch(a.config);
  const phase = async () => Object.keys((await config()).phase)[0];

  // The setup left nobody: no keys, no operators, Genesis not started.
  const kr0: any = await p.keeper.account.keeperRegistry.fetch(a.keeperRegistry);
  const ir0: any = await p.indexer.account.indexerRegistry.fetch(a.indexerRegistry);
  if (made.hot.length || Number(kr0.activeCount) !== 0 || Number(ir0.activeCount) !== 0) failures.push(`the setup left ${kr0.activeCount} keepers and ${ir0.activeCount} indexers`);
  if ((await phase()) !== "preGenesis") failures.push(`the setup left the protocol in ${await phase()}`);
  if (fs.existsSync(path.join(homeDir(), "keys")) && fs.readdirSync(path.join(homeDir(), "keys")).length) failures.push("the setup made signing keys");

  const children: ChildProcess[] = [launchDashboard(PORT, true, "0.0.0.0")];
  const simLog = fs.openSync(path.join(homeDir(), "sim.log"), "w");
  const sim: ChildProcess = spawn(
    process.execPath,
    ["-r", "ts-node/register/transpile-only", path.join(ROOT, "sim", "src", "sim.ts"), "--scenario", "quick", "--seed", "2033"],
    { env: { ...process.env, NODE_OPTIONS: "--no-deprecation" }, stdio: ["ignore", simLog, simLog] }
  );
  const get = async (route: string) => (await fetch(site + route)).json() as Promise<any>;
  const post = async (route: string, body: any) => {
    const r = await fetch(site + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };

  // The owner: one practice wallet for every operator (14G).
  const owner = Keypair.generate();
  let presses = 0;
  const ownerSends = async (to: PublicKey, lamports: number) => {
    while ((await conn.getBalance(owner.publicKey, "confirmed")) < lamports + 5000) {
      const r = await post("/api/practice-sol", { address: owner.publicKey.toBase58() });
      if (r.status === 200) presses++;
      else if (r.status !== 429) throw new Error(`the faucet answered ${r.status} ${r.text}`);
      await sleep(5200);
    }
    const info = await get("/api/practice");
    const tx = new Transaction({ feePayer: owner.publicKey, recentBlockhash: info.blockhash }).add(SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: to, lamports }));
    tx.sign(owner);
    const r = await post("/api/send", { tx: tx.serialize().toString("base64") });
    if (r.status !== 200) throw new Error(`Send SOL was refused: ${r.status} ${r.text}`);
  };

  // The machine the operators run on: the unpacked download and a data folder of its own.
  const machine = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-first-"));
  const pkg = path.join(machine, "ziran-operator");
  const home = path.join(machine, "data");
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address ?? "127.0.0.1";
  // 14F: the operators' machine knows the site by its network address, and uses the node
  // the site names for a machine asking from there - never this machine's local address.
  const lanSite = `http://${lan}:${PORT}`, lanNode = `http://${lan}:8899`;
  const env = { PATH: "/usr/bin:/bin", HOME: home, ZIRAN_HOME: home, ZIRAN_RPC: lanNode, ZIRAN_SITE: lanSite, ZIRAN_PUBLIC_HOST: lan, ZIRAN_LOG_FILES: "1", NODE_OPTIONS: "--no-deprecation", ...(process.env.ZIRAN_QUIET_MS ? { ZIRAN_QUIET_MS: process.env.ZIRAN_QUIET_MS } : {}) };
  const packed = (...args: string[]) => execFileSync(path.join(pkg, "bin", "node"), ["lib/operator.js", ...args], { cwd: pkg, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const record = (name: string): OperatorRecord => JSON.parse(fs.readFileSync(path.join(home, "operators", `${name}.json`), "utf8"));

  interface Joined { role: OperatorRole; name: string; signing: PublicKey; child: ChildProcess; logFile: string; start: (extra?: Record<string, string>) => ChildProcess }
  const joined: Joined[] = [];
  const text = (j: Joined) => fs.readFileSync(j.logFile, "utf8");
  /** Makes an operator with the owner's address, starts its daemon, funds it as the site says, waits until it is registered. */
  const join = async (role: OperatorRole, name: string, extra: Record<string, string> = {}): Promise<Joined> => {
    packed("make", "--role", role, "--owner", owner.publicKey.toBase58(), "--key-out", path.join(home, "keys", `${name}.json`));
    const rec = record(name);
    const signing = new PublicKey(rec.signing);
    const logFile = path.join(machine, `${name}.log`);
    const start = (more: Record<string, string> = {}) => {
      const out = fs.openSync(logFile, "a");
      return spawn(path.join(pkg, "bin", "node"), [`lib/${role}.js`, "--name", name], { cwd: pkg, env: { ...env, ...(rec.port ? { ZIRAN_INDEXER_PORT: String(rec.port) } : {}), ...more }, stdio: ["ignore", out, out] });
    };
    const child = start(extra);
    const quoted = await get(`/api/operator-plan?role=${role}`);
    await ownerSends(signing, quoted.total);
    let st = await standing(c, role, signing);
    for (let i = 0; i < 30 && !st.registered; i++) { await sleep(1500); st = await standing(c, role, signing); }
    if (!st.registered || st.status !== "active" || st.owner !== owner.publicKey.toBase58()) failures.push(`${name}: after being funded it stands ${JSON.stringify(st)}`);
    const j = { role, name, signing, child, logFile, start };
    joined.push(j);
    return j;
  };
  /** Waits `secs`, then: Genesis must not have been started, and every keeper must have said `says`. */
  const stillWaiting = async (secs: number, what: string, says: RegExp) => {
    await sleep(secs * 1000);
    if ((await phase()) !== "preGenesis") failures.push(`${what}: Genesis was started`);
    for (const k of joined.filter((j) => j.role === "keeper")) {
      if (!says.test(text(k))) failures.push(`${what}: ${k.name} doesn't say what it is waiting for (${says})`);
      if (/did start Genesis|GENESIS STARTED/.test(text(k))) failures.push(`${what}: ${k.name} says it started Genesis`);
    }
    const shown = await get("/api/state");
    if (shown.protocol.phase !== "preGenesis") failures.push(`${what}: the site shows the protocol in ${shown.protocol.phase}`);
  };

  try {
    for (let i = 0; i < 60; i++) { try { await get("/api/network"); break; } catch { await sleep(1000); } }
    const manifest = await get("/api/download");
    fs.writeFileSync(path.join(machine, manifest.file), Buffer.from(await (await fetch(`${site}/download/${manifest.file}`)).arrayBuffer()));
    execFileSync("tar", ["xzf", manifest.file], { cwd: machine });
    fs.mkdirSync(home, { recursive: true });
    // 14F: asked at its network address, the site names the node at that address (not
    // the local one it uses itself); asked locally, the local one. And the node answers
    // there (a practice node listens on all its machine's addresses) - checked from the
    // operators' side, as the installer does.
    if (lan === "127.0.0.1") failures.push("this machine has no network address: the open-chain part of the check can't run");
    const [asLan, asLocal] = [await (await fetch(`${lanSite}/api/network`)).json() as any, await get("/api/network")];
    if (asLan.rpc !== lanNode || asLocal.rpc !== rpcUrl()) failures.push(`the site names the node as ${asLan.rpc} to a machine asking at ${lanSite}, and ${asLocal.rpc} to this one`);
    const told = packed("site", "--site", lanSite);
    if (!told.includes(`rpc=${lanNode}`) || !/^reach=1$/m.test(told)) failures.push(`the packed command, asking the site at its network address, read: ${told.replace(/\s+/g, " ")}`);
    const dead = packed("site", "--site", lanSite, "--rpc", `http://${lan}:9`);
    if (!/^reach=0$/m.test(dead)) failures.push("the packed command says a node that isn't there answers");
    step(`the node answers at this machine's network address: the site names it as ${asLan.rpc} to the operators' machine, and it answers there`);
    // The site, with nobody running the chain yet: it answers, and shows nobody.
    const empty = await get("/api/state");
    if (empty.keepers.length || empty.indexers.length || empty.protocol.phase !== "preGenesis") failures.push(`before anyone joined the site shows ${empty.keepers.length} keepers, ${empty.indexers.length} indexers, ${empty.protocol.phase}`);
    step("the chain is set up with nobody running it; the site answers and shows no operators");

    // --- two keepers: not enough ------------------------------------------------------
    await join("keeper", "keeper-1");
    await join("keeper", "keeper-2");
    await stillWaiting(15, "with 2 keepers", /Genesis not started yet: 2 of the 3 keepers needed are active/);
    step("2 keepers joined: Genesis not started, and both say they wait for a third");

    // --- three keepers, no indexer ----------------------------------------------------
    await join("keeper", "keeper-3");
    await stillWaiting(15, "with 3 keepers and no indexer", /Genesis not started yet: no indexer has joined and recorded its address yet/);
    step("3 keepers, no indexer: Genesis not started, and they say no indexer has joined");

    // --- an indexer that is staked and heartbeats, but can't be read (19B) --------------
    const nowhere = "http://127.0.0.1:9";
    const ix = await join("indexer", "indexer-1", { ZIRAN_INDEXER_URL: nowhere });
    const stand = () => standing(c, "indexer", ix.signing);
    for (let i = 0; i < 60 && (await stand()).endpoint !== nowhere; i++) await sleep(1000);
    if ((await stand()).endpoint !== nowhere) failures.push("the indexer didn't record the address it was given");
    await stillWaiting(25, "with an indexer nobody can read", /Genesis not started yet: no indexer answers this keeper with signed reports yet/);
    const st = await stand();
    if (!st.heartbeat) failures.push("the unreadable indexer never sent a heartbeat (the check needs it staked AND heartbeating)");
    const ir: any = await p.indexer.account.indexerRegistry.fetch(a.indexerRegistry);
    const kr: any = await p.keeper.account.keeperRegistry.fetch(a.keeperRegistry);
    if (Number(kr.activeCount) !== 3 || Number(ir.activeCount) !== 1) failures.push(`the registries count ${kr.activeCount} keepers and ${ir.activeCount} indexers`);
    step("3 keepers and a staked, heartbeating indexer that answers nowhere: the program would allow Genesis; no keeper started it, and they say no indexer answers them");

    // --- the indexer where keepers can read it: Genesis starts ---------------------------
    await stopAll([ix.child]);
    ix.child = ix.start();
    let began = 0;
    for (let i = 0; i < 90 && (await phase()) === "preGenesis"; i++) await sleep(1000);
    if ((await phase()) !== "genesis") throw new Error(`with 3 keepers and an indexer that answers, Genesis wasn't started within 90 seconds (the protocol is in ${await phase()})`);
    began = Date.now();
    await sleep(8000);
    const keepers = joined.filter((j) => j.role === "keeper");
    const starters = keepers.filter((k) => /GENESIS STARTED by this keeper/.test(text(k)));
    if (starters.length !== 1) failures.push(`${starters.length} keepers say they started Genesis (${starters.map((k) => k.name).join(", ") || "none"})`);
    const failed = keepers.filter((k) => /start Genesis: FAILED/.test(text(k)));
    if (failed.length) failures.push(`${failed.map((k) => k.name).join(", ")} logged a failed attempt to start Genesis`);
    const cfg0 = await config();
    if (cfg0.genesisStartsAt.toNumber() <= 0) failures.push("Genesis has no start time");
    step(`Genesis started by ${starters.map((k) => k.name).join(", ")}, ${Math.round((began - started) / 1000)} s into the run; nobody else's attempt failed`);

    // --- and the protocol runs by itself ------------------------------------------------
    const settled = async () => Number((await config()).windowsSettled);
    while ((await settled()) < 3) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error(`timed out waiting for three windows to settle (${await settled()} settled)`);
      for (const j of joined) if (j.child.exitCode !== null) throw new Error(`${j.name} exited`);
      await sleep(3000);
    }
    const cfg = await config();
    // 74B: windows counted one wallet at a time keep no attempt total of their own (70A); the
    // site adds each one up from its wallets' payout records - read from there (it may take a
    // moment to see the third window settle).
    const perWindow = async () => {
      const ws: any[] = [];
      for (const i of [0, 1, 2]) ws.push(await p.mining.account.miningWindow.fetch(a.window(i)));
      if (ws.every((w) => !w.tallies)) return ws.map((w) => Number(w.factsConfirmed));
      const h: any = await fetch(`http://127.0.0.1:${PORT}/api/history`).then((r) => r.json()).catch(() => null);
      return [0, 1, 2].map((i) => Number((h?.windows ?? []).find((x: any) => x.idx === i)?.facts ?? 0));
    };
    let confirmed = await perWindow();
    for (let k = 0; k < 20 && confirmed.reduce((x, y) => x + y, 0) < 10; k++) { await sleep(3000); confirmed = await perWindow(); }
    if (Number(cfg.blessedWalletCount) < 5) failures.push(`only ${cfg.blessedWalletCount} wallets were blessed`);
    if (confirmed.reduce((x, y) => x + y, 0) < 10) failures.push(`only ${confirmed.join(" + ")} attempts were confirmed in windows 0-2`);
    if (cfg.paused) failures.push("the protocol is paused");
    for (const k of keepers) {
      const s = await standing(c, "keeper", k.signing);
      if (!s.heartbeat || !s.counted || s.counted.today + s.counted.before === 0) failures.push(`${k.name}: ${JSON.stringify({ heartbeat: s.heartbeat, counted: s.counted })}`);
    }
    if (!(await stand()).reachedNow && !(await stand()).reachedBefore) failures.push("the indexer isn't marked reached");
    const shown = await get("/api/state");
    if (shown.keepers.length !== 3 || shown.indexers.length !== 1 || shown.protocol.phase !== "genesis") failures.push(`the site shows ${shown.keepers.length} keepers, ${shown.indexers.length} indexers, ${shown.protocol.phase}`);
    step(`three windows settled with 3 keepers and 1 indexer, all one wallet's: ${cfg.blessedWalletCount} wallets blessed, ${confirmed.join(" + ")} attempts confirmed; the faucet was pressed ${presses} times`);

    // --- the treasury's SOL becomes USDC through the practice exchange (13Q, 20E) ---------
    // These keepers were handed nothing: no stand-in USDC exists that wasn't bought at the
    // exchange. One of them borrows the queued SOL, sells it there mid-transaction, and
    // hands the treasury its USDC; the ZIRAN/USDC pool then opens.
    const treasury = async (): Promise<any> => p.treasury.account.treasury.fetch(a.treasury);
    const usdcMint: PublicKey = (await treasury()).usdcMint;
    if (!usdcMint.equals(a.exchangeUsdc)) failures.push("the treasury's USDC isn't the practice exchange's stand-in");
    const convertBy = Date.now() + 6 * 60 * 1000;
    const usdcPoolOpen = async () => !!((await p.amm.account.pool.fetchNullable(a.pool(usdcMint))) as any)?.open;
    while ((Number((await treasury()).conversionsDone) < 1 || !(await usdcPoolOpen())) && Date.now() < convertBy) await sleep(3000);
    const tr = await treasury();
    const ex: any = await p.exchange.account.exchange.fetch(a.exchange);
    if (Number(tr.conversionsDone) < 1) failures.push("no keeper converted the treasury's SOL to USDC");
    else {
      if (!(await usdcPoolOpen())) failures.push("the ZIRAN/USDC pool never opened");
      const done = keepers.filter((k) => /did convert:/.test(text(k)));
      if (!done.length) failures.push("no keeper's log says it did a conversion");
      // What the treasury got is at least 99% of the SOL's value at $150, and the exchange
      // paid 99.7%: the difference is with the keepers who converted, as stand-in USDC.
      const [solIn, usdcGot] = [BigInt(tr.solConverted.toString()), BigInt(tr.usdcReceived.toString())];
      const value = (solIn * BigInt(150_000_000)) / BigInt(1_000_000_000);
      if (usdcGot < (value * BigInt(99)) / BigInt(100) || usdcGot > value) failures.push(`the treasury got ${usdcGot} USDC units for ${solIn} lamports (worth ${value})`);
      let kept = BigInt(0);
      for (const k of keepers) {
        const acct = await conn.getTokenAccountsByOwner(k.signing, { mint: usdcMint }, "confirmed");
        for (const x of acct.value) kept += BigInt((await conn.getTokenAccountBalance(x.pubkey, "confirmed")).value.amount);
      }
      const paid = (value * BigInt(997)) / BigInt(1000);
      if (kept <= BigInt(0) || kept > paid - usdcGot + BigInt(Number(tr.conversionsDone))) failures.push(`the keepers hold ${kept} stand-in USDC units after converting; the exchange paid about ${paid} and the treasury took ${usdcGot}`);
      if (BigInt(ex.solTaken.toString()) < solIn) failures.push("the exchange took in less SOL than the treasury converted");
      step(`a keeper converted ${Number(solIn) / 1e9} SOL through the practice exchange (${done.map((k) => k.name).join(", ")}): the treasury got ${Number(usdcGot) / 1e6} USDC, the keepers kept ${Number(kept) / 1e6} (${(Number(kept) * 100 / Number(value)).toFixed(2)}% of its value), and the ZIRAN/USDC pool opened`);
    }

    // --- the operators' cost counters reach the site, signed (21A) ------------------------
    // These operators share no folder with the site: it knows their lookups only because
    // each sends them, signed with its operator key. (Before: an empty cost panel.)
    let costs: any = null;
    for (let i = 0; i < 40; i++) { costs = await get("/api/costs"); if (costs.ready && costs.measured?.keeper?.operators === 3 && costs.measured?.indexer?.operators === 1) break; await sleep(3000); }
    if (!costs?.ready || costs.measured?.keeper?.operators !== 3 || costs.measured?.indexer?.operators !== 1) failures.push(`the site's cost figures cover ${JSON.stringify(costs?.measured ?? costs?.why)} - not the 3 keepers and 1 indexer that report to it`);
    else if (!(costs.operators ?? []).every((o: any) => o.lookups > 0)) failures.push(`an operator's lookups read 0 on the site: ${JSON.stringify(costs.operators)}`);
    // The site takes nothing unsigned, and nothing from a key that isn't an operator's.
    const { signReading } = await import("../src/meter");
    const fake = { name: "keeper-9", role: "keeper" as const, since: 1, at: Math.floor(Date.now() / 1000), lookups: { getSlot: 1 }, sent: 0 };
    const bare = await post("/api/cost-reading", { by: keepers[0].signing.toBase58(), reading: JSON.stringify(fake), sig: "" });
    if (bare.status !== 400) failures.push(`an unsigned cost reading in a keeper's name was answered ${bare.status}`);
    const outsider = await post("/api/cost-reading", JSON.parse(signReading(Keypair.generate(), fake)));
    if (outsider.status !== 403) failures.push(`a cost reading signed by a key that isn't an operator's was answered ${outsider.status}`);
    const saidUse = packed("status", "--name", keepers[0].name);
    if (!/node lookups\s+/.test(saidUse)) failures.push(`the kit's status says nothing of node lookups: ${saidUse.replace(/\s+/g, " ").slice(0, 300)}`);
    step(`the site's cost figures cover the 3 keepers and the indexer, from the counters each sends signed; an unsigned reading and an outsider's are refused; status has a "node lookups" line`);

    // --- the operators' alerts reach the site with their readings (23L) ------------------
    // The keeper that started Genesis alerted it on its own machine; the site has it only
    // because the alert travelled in that keeper's signed reading - once, however many
    // readings went since.
    const isOurs = (x: any) => x.key === "genesis-started" && keepers.some((k) => k.signing.toBase58() === x.operator);
    let seen: any[] = [];
    for (let i = 0; i < 30; i++) { seen = ((await get("/api/alerts")) as any[]).filter(isOurs); if (seen.length) break; await sleep(2000); }
    await sleep(12_000); // more readings go: the alert must not come again
    seen = ((await get("/api/alerts")) as any[]).filter(isOurs);
    if (seen.length !== 1) failures.push(`the site's alerts hold the keepers' "Genesis has started" ${seen.length} times (should be once): ${JSON.stringify(seen).slice(0, 300)}`);
    else if (!keepers.some((k) => seen[0].from === k.name) && !/…/.test(String(seen[0].from))) failures.push(`the operator's alert on the site isn't named by operator: ${JSON.stringify(seen[0])}`);
    step(`the keeper's "Genesis has started" alert reached the site in its signed reading, once, named as ${seen[0]?.from}`);

    // --- a practice chain that was replaced: records noted as another chain's -----------
    const k3 = keepers[2];
    await stopAll([k3.child]);
    const data = path.join(home, "data");
    const note = path.join(data, "keeper-3.chain");
    const real = fs.readFileSync(note, "utf8").trim();
    if (real !== (await conn.getGenesisHash())) failures.push(`keeper-3 noted its records as chain ${real}`);
    const sizeBefore = fs.statSync(path.join(data, "keeper-3.sqlite")).size;
    fs.writeFileSync(note, "SomeEarlierPracticeChain1111111111111111111\n");
    k3.child = k3.start();
    let aside: string | undefined;
    for (let i = 0; i < 30 && !aside; i++) { await sleep(1000); aside = fs.readdirSync(data).find((f) => f.startsWith("another-chain-SomeEarl")); }
    if (!aside) failures.push("keeper-3 didn't set its records aside when they were noted as another chain's");
    else if (!fs.existsSync(path.join(data, aside, "keeper-3.sqlite")) || fs.statSync(path.join(data, aside, "keeper-3.sqlite")).size < sizeBefore) failures.push("the records set aside aren't the old ones, whole");
    if (!/THIS IS A DIFFERENT CHAIN/.test(text(k3))) failures.push("keeper-3 doesn't say it found itself on a different chain");
    if (fs.readFileSync(note, "utf8").trim() !== real) failures.push("keeper-3 didn't note the chain it is on now");
    // Started again on the same chain: nothing is set aside a second time.
    await sleep(3000);
    await stopAll([k3.child]);
    k3.child = k3.start();
    const target = (await settled()) + 2;
    while ((await settled()) < target) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out waiting for two more windows after keeper-3 started afresh");
      await sleep(3000);
    }
    if (fs.readdirSync(data).filter((f) => f.startsWith("another-chain-")).length !== 1) failures.push("records were set aside again on the same chain");
    const s3 = await standing(c, "keeper", k3.signing);
    if (!s3.heartbeat || s3.heartbeatAgoSecs! > 30) failures.push(`keeper-3 with fresh records: last heartbeat ${s3.heartbeatAgoSecs} s ago`);
    if ((await config()).paused) failures.push("the protocol is paused after keeper-3 started afresh");
    step(`keeper-3, its records noted as another chain's: set them aside (kept in ${aside}), said so, and two more windows settled`);

    for (const j of joined) {
      if (j.child.exitCode !== null) failures.push(`${j.name} exited`);
      const bad = text(j).split("\n").filter((l) => /tick failed|heartbeat check failed|fact voting failed|watcher check failed/.test(l));
      if (bad.length) failures.push(`${j.name} logged ${bad.length} failed checks of its own, e.g. ${bad[0].slice(0, 160)}`);
    }
    if (sim.exitCode !== null) failures.push("the simulator exited");

    const report = { result: failures.length === 0 ? "PASS" : "FAIL", failures, minutes: Math.round((Date.now() - started) / 6000) / 10, windowsSettled: await settled(), startedBy: starters.map((k) => k.name) };
    fs.writeFileSync(path.join(homeDir(), "e2e-genesis-report.json"), JSON.stringify(report, null, 2));
    log(`${report.result}${failures.length ? ": " + failures.slice(0, 10).join("; ") : ""}`);
    return failures.length === 0;
  } catch (e: any) {
    log(`FAIL: ${e?.message ?? e}${failures.length ? " (and: " + failures.slice(0, 10).join("; ") + ")" : ""}`);
    return false;
  } finally {
    sim.kill("SIGTERM");
    await stopAll([...joined.map((j) => j.child), ...children]);
    if (process.env.ZIRAN_KEEP_E2E !== "1") fs.rmSync(machine, { recursive: true, force: true });
    else log(`kept: ${machine}`);
  }
}

main().then((ok) => process.exit(ok ? 0 : 1));
