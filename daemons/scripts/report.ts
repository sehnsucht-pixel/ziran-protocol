// A readout of the run so far (deploy/report.sh): what has happened on this machine's
// chain, how the daemons and the simulation have done, and - first - each kind of alert
// taken apart, with the evidence behind it. Plain text, written to be read by someone who
// wasn't watching. It only reads: the chain, the site's own views, and the daemons' and the
// simulator's databases (opened read-only). No key and no setting's secret goes into it.
//
//   daemons/scripts/report.ts [--site http://127.0.0.1:8780] [--windows 40]
//
// Every section stands alone: if one can't be made (a table from an older run, a file that
// isn't there), it says so and the rest still comes out.

import { Keypair, PublicKey } from "@solana/web3.js";
import Database from "better-sqlite3";
import { execSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { connect, dataDir, homeDir, pdas, rpcUrl } from "../src/chain";
import { timingFor } from "../src/timing";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const SITE = (arg("site") ?? "http://127.0.0.1:8780").replace(/\/$/, "");
const DETAIL_WINDOWS = Number(arg("windows") ?? 40);

const out: string[] = [];
const say = (line = "") => out.push(line);
const head = (title: string) => { say(); say("=".repeat(78)); say(title); say("=".repeat(78)); };
const sub = (title: string) => { say(); say(`--- ${title}`); };
const n = (x: any) => Number(x?.toString() ?? 0);
const sol = (lamports: number | bigint) => `${(Number(lamports) / 1e9).toFixed(9).replace(/0+$/, "").replace(/\.$/, "")} SOL`;
const short = (k: string) => (k.length > 12 ? `${k.slice(0, 4)}..${k.slice(-4)}` : k);
const when = (unix: number) => (unix > 0 ? new Date(unix * 1000).toISOString().replace("T", " ").slice(0, 19) + "Z" : "-");
const pct = (a: number, b: number) => (b > 0 ? `${((100 * a) / b).toFixed(1)}%` : "-");
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** Rows as an aligned table. */
function table(rows: Record<string, unknown>[], limit = 200) {
  if (!rows.length) { say("  (none)"); return; }
  const cols = Object.keys(rows[0]);
  const text = rows.slice(0, limit).map((r) => cols.map((c) => String(r[c] ?? "")));
  const width = cols.map((c, i) => Math.max(c.length, ...text.map((t) => t[i].length)));
  say("  " + cols.map((c, i) => c.padEnd(width[i])).join("  "));
  for (const t of text) say("  " + t.map((v, i) => v.padEnd(width[i])).join("  "));
  if (rows.length > limit) say(`  ... and ${rows.length - limit} more`);
}

function db(file: string): Database.Database | null {
  try {
    return fs.existsSync(file) ? new Database(file, { readonly: true, fileMustExist: true }) : null;
  } catch {
    return null;
  }
}
const all = (d: Database.Database | null, sql: string, ...args: unknown[]): any[] => {
  if (!d) return [];
  try { return d.prepare(sql).all(...args) as any[]; } catch { return []; }
};
async function site(view: string): Promise<any | null> {
  try {
    const r = await fetch(SITE + view, { signal: AbortSignal.timeout(15_000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
async function section(title: string, make: () => Promise<void> | void) {
  head(title);
  try {
    await make();
  } catch (e: any) {
    say(`  THIS SECTION COULD NOT BE MADE: ${String(e?.message ?? e).slice(0, 300)}`);
  }
}

/** What `k` accelerations cost a wallet in all (40A): 0.1 SOL, then 1.5x each, at most 7 -
 *  every step a whole number of lamports, so ordinary numbers hold it exactly. */
const accelerationCost = (k: number) => {
  let total = 0;
  for (let i = 0; i < Math.min(k, 7); i++) total += (100_000_000 * 3 ** i) / 2 ** i;
  return total;
};
const BLESSING_GIFT = 100_000_000;

async function main() {
  const { conn, programs: p } = connect(Keypair.generate());
  const a = pdas(p);
  const home = homeDir();
  const sim = db(path.join(home, "sim", "sim.sqlite"));
  const dash = db(path.join(dataDir(), "dashboard.sqlite"));
  const state = await site("/api/state");
  const myWallet = (process.env.ZIRAN_MY_WALLET ?? "").trim() || null;

  say("ZIRAN PROTOCOL - READOUT OF THE RUN");
  say(`made ${new Date().toISOString()} on ${os.hostname()}`);

  // The simulated users, by address.
  const users: any[] = all(sim, "SELECT * FROM users");
  const userOf = new Map<string, any>(users.map((u) => [u.pubkey, u]));
  const who = (wallet: string) => {
    const u = userOf.get(wallet);
    return u ? `sim user ${u.id} (${u.type})` : wallet === myWallet ? "NOT simulated: the wallet named in ZIRAN_MY_WALLET" : "NOT simulated";
  };

  await section("0. WHAT THIS IS A READOUT OF", async () => {
    let code = "?";
    try { code = execSync("git log --oneline -1", { cwd: path.join(__dirname, "..", ".."), encoding: "utf8" }).trim(); } catch { /* no git */ }
    say(`  code            ${code}`);
    say(`  build           ${process.env.ZIRAN_BUILD_FEATURES || "(production timing)"}`);
    say(`  node            ${rpcUrl()}`);
    say(`  site            ${SITE} ${state ? "(answers)" : "(DOES NOT ANSWER - sections that need it are thinner)"}`);
    say(`  data            ${home}`);
    say(`  ZIRAN_MY_WALLET   ${myWallet ?? "(not set)"}`);
    const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
    const slot = await conn.getSlot("confirmed");
    const now = (await conn.getBlockTime(slot)) ?? 0;
    say(`  chain time      ${when(now)}  (slot ${slot})`);
    say(`  phase           ${Object.keys(cfg.phase)[0]}${cfg.paused ? "  PAUSED" : ""}${n(cfg.woundDownAt) ? "  WOUND DOWN" : ""}`);
    say(`  windows         ${n(cfg.nextWindowIndex)} opened, ${n(cfg.windowsSettled)} settled; window length ${n(cfg.windowDurationSecs)} s; ${cfg.windowOpen ? "one is open now" : "none open now"}`);
    say(`  revealed        ${n(cfg.charactersRevealed)} characters`);
    say(`  blessed wallets ${n(cfg.blessedWalletCount)}`);
    say(`  ZIRAN minted      ${(Number(cfg.ziranMinted.toString()) / 1e9).toLocaleString("en-US")}`);
    const starts = all(sim, "SELECT at, window, code FROM starts ORDER BY at");
    if (starts.length) {
      say(`  simulation      ${users.length} users so far; started or restarted ${starts.length} time(s):`);
      for (const s of starts.slice(-12)) say(`                    ${when(s.at)}  from window ${s.window}  code ${s.code}`);
    } else say("  simulation      no simulator database here");
  });

  // ------------------------------------------------------------------------------------------
  await section("1. THE ALERTS, TAKEN APART", async () => {
    const lines = fs.existsSync(path.join(home, "alerts.jsonl")) ? fs.readFileSync(path.join(home, "alerts.jsonl"), "utf8").split("\n").filter(Boolean) : [];
    const alerts = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) as any[];
    const latest = alerts.length ? Math.max(...alerts.map((x) => x.at ?? 0)) : 0;
    sub(`1a. Every alert ever sent, by kind (${alerts.length} in all; "last day" = the day before the newest one)`);
    const kinds = new Map<string, { all: number; day: number; last: any }>();
    for (const al of alerts) {
      // The same kind of alert for different windows counts as one kind.
      const kind = `${al.from ?? "?"}${al.shared ? " (protocol-wide: one line for all who reported it)" : ""} | ${String(al.title ?? al.key ?? "?")} | ${String(al.message ?? "").replace(/\d[\d,.]*/g, "#").slice(0, 70)}`;
      const k = kinds.get(kind) ?? { all: 0, day: 0, last: al };
      k.all++; if ((al.at ?? 0) > latest - 86_400) k.day++; k.last = al;
      kinds.set(kind, k);
    }
    table([...kinds.entries()].sort((x, y) => y[1].all - x[1].all).map(([kind, k]) => ({ count: k.all, "last day": k.day, "last at": when(k.last.at ?? 0), "from | title | wording (numbers as #)": kind })));

    const violations = all(sim, "SELECT at, rule, detail FROM violations ORDER BY at");
    sub(`1b. The simulator's own checks: ${violations.length} failures recorded`);
    say("  rule 1: paid without a transaction; 2: paid twice; 3: more blessings than slots;");
    say("  rule 4: gift/acceleration totals differ; 5: transactions that count vs facts confirmed.");
    table([1, 2, 3, 4, 5].map((rule) => { const v = violations.filter((x) => x.rule === rule); return { rule, failures: v.length, first: v.length ? when(v[0].at) : "-", last: v.length ? when(v[v.length - 1].at) : "-" }; }));

    // ---- check 4 ----
    sub("1c. CHECK 4 - blessing gifts and acceleration payments: the chain against the simulator's books");
    const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
    const records: any[] = await p.mining.account.blessingRecord.all();
    const rows = records.map((r) => {
      const wallet = r.account.wallet.toBase58();
      const u = userOf.get(wallet);
      return { wallet, u, chainAccel: n(r.account.accelerations), simAccel: u ? n(u.accelerations) : null, window: n(r.account.blessedInWindow) };
    }).sort((x, y) => x.window - y.window);
    const outsiders = rows.filter((r) => !r.u);
    const simBlessedInBooks = users.filter((u) => u.blessed_window !== null).length;
    const chainBlessing = n(cfg.blessingLamportsCollected), chainAccel = n(cfg.accelerationLamportsCollected);
    say(`  Blessing gifts the chain recorded:      ${sol(chainBlessing)}  = ${chainBlessing / BLESSING_GIFT} blessings`);
    say(`  Blessing records on the chain:          ${rows.length}  (${rows.length - outsiders.length} simulated users, ${outsiders.length} not simulated)`);
    say(`  Simulated users blessed, by its books:  ${simBlessedInBooks}  = ${sol(simBlessedInBooks * BLESSING_GIFT)}`);
    say(`  Accelerations the chain recorded:       ${sol(chainAccel)}`);
    const byRecords = rows.reduce((x, r) => x + accelerationCost(r.chainAccel), 0);
    const simByChain = rows.filter((r) => r.u).reduce((x, r) => x + accelerationCost(r.chainAccel), 0);
    const simByBooks = users.reduce((x, u) => x + accelerationCost(n(u.accelerations)), 0);
    say(`    adding up every wallet's record:      ${sol(byRecords)}${byRecords === chainAccel ? "  (matches)" : "  (DOES NOT MATCH the chain's total)"}`);
    say(`    of which simulated users (chain):     ${sol(simByChain)}`);
    say(`    simulated users, by its books:        ${sol(simByBooks)}  (the "accelerations" column of its users table)`);
    say(`    not simulated:                        ${sol(byRecords - simByChain)}`);
    say();
    say("  Every blessed wallet (the simulator's count of a user's accelerations beside the chain's):");
    table(rows.map((r) => ({ wallet: r.wallet, who: who(r.wallet), "blessed in window": r.window, "accelerations (chain)": r.chainAccel, "(sim's books)": r.simAccel ?? "-", "paid for them": sol(accelerationCost(r.chainAccel)), "": r.u && r.simAccel !== r.chainAccel ? "<-- BOOKS DIFFER" : "" })));
    say();
    say("  READING:");
    const outsideGift = outsiders.length * BLESSING_GIFT;
    if (chainBlessing - simBlessedInBooks * BLESSING_GIFT === outsideGift) say(`   - Blessing gifts: the whole difference (${sol(outsideGift)}) is the ${outsiders.length} blessing(s) by wallets the simulator doesn't run. Nothing is missing.`);
    else say(`   - Blessing gifts: the chain has ${sol(chainBlessing)}, the simulator's books ${sol(simBlessedInBooks * BLESSING_GIFT)}, wallets it doesn't run account for ${sol(outsideGift)}: ${sol(chainBlessing - simBlessedInBooks * BLESSING_GIFT - outsideGift)} is NOT explained by them.`);
    const differ = rows.filter((r) => r.u && r.simAccel !== r.chainAccel);
    if (byRecords - simByChain > 0) say(`   - Accelerations: ${sol(byRecords - simByChain)} was paid by wallets the simulator doesn't run.`);
    if (differ.length) say(`   - Accelerations: for ${differ.length} simulated user(s) the simulator's books and the chain disagree (marked above) - ${sol(simByChain - simByBooks)} in all. That is the simulator's bookkeeping, or a payment it made and didn't record.`);
    if (!differ.length && byRecords === chainAccel) say("   - Accelerations: every simulated user's count agrees with the chain, and the records add up to the chain's total.");
    const last4 = violations.filter((v) => v.rule === 4).slice(-6);
    if (last4.length) { say(); say("  The last few check-4 failures, as the simulator worded them:"); for (const v of last4) say(`    ${when(v.at)}  ${v.detail}`); }
    say("  (The simulator's check compares the chain's totals with a running total it keeps in memory;");
    say("   if that running total is wrong after a restart, the failure repeats with the same numbers.)");

    // ---- check 5 ----
    sub("1d. CHECK 5 - \"users made N transactions that count, M facts were confirmed\"");
    // 70G: a window counted one wallet at a time words it "... N were confirmed in their wallets' tallies".
    const v5 = violations.filter((v) => v.rule === 5).map((v) => {
      const m = /window (\d+): users made (\d+) transactions that count, (\d+) facts/.exec(v.detail);
      if (m) return { at: v.at, window: Number(m[1]), users: Number(m[2]), facts: Number(m[3]), detail: v.detail, byWallet: false };
      const t = /window (\d+): users made (\d+) transactions that count, (\d+) were confirmed in their wallets' tallies/.exec(v.detail);
      return t ? { at: v.at, window: Number(t[1]), users: Number(t[2]), facts: Number(t[3]), detail: v.detail, byWallet: true } : null;
    }).filter(Boolean) as any[];
    const stats = all(sim, "SELECT window, counted, confirmed FROM window_stats ORDER BY window");
    say(`  Windows the simulator checked: ${stats.length}; failed: ${v5.length} (${pct(v5.length, stats.length)}).`);
    say(`  Facts MORE than the users' count: ${v5.filter((v) => v.facts > v.users).length} windows; FEWER: ${v5.filter((v) => v.facts < v.users).length} windows.`);
    if (!dash) say("  The site's database isn't here, so the facts themselves can't be listed.");
    const simSig = new Map<string, any>();
    for (const t of all(sim, "SELECT user, kind, sig, slot FROM txs")) simSig.set(t.sig, t);
    const tally = { outsider: 0, unknownSig: 0, knownSig: 0, missing: 0 };
    const outsiderWallets = new Map<string, number>(), kindsExtra = new Map<string, number>();
    const explain = (window: number, print: boolean) => {
      const facts = all(dash, "SELECT sig, wallet, slot, confirmed FROM facts WHERE window = ? AND confirmed = 1", window);
      const counted = new Map<number, number>(all(sim, "SELECT user, counted FROM window_tx WHERE window = ?", window).map((r) => [r.user, r.counted]));
      const byWallet = new Map<string, any[]>();
      for (const f of facts) byWallet.set(f.wallet, [...(byWallet.get(f.wallet) ?? []), f]);
      const lines: string[] = [];
      for (const [wallet, fs_] of byWallet) {
        const u = userOf.get(wallet);
        if (!u) {
          tally.outsider += fs_.length; outsiderWallets.set(wallet, (outsiderWallets.get(wallet) ?? 0) + fs_.length);
          lines.push(`      + ${fs_.length} fact(s) from ${wallet} - ${who(wallet)}`);
          continue;
        }
        const c = counted.get(u.id) ?? 0;
        if (fs_.length === c) continue;
        const unknown = fs_.filter((f) => !simSig.has(f.sig));
        const kinds = fs_.filter((f) => simSig.has(f.sig)).map((f) => simSig.get(f.sig).kind);
        if (fs_.length > c) {
          tally.unknownSig += unknown.length; tally.knownSig += fs_.length - c - Math.min(unknown.length, fs_.length - c);
          for (const k of kinds) kindsExtra.set(k, (kindsExtra.get(k) ?? 0) + 1);
        } else tally.missing += c - fs_.length;
        lines.push(`      ${fs_.length > c ? "+" : "-"} sim user ${u.id} (${u.type}): ${fs_.length} facts confirmed, the simulator counted ${c}` +
          `; its confirmed transactions by kind: ${[...new Set(kinds)].map((k) => `${k} x${kinds.filter((x) => x === k).length}`).join(", ") || "none it recorded"}` +
          (unknown.length ? `; ${unknown.length} it has NO record of sending: ${unknown.slice(0, 3).map((f) => f.sig.slice(0, 16) + "..").join(" ")}` : ""));
      }
      for (const [id, c] of counted) {
        const u = users.find((x) => x.id === id);
        if (u && c > 0 && !byWallet.has(u.pubkey)) { tally.missing += c; lines.push(`      - sim user ${id} (${u.type}): the simulator counted ${c}, no fact was confirmed`); }
      }
      if (print) {
        if (!facts.length && dash) lines.push("      (the site kept no facts for this window)");
        for (const l of lines) say(l);
      }
    };
    const detailed = v5.slice(-DETAIL_WINDOWS);
    for (const v of v5.slice(0, v5.length - detailed.length)) if (!v.byWallet) explain(v.window, false);
    if (detailed.length) { say(); say(`  The last ${detailed.length} failed windows, each taken apart (+ = facts the users' count doesn't have, - = counted but not confirmed):`); }
    for (const v of detailed) {
      say(`    window ${v.window}  (${when(v.at)}): users ${v.users}, ${v.byWallet ? "confirmed in tallies" : "facts"} ${v.facts}, difference ${v.facts - v.users > 0 ? "+" : ""}${v.facts - v.users}`);
      if (!v.byWallet) { explain(v.window, true); continue; }
      // Counted one wallet at a time: the simulator recorded each wallet that was off.
      const rows = all(sim, "SELECT user, wallet, sim, chain, indexer, votes, differ FROM missed_tallies WHERE window = ?", v.window);
      if (!rows.length) say("      (the simulator recorded no wallet for this window)");
      for (const r of rows) {
        if (r.chain < r.sim) tally.missing += r.sim - r.chain;
        say(`      ${r.chain > r.sim ? "+" : "-"} sim user ${r.user ?? "?"} (${String(r.wallet).slice(0, 8)}): ${r.chain} confirmed, the simulator counted ${r.sim}; indexer ${r.indexer}; ${r.votes}${r.differ ? `; ${r.differ}` : ""}`);
      }
    }
    say();
    say(`  ADDED UP over all ${v5.length} failed windows:`);
    say(`    facts from wallets the simulator doesn't run:                         ${tally.outsider}`);
    for (const [w, c] of outsiderWallets) say(`        ${w}: ${c}   (${who(w)})`);
    say(`    facts from simulated users' transactions the simulator has no record of: ${tally.unknownSig}`);
    say(`    facts from transactions it recorded but didn't count for that window:    ${tally.knownSig}`);
    say(`    transactions it counted that never became facts:                         ${tally.missing}`);
    if (kindsExtra.size) say(`    kinds of the simulated users' confirmed transactions in those windows: ${[...kindsExtra].map(([k, c]) => `${k} ${c}`).join(", ")}`);
    const missed = all(sim, "SELECT window, user, sig, slot, indexer, votes, on_chain FROM missed_facts ORDER BY at DESC LIMIT 15");
    if (missed.length) { say(); say("  The simulator's own evidence for transactions that did NOT become facts (newest 15):"); table(missed.map((m) => ({ ...m, sig: String(m.sig).slice(0, 16) + ".." }))); }
    const missedT = all(sim, "SELECT window, user, wallet, sim, chain, indexer, votes, differ FROM missed_tallies ORDER BY at DESC LIMIT 15");
    if (missedT.length) { say(); say("  The simulator's own evidence for wallets whose confirmed tally wasn't its count (newest 15):"); table(missedT.map((m) => ({ ...m, wallet: String(m.wallet).slice(0, 8) + ".." }))); }
    say();
    say("  READING: a '+' from a wallet the simulator doesn't run is that wallet's own activity being mined,");
    say("  as it should be - the check assumes only simulated users are blessed. A '+' for a simulated user is");
    say("  the simulator under-counting its own transactions. A '-' is a transaction that should have become");
    say("  a fact and didn't: that one would be the protocol's fault, and is the line to look at first.");
    say("  In windows counted one wallet at a time there are no facts: a '-' is a wallet whose confirmed tally");
    say("  is short of what it sent (the protocol's fault), with how the indexer's list differs from the simulator's.");

    sub("1e. Everything else that alerted (the newest of each kind, in full)");
    const others = [...kinds.entries()].filter(([kind]) => !/simulation check failed/i.test(kind));
    if (!others.length) say("  (nothing else)");
    for (const [, k] of others) say(`  ${when(k.last.at ?? 0)}  [${k.last.from ?? "?"}] ${k.last.title ?? ""}: ${k.last.message ?? ""}   (x${k.all})`);
  });

  // ------------------------------------------------------------------------------------------
  await section("2. THE PROTOCOL: DID EVERY WINDOW DO WHAT IT SHOULD", async () => {
    const windows = all(dash, "SELECT * FROM windows ORDER BY idx");
    if (!windows.length) { say("  The site's database has no windows."); return; }
    const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
    const length = n(cfg.windowDurationSecs);
    say(`  Windows recorded by the site: ${windows.length} (${windows[0].idx} to ${windows[windows.length - 1].idx}).`);
    const wrongMint = windows.filter((w) => w.minted !== null && w.expected !== null && w.minted !== w.expected);
    say(`  Minted exactly what the schedule says: ${windows.length - wrongMint.length} of ${windows.length}${wrongMint.length ? `  WRONG: ${wrongMint.slice(0, 10).map((w) => `${w.idx} (${w.minted} vs ${w.expected})`).join(", ")}` : ""}`);
    const info = all(dash, "SELECT window, complete, detail FROM winfo ORDER BY window");
    const bad = info.filter((i) => !i.complete);
    say(`  Books add up (each wallet's records sum to the window's totals): ${info.length - bad.length} of ${info.length} checked${bad.length ? `  NOT: ${bad.slice(0, 10).map((b) => `${b.window}: ${b.detail}`).join(" | ")}` : ""}`);
    const open = windows.filter((w) => w.opened_at && w.closed_at).map((w) => w.closed_at - w.opened_at);
    say(`  How long windows stayed open (should be ${length} s): shortest ${Math.min(...open)}, typical ${median(open)}, longest ${Math.max(...open)}; over by more than 10%: ${open.filter((x) => x > length * 1.1).length}`);
    const gaps: { idx: number; gap: number }[] = [];
    for (let i = 1; i < windows.length; i++) if (windows[i].opened_at && windows[i - 1].closed_at) gaps.push({ idx: windows[i].idx, gap: windows[i].opened_at - windows[i - 1].closed_at });
    const usual = median(gaps.map((g) => g.gap));
    say(`  Between one window closing and the next opening: typical ${usual} s, longest ${Math.max(...gaps.map((g) => g.gap))} s`);
    const long = gaps.filter((g) => g.gap > Math.max(usual * 3, usual + length)).slice(0, 12);
    if (long.length) say(`    long waits (a meditation between chapters is one): ${long.map((g) => `before ${g.idx}: ${g.gap} s`).join(", ")}`);
    say(`  Participants per window: typical ${median(windows.map((w) => w.participants))}, most ${Math.max(...windows.map((w) => w.participants))}; facts per window: typical ${median(windows.map((w) => w.facts))}, most ${Math.max(...windows.map((w) => w.facts))}`);
    say(`  Windows with a hash winner: ${windows.filter((w) => w.hash_winners > 0).length}; with none: ${windows.filter((w) => w.hash_winners === 0).length}; ceremonial: ${windows.filter((w) => w.ceremonial).length}`);
    say(`  Blessings taken: ${windows.reduce((x, w) => x + (w.blessings ?? 0), 0)} over the run`);
    if (state) {
      const pr = state.protocol;
      say(`  Now: ${pr.paused ? "PAUSED" : "running"}; pause signals ${pr.pauseSignals}; keepers drawn per window ${pr.rotationSize} (all of them serve when fewer are on the duty list); watchers ${state.keepers.filter((k: any) => k.watcher?.ok).length} clear of ${state.keepers.filter((k: any) => k.watcher).length}`);
      for (const k of state.keepers.filter((x: any) => x.watcher && !x.watcher.ok)) say(`    ${k.name}'s watcher: ${k.watcher.problems.join("; ")}`);
    }
    sub("the last 30 windows");
    table(windows.slice(-30).map((w) => ({ window: w.idx, ch: w.chapter, char: w.character, participants: w.participants, "hash winners": w.hash_winners, facts: w.facts, blessings: `${w.blessings}/${w.blessing_slots}`, minted: w.minted, "= expected": w.minted === w.expected ? "yes" : "NO", opened: when(w.opened_at), "open s": w.closed_at - w.opened_at })));
  });

  // ------------------------------------------------------------------------------------------
  await section("3. THE OPERATORS", async () => {
    if (state) {
      table([...state.keepers, ...state.indexers].map((o: any) => ({ name: o.name, kind: o.kind, status: o.status, "on duty": o.onDuty ? "yes" : "", stake: sol(o.stake), "uptime %": o.uptime.toFixed(1), "heartbeat ago s": o.heartbeatAgo, "signing key holds": sol(o.balance), watcher: o.kind !== "keeper" ? "" : !o.watcher ? "-" : o.watcher.ok ? "clear" : `${o.watcher.problems.length} PROBLEMS`, owner: o.owner ? short(o.owner) : "" })));
    } else say("  (the site doesn't answer: no live table)");
    sub("each keeper's own record of its work (its database): chores done and failed, by kind");
    const files = fs.existsSync(dataDir()) ? fs.readdirSync(dataDir()).filter((f) => /^keeper-.*\.sqlite$/.test(f)).sort((x, y) => x.localeCompare(y, undefined, { numeric: true })) : [];
    const perKeeper: Record<string, unknown>[] = [];
    const failures = new Map<string, number>();
    for (const f of files) {
      const d = db(path.join(dataDir(), f));
      const acts = all(d, "SELECT substr(chore, 1, instr(chore || ':', ':') - 1) kind, ok, COUNT(*) c FROM actions GROUP BY 1, 2");
      const ok = acts.filter((x) => x.ok).reduce((x, y) => x + y.c, 0), failed = acts.filter((x) => !x.ok).reduce((x, y) => x + y.c, 0);
      const votes = all(d, "SELECT result, fact LIKE 'tally:%' tally, COUNT(*) c FROM votes GROUP BY 1, 2");
      const voted = votes.filter((v) => v.result === "voted" && !v.tally).reduce((x, y) => x + y.c, 0);
      // 70G: the tally work (66) - tallies voted on; wins proven and tallies closed, from the
      // chores that did them (each names its first record, "+N" more).
      const talliesVoted = votes.filter((v) => v.result === "voted" && v.tally).reduce((x, y) => x + y.c, 0);
      const many = (like: string) => all(d, "SELECT chore FROM actions WHERE ok = 1 AND chore LIKE ?", like)
        .reduce((x, r) => x + 1 + Number(/\+(\d+)$/.exec(String(r.chore))?.[1] ?? 0), 0);
      const rejected = votes.filter((v) => String(v.result).startsWith("rejected")).reduce((x, y) => x + y.c, 0);
      perKeeper.push({ keeper: f.replace(".sqlite", ""), "chores done": ok, failed, "failed %": pct(failed, ok + failed), "facts voted": voted, "tallies voted": talliesVoted, "wins proven": many("prove:%"), "tallies closed": many("closetallies:%"), "claims rejected": rejected, "failed, by kind": acts.filter((x) => !x.ok).sort((x, y) => y.c - x.c).slice(0, 6).map((x) => `${x.kind} ${x.c}`).join(", ") });
      for (const r of all(d, "SELECT detail, COUNT(*) c FROM actions WHERE ok = 0 GROUP BY 1 ORDER BY 2 DESC LIMIT 12")) {
        const why = String(r.detail ?? "").replace(/[1-9A-HJ-NP-Za-km-z]{32,}/g, "<address>").replace(/\d+/g, "#").slice(0, 110);
        failures.set(why, (failures.get(why) ?? 0) + r.c);
      }
      for (const v of votes.filter((x) => String(x.result).startsWith("rejected"))) {
        const why = `vote ${String(v.result).replace(/\d+/g, "#").slice(0, 100)}`;
        failures.set(why, (failures.get(why) ?? 0) + v.c);
      }
      d?.close();
    }
    table(perKeeper);
    sub("why chores failed and claims were rejected, all keepers together (most common first; numbers as #)");
    table([...failures].sort((x, y) => y[1] - x[1]).slice(0, 25).map(([why, c]) => ({ count: c, why })));
    say("  (\"lost a race\" and \"already done\" kinds are keepers doing the same chore at once: expected, and each costs one fee.)");
    // 71F: windows counted one wallet at a time - were all their wallets' tallies confirmed in
    // time, and how close did the keepers' votes come to the deadline?
    const watch: { window: number; ok: number; detail: string; keeper: string }[] = [];
    for (const f of files) {
      const d = db(path.join(dataDir(), f));
      for (const r of all(d, "SELECT chore, ok, detail FROM actions WHERE chore LIKE 'tallywatch:%'")) watch.push({ window: Number(String(r.chore).split(":")[1]), ok: r.ok, detail: String(r.detail ?? ""), keeper: f.replace(".sqlite", "") });
      d?.close();
    }
    if (watch.length) {
      sub("tally windows: confirmed in time? (each keeper's look once the deadline passed - 71F)");
      const missedRows = all(dash, "SELECT idx, missed FROM windows WHERE tallies = 1 AND missed > 0 ORDER BY idx");
      const bad = watch.filter((x) => !x.ok);
      say(`  ${new Set(watch.map((x) => x.window)).size} tally window(s) looked at; ${bad.length ? `${new Set(bad.map((x) => x.window)).size} with wallets left uncounted or votes in the deadline's last quarter` : "every listed wallet confirmed, every keeper's votes well inside the deadline"}.`);
      if (missedRows.length) say(`  The site's count of wallets left uncounted: ${missedRows.map((r: any) => `window ${r.idx}: ${r.missed}`).join(", ")}.`);
      const latest = new Map<number, string>();
      for (const x of bad) latest.set(x.window, `${x.keeper}: ${x.detail}`);
      for (const [, d] of [...latest].sort((x, y) => x[0] - y[0]).slice(-10)) say(`    ${d}`);
      // 72H: each window's own deadline (72A: longer with more wallets blessed) and the most of
      // it any keeper saw used; 71G's trigger is voting using over half of a deadline at its cap.
      const per = new Map<number, { grace: number | null; used: number | null }>();
      for (const x of watch) {
        const g = /\((\d+) slots after the close/.exec(x.detail), u = /confirmed (\d+)% of the way/.exec(x.detail);
        const p = per.get(x.window) ?? { grace: null, used: null };
        if (g) p.grace = Number(g[1]);
        if (u) p.used = Math.max(p.used ?? 0, Number(u[1]));
        per.set(x.window, p);
      }
      const rows = [...per].filter(([, p]) => p.grace !== null).sort((x, y) => x[0] - y[0]);
      if (rows.length) {
        const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
        const cap = timingFor(n(cfg.windowDurationSecs)).tallyGraceCapSlots;
        const busiest = rows.reduce((b, r) => ((r[1].used ?? 0) > (b[1].used ?? 0) ? r : b));
        say(`  reporting deadlines: ${[...new Set(rows.map(([, p]) => p.grace))].join(", ")} slots after the close (the cap is ${cap}); the most of one used: ${busiest[1].used ?? "?"}% (window ${busiest[0]}).`);
        const trigger = rows.filter(([, p]) => p.grace! >= cap && (p.used ?? 0) > 50);
        // The test build's deadline doesn't grow (71B, 72F): its cap is its base, so the trigger means nothing there.
        if (cap <= n(cfg.reportingGraceSlots)) say(`  (this build's deadline doesn't grow with the wallets - 71B - so 71G's trigger isn't judged here.)`);
        else if (trigger.length) say(`  71G's trigger: voting used over half a deadline at its cap in window(s) ${trigger.map(([w]) => w).join(", ")} - chunked tallies or paid node plans are due.`);
      }
    }
    sub("the indexer");
    const ix = db(path.join(dataDir(), "indexer-1.sqlite"));
    const c = all(ix, "SELECT COUNT(*) c, MIN(window) lo, MAX(window) hi FROM candidates")[0];
    if (c) say(`  transactions it has reported: ${c.c}, for windows ${c.lo} to ${c.hi}; wallets it follows: ${all(ix, "SELECT COUNT(*) c FROM scanned")[0]?.c ?? "?"}`);
    const lag = all(sim, "SELECT window, lag_p50, lag_p95, lag_max, margin_secs FROM window_stats WHERE lag_max IS NOT NULL ORDER BY window");
    if (lag.length) {
      say(`  how long after a transaction landed the indexer listed it (seconds, as the simulator saw): typical ${median(lag.map((l) => l.lag_p50)).toFixed(1)}, 95th ${median(lag.map((l) => l.lag_p95)).toFixed(1)}, worst ever ${Math.max(...lag.map((l) => l.lag_max)).toFixed(1)}`);
      const margins = lag.map((l) => l.margin_secs).filter((m) => m !== null);
      if (margins.length) say(`  how long before the voting deadline the last fact (or, in windows counted one wallet at a time, the last tally) of a window was confirmed (seconds): typical ${median(margins).toFixed(1)}, closest ever ${Math.min(...margins).toFixed(1)}  (negative would be after it)`);
    }
  });

  // ------------------------------------------------------------------------------------------
  await section("4. THE SIMULATION", async () => {
    try { const st = JSON.parse(fs.readFileSync(path.join(home, "sim", "status.json"), "utf8")); say(`  scenario ${st.scenario ?? "?"}; ${st.users} users; day ${st.day ?? "?"}; counts ${JSON.stringify(st.counts)}`); say(`  users by type: ${JSON.stringify(st.byType)}`); if (st.arrivals) say(`  arrivals: the curve owes ${st.arrivals.owedByNow} by now, ${st.arrivals.arrived} have arrived, ${st.arrivals.waitingToBless} are waiting to bless (${st.arrivals.slotsPerWindow ?? "?"} slots a window)${st.arrivals.held ? "; NEW USERS ARE ON HOLD (transactions were going unconfirmed)" : ""}; blessed wallets the simulator doesn't run: ${st.arrivals.othersBlessed}`); } catch { say("  (no status file)"); }
    const stats = all(sim, "SELECT * FROM window_stats ORDER BY window");
    if (stats.length) {
      const sum = (k: string) => stats.reduce((x, s) => x + (s[k] ?? 0), 0);
      say(`  over ${stats.length} windows: planned ${sum("planned")}, sent ${sum("sent")}, too late for their window ${sum("late")} (${pct(sum("late"), sum("sent"))}), counted ${sum("counted")}, confirmed ${sum("confirmed")}`);
      say(`  machine while it ran: load typical ${median(stats.map((s) => s.load1 ?? 0)).toFixed(2)}, highest ${Math.max(...stats.map((s) => s.load1 ?? 0)).toFixed(2)} (this machine has ${os.cpus().length} processors); simulator memory up to ${Math.max(...stats.map((s) => s.mem_mb ?? 0))} MB`);
      say(`  keepers' SOL spent per window, all together: typical ${median(stats.map((s) => s.keeper_sol ?? 0)).toFixed(6)}, most ${Math.max(...stats.map((s) => s.keeper_sol ?? 0)).toFixed(6)}`);
    }
    sub("what the simulated users tried, and how it went");
    table(all(sim, "SELECT kind, SUM(ok) ok, SUM(1 - ok) refused, COUNT(*) total FROM sim_actions GROUP BY 1 ORDER BY 4 DESC"));
    sub("why actions were refused (most common first)");
    table(all(sim, "SELECT kind, substr(detail, 1, 90) why, COUNT(*) count FROM sim_actions WHERE ok = 0 GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20"));
    sub("the last 20 windows");
    table(stats.slice(-20).map((s) => ({ window: s.window, users: s.users, planned: s.planned, sent: s.sent, late: s.late, counted: s.counted, confirmed: s.confirmed, "lag p95 s": s.lag_p95?.toFixed?.(1) ?? "", "margin s": s.margin_secs?.toFixed?.(1) ?? "", "keepers SOL": s.keeper_sol?.toFixed?.(6) ?? "", load: s.load1?.toFixed?.(2) ?? "" })));
  });

  // ------------------------------------------------------------------------------------------
  await section("5. MONEY: POOLS, PRICES, TREASURY", async () => {
    if (state) {
      for (const pool of state.pools) say(`  ${pool.name}: ${pool.open ? `${(Number(pool.ziranReserve) / 1e9).toLocaleString("en-US")} ZIRAN + ${Number(pool.quoteReserve) / 10 ** pool.quoteDecimals} ${pool.name.split("/")[1]}` : "not open"}`);
      const t = state.treasury;
      if (t) say(`  treasury: pending SOL ${sol(t.pendingSol ?? 0)}; settlements paired ${t.settlementsPaired ?? "?"}; conversions ${t.conversionsDone ?? "?"}; keeper stake required ${sol(t.keeperRequiredStake ?? 0)}; indexer ${sol(t.indexerRequiredStake ?? 0)}`);
      if (t?.float) say(`  deposit float: holds ${sol(t.float.balance)}; topped up ${sol(t.float.toppedUp)} in all; paid out for records ${sol(t.float.reimbursed)}; times it couldn't cover a record: ${t.float.shortfalls}`);
      say(`  the treasury, whole: ${JSON.stringify(t)}`);
      say(`  supply: ${JSON.stringify({ ...state.supply, where: undefined })}`);
      // Where every ZIRAN is: the lines add up to the supply.
      const w = state.supply.where;
      if (w) {
        const z = (v: string) => (Number(BigInt(v)) / 1e9).toLocaleString("en-US", { maximumFractionDigits: 3 });
        const of = (v: string) => pct(Number(BigInt(v)), Number(BigInt(state.supply.supply)));
        say("  where every ZIRAN is (adds up to the supply):");
        for (const p of w.pools) say(`    in the ${p.name} pool:                    ${z(p.ziran)}  (${of(p.ziran)})`);
        say(`    waiting to be paired (latest window):    ${z(w.waitingRoom)}  (${of(w.waitingRoom)})`);
        say(`    queued for the ZIRAN/USDC pool:          ${z(w.usdcQueue)}  (${of(w.usdcQueue)})  - waits for SOL from a blessing or acceleration to be converted to USDC`);
        if (BigInt(w.operatorPools) > BigInt(0)) say(`    in the operator pools:                   ${z(w.operatorPools)}`);
        if (BigInt(w.burnVault) > BigInt(0)) say(`    waiting to be burned:                    ${z(w.burnVault)}`);
        say(`    in wallets (mined, bought or withdrawn): ${z(w.wallets)}  (${of(w.wallets)})`);
        say(`    all ZIRAN in existence:                  ${z(state.supply.supply)}`);
      }
      say(`  swap fee ${state.feeBps} bps; SOL at $${state.solUsd}; backing ${JSON.stringify(state.backing)}`);
    }
    const gaps = all(sim, "SELECT at, window, sol_usd, usdc_usd, gap FROM gaps ORDER BY at");
    if (gaps.length) {
      const g = gaps.map((x) => Math.abs(x.gap));
      say(`  the two pools' dollar prices, how far apart (sampled ${gaps.length} times): typical ${(100 * median(g)).toFixed(1)}%, widest ${(100 * Math.max(...g)).toFixed(1)}%, now ${(100 * g[g.length - 1]).toFixed(1)}%`);
      sub("the gap through the run (one line per 10 windows: typical and widest in that stretch)");
      const by = new Map<number, number[]>();
      for (const x of gaps) by.set(Math.floor(x.window / 10) * 10, [...(by.get(Math.floor(x.window / 10) * 10) ?? []), Math.abs(x.gap)]);
      table([...by].map(([w, xs]) => ({ "windows from": w, samples: xs.length, "typical %": (100 * median(xs)).toFixed(1), "widest %": (100 * Math.max(...xs)).toFixed(1) })));
    }
    sub("the arbitrageur (the simulated user that keeps the two pools' prices together)");
    const arbUsers = users.filter((u) => u.type === "arbitrageur");
    for (const u of arbUsers) {
      const key = new PublicKey(u.pubkey);
      const lam = await conn.getBalance(key, "confirmed");
      const tokens = await conn.getParsedTokenAccountsByOwner(key, { programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") });
      const held = tokens.value.map((t) => `${t.account.data.parsed.info.tokenAmount.uiAmountString} of ${short(t.account.data.parsed.info.mint)}`).join(", ");
      say(`  user ${u.id} ${u.pubkey}: holds ${sol(lam)}; tokens: ${held || "none"}`);
    }
    const arbs = all(sim, "SELECT window, COUNT(*) trips, SUM(usd_out - usd_in) profit, AVG(gap) gap FROM arbs GROUP BY 1 ORDER BY 1");
    if (arbs.length) {
      say(`  round trips: ${arbs.reduce((x, r) => x + r.trips, 0)} over ${arbs.length} windows; last in window ${arbs[arbs.length - 1].window}; taken from the pools $${arbs.reduce((x, r) => x + r.profit, 0).toFixed(2)}`);
      table(arbs.slice(-15).map((r) => ({ window: r.window, "round trips": r.trips, "profit $": r.profit.toFixed(4), "gap traded against %": (100 * r.gap).toFixed(2) })));
    }
    const arbRefused = all(sim, "SELECT substr(detail, 1, 100) why, COUNT(*) count, MAX(at) last FROM sim_actions WHERE ok = 0 AND kind LIKE '%arb%' GROUP BY 1 ORDER BY 2 DESC LIMIT 8");
    if (arbRefused.length) { say("  its refused attempts:"); table(arbRefused.map((r) => ({ ...r, last: when(r.last) }))); }
    say("  (If the gap is wide and the round trips have stopped, the arbitrageur has usually run out of one of the two things it trades with.)");
    sub("trades by user type");
    table(all(sim, "SELECT u.type, COUNT(*) swaps, SUM(1 - t.sell) buys, SUM(t.sell) sells FROM trades t JOIN users u ON u.id = t.user GROUP BY 1 ORDER BY 2 DESC"));
    // 12M: ZIRAN mined against ZIRAN sold (the simulator's own summary, at most a minute old).
    try {
      const mined = JSON.parse(fs.readFileSync(path.join(home, "sim", "status.json"), "utf8")).mined;
      if (mined) {
        const ziran = (x: number) => Math.round(x).toLocaleString("en-US");
        const rows = (group: Record<string, any>, name: string) => Object.entries(group).sort((x: any, y: any) => y[1].mined - x[1].mined).map(([k, b]: any) => ({
          [name]: k, users: b.users, "mined ZIRAN": ziran(b.mined), "sold ZIRAN": ziran(b.sold), "sold of mined": b.soldOfMined === null ? "-" : pct(b.sold, b.mined),
          "bought ZIRAN": ziran(b.bought), "into liquidity": ziran(b.paired), "holding now": ziran(b.holding), "also buy": b.alsoBuy, pair: b.pair, "sell out on leaving": b.leftSellingOut,
        }));
        sub("ZIRAN mined against ZIRAN sold, by the mining users' selling habit");
        table(rows(mined.byHabit, "habit"));
        say("  (hold = keeps every reward; half = sells half of each; all = sells every reward; cover = sells only to earn back its gift, accelerations and fees.");
        say("   \"sold\" includes what leaving users sold on their way out; \"into liquidity\" is the small providers' pairings (a whale's deposit isn't in it);\n   \"holding now\" leaves out what sits in liquidity.)");
        sub("the same by user type");
        table(rows(mined.byType, "type"));
        // 12V: does splitting pay?
        const sp = mined.splitting;
        if (sp && (sp.heavy.people > 0 || sp.splitter.people > 0)) {
          sub("does splitting pay? one busy wallet (heavy) beside one person spreading the same activity over several (splitter)");
          const num = (x: number | null, digits = 0) => (x === null ? "-" : x.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits }));
          table([["heavy", sp.heavy], ["splitter", sp.splitter]].map(([k, b]: any) => ({
            who: k, people: b.people, wallets: b.wallets, "blessed": b.blessedWallets, "transactions that counted": b.transactions, "mined ZIRAN": ziran(b.mined),
            "SOL spent": num(b.spentSol, 3), "ZIRAN per transaction": num(b.minedPerTransaction, 1), "ZIRAN per SOL spent": num(b.minedPerSolSpent), "ZIRAN per person": num(b.minedPerPerson),
          })));
          const [h, x] = [sp.heavy.minedPerTransaction, sp.splitter.minedPerTransaction];
          if (h && x) say(`  READING: a splitter's transaction has earned ${(x / h).toFixed(2)} times a heavy user's` +
            (sp.heavy.minedPerSolSpent && sp.splitter.minedPerSolSpent ? `; per SOL spent, ${(sp.splitter.minedPerSolSpent / sp.heavy.minedPerSolSpent).toFixed(2)} times.` : "."));
          say("  (SOL spent = blessing gifts, accelerations and fees - a splitter pays one gift per wallet, so its \"per SOL\" figure improves the longer it runs.");
          say("   Users arrive at different times and rewards depend on how crowded each window was, so read it over a long stretch, not a day.)");
        }
      }
    } catch { say("  (no summary of ZIRAN mined against sold: the simulator's status file isn't there or is from before this was added)"); }
    // 47F: the outside pool, and what arbitrage paid the protocol's pools.
    try {
      const mk = JSON.parse(fs.readFileSync(path.join(home, "sim", "status.json"), "utf8")).market;
      const ar = mk?.arbitrage, o = mk?.outside;
      if (o) {
        const usd = (x: number | null | undefined) => (x === null || x === undefined ? "-" : `$${x.toFixed(2)}`);
        const p = (x: number | null | undefined) => (x === null || x === undefined ? "-" : `${(x * 100).toFixed(1)}%`);
        sub("the outside pool (47A, practice only) and arbitrage");
        say(`  ${o.open ? `ZIRAN at ${usd(o.priceUsd)} there, ${p(o.gapNow)} from the protocol's ZIRAN/SOL now (typically ${p(o.gapMedian)})` : "not made yet"}; ${o.providers} provider(s); ${o.traders} outside trader(s), ${o.traderSwaps} swaps (${o.traderBuys} buys)`);
        if (ar) say(`  arbitrage: ${ar.roundTrips} round trips (${ar.withOutside ?? 0} through the outside pool); fees paid to the protocol's pools ${usd(ar.feesUsd)} of ${usd(ar.allFeesUsd)} in all; the protocol's liquidity's share ${usd(ar.protocolOwnedUsd)}, the operators' ${usd(ar.operatorsUsd)}`);
      }
    } catch { /* no status file */ }
    // 46A/46H: the bots.
    try {
      const b = JSON.parse(fs.readFileSync(path.join(home, "sim", "status.json"), "utf8")).bots;
      if (b && b.arrived > 0) {
        sub("bots (46A): steady high-volume wallets");
        say(`  ${b.present} of ${b.arrived} around; ${b.perDay ? `${b.perDay.least}-${b.perDay.most} transactions a day each (median ${Math.round(b.perDay.median)})` : ""}`);
        say(`  ${b.planned.toLocaleString("en-US")} transactions planned over ${b.windows} windows - ${(b.shareOfPlanned * 100).toFixed(0)}% of all blessings and mining transactions planned`);
        if (b.cap) say(`  the cap (49A): ${(b.overCap ?? 0).toLocaleString("en-US")} transactions past a wallet's ${b.cap} in a window - seen, not counted, not checked`);
        if (b.ceilingPerWindow !== null) say(`  ceiling ${b.ceilingPerWindow.toLocaleString("en-US")} a window (46H): ${b.windowsHeld} window(s) held to it; they wanted ${b.wanted.toLocaleString("en-US")} in all`);
      }
    } catch { /* no status file */ }
  });

  // ------------------------------------------------------------------------------------------
  await section("6. WHAT AN OPERATOR COSTS (the site's measured figures)", async () => {
    const costs = await site("/api/costs");
    if (!costs?.ready) { say(`  ${costs?.why ?? "The site doesn't answer."}`); return; }
    const s = costs.stretch;
    say(`  measured over ${(s.realSecs / 3600).toFixed(1)} hours of real time (${((s.chainSecs * s.pace) / 3600).toFixed(1)} hours of protocol time), ${s.wallets} blessed wallets, ${s.facts} attempts`);
    table([costs.atThisSize, ...costs.projections].filter(Boolean).map((r: any, i: number) => ({ "blessed wallets": `${r.wallets}${i === 0 ? " (this run)" : ""}`, "attempts/day": r.attemptsPerDay, "keeper lookups/day": r.keeper?.lookups ?? "", "keeper fees/day": r.keeper ? sol(Math.round(r.keeper.feesSol * 1e9)) : "", "indexer lookups/day": r.indexer?.lookups ?? "", "indexer fees/day": r.indexer ? sol(Math.round(r.indexer.feesSol * 1e9)) : "" })));
    sub("each operator's own totals since its counter began");
    table((costs.operators ?? []).map((o: any) => ({ name: o.name, role: o.role, since: when(o.since), lookups: o.lookups, "transactions sent": o.sent, landed: o.landed })));
  });

  // ------------------------------------------------------------------------------------------
  await section("7. GOVERNANCE", async () => {
    if (!state) { say("  (the site doesn't answer)"); return; }
    if (!(state.proposals ?? []).length) say("  no proposals");
    for (const x of state.proposals ?? []) say(`  ${JSON.stringify(x)}`);
    say(`  ${JSON.stringify(state.governance ?? {})}`);
  });

  // ------------------------------------------------------------------------------------------
  await section("7b. THE WALLET NAMED IN ZIRAN_MY_WALLET, AS THE APP SEES IT", async () => {
    if (!myWallet) { say("  (none named)"); return; }
    const w = await site(`/api/wallet?address=${myWallet}`);
    if (!w) { say("  (the site doesn't answer)"); return; }
    const { windows, ...rest } = w;
    say(`  ${JSON.stringify(rest)}`);
    if (Array.isArray(windows)) { say(`  its windows (newest 25 of ${windows.length}):`); for (const x of windows.slice(-25)) say(`    ${JSON.stringify(x)}`); }
  });

  // ------------------------------------------------------------------------------------------
  await section("8. THE MACHINE (what the daemons' account can see; deploy/report.sh adds the services)", async () => {
    say(`  ${os.cpus().length} x ${os.cpus()[0]?.model ?? "?"}; memory ${(os.totalmem() / 2 ** 30).toFixed(1)} GB, free ${(os.freemem() / 2 ** 30).toFixed(1)} GB; load ${os.loadavg().map((x) => x.toFixed(2)).join(" ")}; up ${(os.uptime() / 86_400).toFixed(1)} days`);
    const size = (dir: string) => { try { return execSync(`du -sh ${JSON.stringify(dir)} 2>/dev/null | cut -f1`, { encoding: "utf8" }).trim(); } catch { return "?"; } };
    for (const d of ["ledger", "data", "sim", "costs", "status"]) if (fs.existsSync(path.join(home, d))) say(`  ${path.join(home, d).padEnd(28)} ${size(path.join(home, d))}`);
    try { say("  " + execSync(`df -h ${JSON.stringify(home)} | tail -1`, { encoding: "utf8" }).trim()); } catch { /* no df */ }
    sub("database sizes");
    if (fs.existsSync(dataDir())) table(fs.readdirSync(dataDir()).filter((f) => f.endsWith(".sqlite")).map((f) => ({ file: f, MB: (fs.statSync(path.join(dataDir(), f)).size / 2 ** 20).toFixed(1) })));
  });

  sim?.close(); dash?.close();
  process.stdout.write(out.join("\n") + "\n");
}

main().then(() => process.exit(0)).catch((e) => { process.stdout.write(out.join("\n") + `\n\nTHE READOUT STOPPED: ${e?.message ?? e}\n`); process.exit(1); });
