// What the `ziran-operator` command (deploy/package/ziran-operator) runs for each of its steps.
// The rules and the chain work are in daemons/src/operator.ts. Nothing here asks about
// money and no wallet key is ever typed in: the owner's wallet acts on the site.
//
//   operator.ts make    --role keeper|indexer --owner <wallet address> [--name N] --key-out <file>
//   operator.ts watch   --name N [--for <seconds>]
//   operator.ts status  [--name N]
//   operator.ts removable --name N            (exit 0: yes; 4: not yet, and why)
//   operator.ts sweep   --name N --signing-key <file>
//   operator.ts site    --site <address>      (the site's network settings and its download)
//   operator.ts host    --host <address>      (prints the address cleaned up, or exits 2)

import { PublicKey } from "@solana/web3.js";
import { NATIVE_MINT, isLocalUrl, nodeAnswers } from "../src/chain";
import { paidLately, payoutUsd, pnl, pricesNow } from "../src/pnl";
import { timingFor } from "../src/timing";
import { readableAt } from "../src/reports";
import * as fs from "fs";
import * as net from "net";
import { nodeUse, windowsSteps,
  OperatorRecord, OperatorRole, allRecords, chain, cleanHost, indexerHealth, keyFromText, makeOperator, nameProblem, namesTaken, nextName, nextPort, ownerProblem,
  plan, portsInUse, readRecord, removable, removeRecord, sol, span, standing, sweep,
} from "../src/operator";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const say = (text = "") => console.log(text);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clock = () => new Date().toLocaleTimeString();
/** A moment of chain time, as a date and time in UTC. */
const when = (secs: number) => `${new Date(secs * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;

const mustRecord = (name: string | undefined): OperatorRecord => {
  if (!name) throw new Error("say which operator, by its name");
  const r = readRecord(name);
  if (!r) throw new Error(`this machine has no operator named ${name}${allRecords().length ? ` (it has: ${allRecords().map((x) => x.name).join(", ")})` : ""}`);
  return r;
};

const portFree = (port: number) => new Promise<boolean>((resolve) => {
  const probe = net.createServer();
  probe.once("error", () => resolve(false));
  probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
});

async function make() {
  const role = arg("role") as OperatorRole;
  if (role !== "keeper" && role !== "indexer") throw new Error("say which kind: keeper or indexer");
  const owner = arg("owner");
  const bad = ownerProblem(owner);
  if (bad) throw new Error(bad);
  const name = arg("name") ?? nextName(role, namesTaken());
  const badName = nameProblem(role, name, namesTaken());
  if (badName) throw new Error(badName);
  const keyOut = arg("key-out");
  if (!keyOut) throw new Error("no place given for the signing key");
  // The chain must be there before anything is made.
  const c = chain();
  try {
    await plan(c, role);
  } catch (e: any) {
    throw new Error(`can't read the Ziran Protocol from the node (${process.env.ZIRAN_RPC ?? "no node set"}): ${String(e?.message ?? e).slice(0, 160)}`);
  }
  // An indexer's port: the first from 8765 that this machine's operators don't use and
  // that nothing else on the machine is listening on.
  let port: number | undefined;
  if (role === "indexer") {
    const used = portsInUse();
    for (;;) {
      port = nextPort(used);
      if (await portFree(port)) break;
      used.push(port);
    }
  }
  const record = makeOperator(role, name, owner!, port, keyOut);
  say(`MADE ${record.name} ${record.role} ${record.port ?? "-"} ${record.signing}`);
  return 0;
}

async function watch() {
  const record = mustRecord(arg("name"));
  const c = chain();
  const p = await plan(c, record.role);
  const limit = Number(arg("for") ?? 24 * 3600);
  const signing = new PublicKey(record.signing);
  const start = Date.now();
  let held = -1, registered = false, beat = false, duty = false, answers = false, recorded = 0, landedAtStart = -1;
  while ((Date.now() - start) / 1000 < limit) {
    const s = await standing(c, record.role, signing);
    if (!s.registered) {
      if (s.balance !== held) say(`  ${clock()}  waiting for SOL: the signing address holds ${sol(s.balance)}; it registers itself at ${sol(p.toRegister)}`);
      held = s.balance;
    } else {
      if (!registered) { registered = true; landedAtStart = s.landed; say(`  ${clock()}  registered: stake ${sol(s.stake)}, owner ${s.owner}`); }
      if (!beat && s.heartbeat) { beat = true; say(`  ${clock()}  first heartbeat is on the chain`); }
      if (record.role === "keeper") {
        if (!duty && s.onDuty && s.landed >= landedAtStart + 2) { duty = true; say(`  ${clock()}  on duty for window ${s.window}`); }
        // 28B: a keeper that joined after Genesis started seasons first. Nothing more to
        // watch for today: it is working, and joins the duty list when its time is served.
        else if (!duty && beat && !s.seasoned && s.seasonsAt !== null && s.seasonsAt - s.now > 3 * p.heartbeatSecs) {
          duty = true;
          say(`  ${clock()}  seasoning: it joins the duty list ${when(s.seasonsAt)} (14 days after registering), if it has been running 90% of the time. Until then it heartbeats and does chores, and isn't drawn for duty or paid.`);
        }
      } else if (!duty) {
        const h = record.port ? await indexerHealth(record.port) : null;
        if (h && !answers) { answers = true; say(`  ${clock()}  its daemon answers, following ${h.wallets} blessed wallets`); }
        // Keepers find it by the address in its own record on the chain (13A).
        if (answers && s.endpoint && !recorded) {
          recorded = Date.now();
          const read = await readableAt(s.endpoint, record.signing);
          say(`  ${clock()}  its address is on the chain: keepers read it at ${s.endpoint}`);
          if (!read.ok) say(`  ${clock()}  NOTE: asked from this machine, ${read.why} - until it answers there, keepers can't read it`);
        }
        // 13M: it counts for pay once more than half of the keepers on duty have reached it.
        if (recorded && s.reachedNow) { duty = true; say(`  ${clock()}  the keepers on duty have reached it: this period counts for pay`); }
        else if (recorded && Date.now() - recorded > 3 * p.heartbeatSecs * 1000) {
          duty = true;
          say(`  ${clock()}  NOTE: no majority of the keepers on duty has reached it yet (${s.marksNow} so far this period). It runs and heartbeats, but a period only counts for pay once they do - 'ziran-operator status' shows where it stands.`);
        }
      }
      if (beat && duty) { say(`${record.name} is up and working.`); return 0; }
    }
    await sleep(Math.min(5000, Math.max(1000, p.windowSecs * 20)));
  }
  say(`Stopped watching after ${span(limit)}. 'ziran-operator status' shows how it stands at any time.`);
  return 3;
}

async function status() {
  const records = arg("name") ? [mustRecord(arg("name"))] : allRecords();
  if (!records.length) { say("No operators are set up on this machine yet.  sudo ziran-operator join keeper --owner <your wallet's address>"); return 0; }
  const c = chain();
  for (const r of records) {
    const s = await standing(c, r.role, new PublicKey(r.signing));
    say(`${r.name} (${r.role})`);
    say(`  signing address  ${r.signing}   holds ${sol(s.balance)}`);
    say(`  owner's wallet   ${r.owner}`);
    if (!s.registered) {
      const p = await plan(c, r.role);
      say(`  on the chain     not registered - ${s.balance >= p.toRegister ? "registering now" : `waiting for SOL (registers itself at ${sol(p.toRegister)}; the site shows what to send in all)`}`);
      continue;
    }
    if (s.owner !== r.owner) say(`  NOTE             the chain names ${s.owner} as its withdrawal address, not the owner recorded here`);
    say(`  on the chain     ${s.status}, stake ${sol(s.stake)} (required today: ${sol(s.required)})`);
    say(`  heartbeat        ${s.heartbeat ? `last one ${span(s.heartbeatAgoSecs!)} ago` : "none yet"}`);
    if (r.role === "keeper") {
      if (s.stoodDown) say("  STOOD DOWN       off the duty list: no heartbeat for 8 periods in a row. Not drawn for duty or paid until its daemon runs again - it goes back on with its next heartbeat");
      if (!s.seasoned && s.seasonsAt !== null) say(`  seasoning        ${s.seasonsAt > s.now ? `joins the duty list ${when(s.seasonsAt)} (14 days after registering), if its uptime is at 90% then` : "14 days served; joins the duty list once its uptime over the last 7 days is at 90%"} - not drawn for duty or paid until then`);
      say(`  duty             ${s.onDuty ? `on duty for window ${s.window}` : `not on duty for window ${s.window}`}; ${s.landed}${s.landed >= 1000 ? "+" : ""} transactions landed`);
      // 17A: what the daily fee refund is worked out from.
      say(`  fee refund       ${s.counted ? `${s.counted.today} transactions of protocol work counted so far today, ${s.counted.before} the day before (plus one for each period's heartbeat); refunds are paid to this signing key` : "no work record on the chain yet - its daemon opens one when it starts; until then nothing is counted"}`);
    } else {
      say(`  its daemon       ${r.port && (await indexerHealth(r.port)) ? `answers on port ${r.port}` : "doesn't answer"}`);
      // 13C: is it being read? Keepers find it by the address in its own record on the chain.
      if (s.status === "active") {
        const read = await readableAt(s.endpoint ?? "", r.signing);
        if (read.ok) say(`  keepers read it  at ${s.endpoint} - it answers there${isLocalUrl(s.endpoint!) ? " (this machine's own local address: only keepers on this machine can reach it)" : " (asked from this machine; a keeper elsewhere also needs the port open to it)"}`);
        else say(`  NOT BEING READ BY KEEPERS: ${read.why}`);
        // 13M: pay needs the keepers to have reached it, not only its own heartbeat.
        say(`  reached          ${s.reachedNow ? "this period: counted for pay" : `${s.marksNow} keeper${s.marksNow === 1 ? " has" : "s have"} marked it so far this period (more than half of those on duty are needed)`}; the period before: ${s.reachedBefore ? "reached" : "NOT reached - not counted for pay"}`);
      }
      if (s.status === "slashed") say("  SLASHED          three of its reports were found false by 2/3 of the keepers on duty: its stake is gone, and it is no longer read or paid");
      else if (s.strikes > 0) say(`  STRIKES          ${s.strikes} of 3 - the keepers found ${s.strikes === 1 ? "a report" : "reports"} it signed false; a third within 56 periods takes the whole stake`);
    }
    // 21D: its lookups of the node, from its own counters on this machine.
    const use = nodeUse(r.name);
    if (use) {
      const n = (x: number) => x.toLocaleString("en-US");
      say(`  node lookups     ${n(use.lookups)} in the last 24 hours${use.hoursCounted < 24 ? ` (scaled up from ${use.hoursCounted} hour${use.hoursCounted === 1 ? "" : "s"})` : ""} - about ${n(use.perMonth)} a month; ${n(use.sent)} transactions sent`);
      // 44D: what a provider charges for them (a whole-program search costs 10).
      say(`  node credits     ${n(use.credits)} in the last 24 hours - about ${n(use.creditsPerMonth)} a month at Helius's rates (its free plan: 1,000,000 a month)`);
      // 45B: the whole-program searches (10 credits each), by what they looked for.
      const searches = Object.entries(use.searches).sort((a, b) => b[1] - a[1]);
      if (searches.length) say(`  searches         ${searches.map(([k, v]) => `${k} ${n(v)}`).join(", ")} in the last 24 hours (10 credits each)`);
      if (use.refused > 0) say(`  NODE REFUSALS    the node refused ${n(use.refused)} request${use.refused === 1 ? "" : "s"} in the last 24 hours for being over its limit - this operator needs a larger node plan`);
    } else say("  node lookups     not known yet (counted hour by hour; the first whole hour isn't over)");
    // 46J: is it paying for itself? What it was paid in the last 24 hours against its bills
    // over the same 24 hours: the node plan its credits need, and its transaction fees.
    try {
      const cfg: any = await c.p.mining.account.protocolConfig.fetch(c.a.config);
      const t = timingFor(Number(cfg.windowDurationSecs.toString()));
      const now = Math.floor(Date.now() / 1000);
      const got = await paidLately(c.conn, c.p.treasury.programId, r.role === "keeper" ? 0 : 1, r.signing, now, 86_400, 8 * t.heartbeatPeriodSecs, t.rollCallSecs);
      const prices = await pricesNow(c.conn, () => c.p.amm.account.pool.fetchNullable(c.a.pool(NATIVE_MINT)) as any);
      const payUsd = payoutUsd(got, prices);
      const usd = (x: number | null) => (x === null ? "?" : `${x < 0 ? "-" : ""}$${Math.abs(x).toFixed(2)}`);
      const paid = [got.sol + got.refund > BigInt(0) ? sol(Number(got.sol + got.refund)) : "", got.usdc > BigInt(0) ? `${(Number(got.usdc) / 1e6).toFixed(2)} USDC` : "", got.ziran > BigInt(0) ? `${(Number(got.ziran) / 1e9).toFixed(2)} ZIRAN` : ""].filter(Boolean).join(" + ") || "nothing";
      const head = `  pay vs costs     last 24 hours: paid ${paid} (${usd(payUsd)}) from ${got.days} payout day${got.days === 1 ? "" : "s"}`;
      if (!use) say(`${head}; its bills aren't known yet (its node use is counted hour by hour)`);
      else {
        const pl = pnl(payUsd, use.credits, (use.sent * 5000) / 1e9, prices.solUsd);
        say(`${head}; node plan ${pl.plan.name} (${usd(pl.nodeUsd)} a day), fees about ${usd(pl.feesUsd)}: ${pl.netUsd === null ? "can't say yet (a price isn't known)" : pl.netUsd >= 0 ? `${usd(pl.netUsd)} left over` : `SHORT BY ${usd(-pl.netUsd)}`}`);
      }
    } catch (e: any) {
      say(`  pay vs costs     couldn't be read just now (${e?.message ?? e})`);
    }

    if (s.unlocksAt) say(`  leaving          the owner can withdraw the stake ${s.unlocksAt <= s.now ? "now" : `in ${span(s.unlocksAt - s.now)}`} (on the site)`);
  }
  return 0;
}

async function canRemove() {
  const record = mustRecord(arg("name"));
  const r = await removable(chain(), record);
  if (r.ok) return 0;
  say(r.why);
  return 4;
}

async function sweepOut() {
  const record = mustRecord(arg("name"));
  const c = chain();
  const r = await removable(c, record);
  if (!r.ok) { say(r.why); return 4; }
  const file = arg("signing-key");
  const key = file && fs.existsSync(file) ? keyFromText(fs.readFileSync(file, "utf8")) : null;
  if (key) {
    if (key.publicKey.toBase58() !== record.signing) throw new Error("the key handed over isn't this operator's signing key");
    const sent = await sweep(key, new PublicKey(record.owner));
    say(sent ? `Sent the signing key's remaining ${sol(sent)} to the owner's wallet ${record.owner}.` : "The signing key holds nothing.");
  } else {
    const left = await c.conn.getBalance(new PublicKey(record.signing), "confirmed");
    if (left > 5000) throw new Error(`the signing key still holds ${sol(left)} but couldn't be opened to send it on - nothing was removed`);
  }
  removeRecord(record.name);
  return 0;
}

/** What the site says about the network and its download, as lines a shell script reads. */
async function site() {
  const base = (arg("site") ?? "").replace(/\/$/, "");
  if (!/^https?:\/\//.test(base)) throw new Error("give the site's address: --site http://...");
  let net: any, dl: any;
  try {
    net = await (await fetch(`${base}/api/network`, { signal: AbortSignal.timeout(8000) })).json();
    dl = await (await fetch(`${base}/api/download`, { signal: AbortSignal.timeout(8000) })).json();
  } catch (e: any) {
    throw new Error(`the site at ${base} didn't answer: ${String(e?.message ?? e)}`);
  }
  const clean = (x: unknown) => String(x ?? "").replace(/[^\w.:/@%+=,-]/g, "");
  say(`rpc=${clean(net.rpc)}`);
  // Whether THIS machine reaches that node (14F): asked here, where it matters. A node
  // named with --rpc is checked instead.
  const node = arg("rpc") ?? String(net.rpc ?? "");
  say(`reach=${(await nodeAnswers(node)) ? 1 : 0}`);
  say(`practice=${net.practice ? 1 : 0}`);
  say(`file=${clean(dl.file)}`);
  say(`sha256=${clean(dl.sha256)}`);
  say(`version=${clean(dl.version)}`);
  return 0;
}

/** This machine's address as given, cleaned up for the settings file (14C). */
async function host() {
  const h = cleanHost(arg("host") ?? "");
  if (!h) { console.error("that isn't an address: give a name (indexer.example.org) or an IP address (203.0.113.7), with no http:// and no port"); return 2; }
  say(h);
  return 0;
}

/** The two commands Windows needs so keepers on other machines reach an indexer inside
 *  WSL (19E), for the ziran-operator command to print. */
async function windows() {
  const port = Number(arg("port")), wsl = arg("wsl-ip") ?? "", win = arg("win-ip") ?? "";
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^\d+\.\d+\.\d+\.\d+$/.test(wsl)) { console.error("usage: windows --port <port> --wsl-ip <this Linux's address> [--win-ip <the Windows machine's address>]"); return 2; }
  say(windowsSteps(port, wsl, win || null).join("\n"));
  return 0;
}

const commands: Record<string, () => Promise<number>> = { make, watch, status, removable: canRemove, sweep: sweepOut, site, host, windows };

if (require.main === module) {
  const run = commands[process.argv[2] ?? ""];
  if (!run) {
    console.error("usage: operator.ts make | watch | status | removable | sweep | site | host | windows   (run through the ziran-operator command)");
    process.exit(2);
  }
  run().then((code) => process.exit(code)).catch((e) => { console.error(`\nSTOPPED: ${e?.message ?? e}`); process.exit(1); });
}
