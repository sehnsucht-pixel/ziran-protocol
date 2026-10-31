// Starts one keeper daemon process per keeper key in $ZIRAN_HOME/keys (decision OOOOO:
// one signing key per process, the way separate operators will run them).
//
//   npx ts-node daemons/scripts/launch-keepers.ts            # all keeper-*.json keys
//   npx ts-node daemons/scripts/launch-keepers.ts keeper-1 keeper-2
//
// Ctrl-C stops them all. Each keeper also logs to $ZIRAN_HOME/logs/<name>.log.

import { AccountInfo, Connection, PublicKey } from "@solana/web3.js";
import { ChildProcess, spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { keysDir, logsDir } from "../src/chain";

const KEEPER_SCRIPT = path.join(__dirname, "..", "src", "keeper.ts");
const INDEXER_SCRIPT = path.join(__dirname, "..", "src", "indexer.ts");
const DASHBOARD_SCRIPT = path.join(__dirname, "..", "src", "dashboard.ts");

/** Starts an indexer daemon process serving candidate facts on `port`. */
export function launchIndexer(name: string, port: number, quiet = false): ChildProcess {
  return spawnDaemon(INDEXER_SCRIPT, ["--name", name, "--port", String(port)], name, quiet);
}

/** Starts the results view's server (6a; since 6b-ii-a also the practice wallet's routes) on 127.0.0.1:`port`. */
export function launchDashboard(port: number, quiet = true, host = "127.0.0.1"): ChildProcess {
  return spawnDaemon(DASHBOARD_SCRIPT, ["--port", String(port), "--host", host], "dashboard", quiet);
}

export function launchKeepers(names: string[], quiet = false, extraEnv: Record<string, string> = {}): ChildProcess[] {
  return names.map((name) => spawnDaemon(KEEPER_SCRIPT, ["--name", name], name, quiet, extraEnv));
}

function spawnDaemon(script: string, args: string[], name: string, quiet: boolean, extraEnv: Record<string, string> = {}): ChildProcess {
  {
    const child = spawn(process.execPath, ["-r", "ts-node/register/transpile-only", script, ...args], {
      env: { ...process.env, ...extraEnv, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --no-deprecation`.trim() },
      stdio: quiet ? ["ignore", "ignore", "inherit"] : ["ignore", "inherit", "inherit"],
    });
    child.on("exit", (code, sig) => {
      if (!quiet || (code !== 0 && sig !== "SIGTERM")) console.log(`[launcher] ${name} exited (code ${code}, signal ${sig})`);
    });
    return child;
  }
}

export function stopAll(children: ChildProcess[]): Promise<void> {
  return Promise.all(
    children.map(
      (c) =>
        new Promise<void>((resolve) => {
          if (c.exitCode !== null || c.signalCode !== null) return resolve();
          c.once("exit", () => resolve());
          c.kill("SIGTERM");
          setTimeout(() => c.kill("SIGKILL"), 15_000).unref();
        })
    )
  ).then(() => undefined);
}

if (require.main === module) {
  let names = process.argv.slice(2);
  if (names.length === 0) {
    names = fs.existsSync(keysDir())
      ? fs.readdirSync(keysDir()).filter((f) => /^keeper-.*\.json$/.test(f)).map((f) => f.replace(/\.json$/, "")).sort()
      : [];
  }
  if (names.length === 0) {
    console.error(`no keeper keys in ${keysDir()} - run daemons/scripts/localnet-setup.ts first`);
    process.exit(2);
  }
  console.log(`[launcher] starting ${names.join(", ")}`);
  const children = launchKeepers(names);
  const shutdown = () => stopAll(children).then(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

/** Lines where a daemon's own check or cycle failed (heartbeat, fact voting, watcher,
 *  a whole cycle), from $ZIRAN_HOME/logs/<name>.log - an end-to-end run must have none
 *  (5f-ii-a hotfix: a broken heartbeat check once logged a failure every few seconds
 *  for hours while everything else looked fine). */
export function daemonLogProblems(names: string[]): string[] {
  const out: string[] = [];
  for (const n of names) {
    const f = path.join(logsDir(), `${n}.log`);
    if (!fs.existsSync(f)) continue;
    const bad = fs.readFileSync(f, "utf8").split("\n").filter((l) => /(heartbeat check|fact voting|watcher check|stall check|tick|looking into indexers' reports|judging challenges|checking confirmed facts) failed|checking window \d+'s confirmed facts failed/.test(l));
    if (bad.length) out.push(`${n} logged ${bad.length} failed check(s), first: ${bad[0].slice(0, 160)}`);
  }
  return out;
}

/** Batch voting (XXXXXXXX): the keepers' own transactions for facts, counted from their
 *  logs - votes, outcomes and closings that went through - to set against the facts confirmed.
 *  Before batching every confirmed fact cost 7 (5 votes, 1 outcome, 1 closing). */
export function keeperSends(names: string[]): { votes: number; outcomes: number; closings: number; total: number; biggestVote: number } {
  const out = { votes: 0, outcomes: 0, closings: 0, total: 0, biggestVote: 0 };
  for (const n of names) {
    const f = path.join(logsDir(), `${n}.log`);
    if (!fs.existsSync(f)) continue;
    for (const l of fs.readFileSync(f, "utf8").split("\n")) {
      const m = l.match(/ did (vote|resolve|closefacts):\d+:\w+(?:\+(\d+))?/);
      if (!m) continue;
      if (m[1] === "vote") {
        out.votes++;
        out.biggestVote = Math.max(out.biggestVote, 1 + Number(m[2] ?? 0));
      } else if (m[1] === "resolve") out.outcomes++;
      else out.closings++;
    }
  }
  out.total = out.votes + out.outcomes + out.closings;
  return out;
}

/** The deposit float's books (MMMMMMMM): what's in the float plus what's tied up in the
 *  open records it paid for must equal everything ever put into it - to the lamport. */
export async function floatBooks(conn: Connection, p: any, a: any) {
  // Keepers keep voting and closing records while this reads, so one pass can see a record
  // that closes (refunding the float) before its balance is read. Read again until a pass
  // sees no record vanish and balances; a real imbalance persists and is reported.
  let pass: Awaited<ReturnType<typeof floatBooksOnce>> | null = null;
  for (let i = 0; i < 10; i++) {
    pass = await floatBooksOnce(conn, p, a);
    if (!pass.vanished && pass.float + pass.tiedUp === pass.toppedUp) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return pass!.result;
}

async function floatBooksOnce(conn: Connection, p: any, a: any) {
  const book: any = await p.treasury.account.floatBook.fetch(a.floatBook, "confirmed");
  const keys: PublicKey[] = [];
  // (Facts, payout records, the windows' own records - since 33A - and wallet tallies - 66.)
  for (const kind of ["miningFact", "participation", "miningWindow", "walletTally"]) {
    for (const r of await p.mining.account[kind].all()) if (r.account.rentPayer.equals(a.depositFloat)) keys.push(r.publicKey);
  }
  // The float and the records it paid for, read together (100 accounts a call).
  const infos: (AccountInfo<Buffer> | null)[] = [];
  const all = [a.depositFloat as PublicKey, ...keys];
  for (let i = 0; i < all.length; i += 100) infos.push(...(await conn.getMultipleAccountsInfo(all.slice(i, i + 100), "confirmed")));
  const float = BigInt(infos[0]?.lamports ?? 0);
  let tiedUp = BigInt(0);
  let records = 0;
  let vanished = false;
  for (const info of infos.slice(1)) {
    if (!info) { vanished = true; continue; }
    tiedUp += BigInt(info.lamports);
    records++;
  }
  const toppedUp = BigInt(book.toppedUp.toString());
  return { float, tiedUp, toppedUp, vanished, result: {
    balanced: float + tiedUp === toppedUp, float, tiedUp, toppedUp, records,
    reimbursed: BigInt(book.reimbursed.toString()), shortfalls: Number(book.shortfalls),
    detail: `float ${Number(float) / 1e9} SOL + ${records} open record(s) holding ${Number(tiedUp) / 1e9} SOL vs ${Number(toppedUp) / 1e9} SOL put in; ${Number(book.reimbursed) / 1e9} SOL paid out for records so far; ${book.shortfalls} shortfall(s)`,
  } };
}

/** 66 (piece 3): the keepers' own transactions in tally window `window`, from their logs -
 *  tally votes, proofs and closings that went through, and any per-transaction vote sent or
 *  tried (there should be none). */
export function tallySends(names: string[], window: number) {
  const out = { tallyVotes: 0, biggestTallyVote: 0, proofs: 0, closings: 0, factVotes: 0, factTries: 0, failed: 0 };
  for (const n of names) {
    const f = path.join(logsDir(), `${n}.log`);
    if (!fs.existsSync(f)) continue;
    for (const l of fs.readFileSync(f, "utf8").split("\n")) {
      const did = l.match(new RegExp(` did (tallies|prove|closetallies|vote):${window}:\\w+(?:\\+(\\d+))?`));
      if (did) {
        if (did[1] === "tallies") { out.tallyVotes++; out.biggestTallyVote = Math.max(out.biggestTallyVote, 1 + Number(did[2] ?? 0)); }
        else if (did[1] === "prove") out.proofs++;
        else if (did[1] === "closetallies") out.closings++;
        else out.factVotes++;
      }
      if (new RegExp(` vote:${window}:`).test(l)) out.factTries++;
      if (new RegExp(` (tallies|prove|closetallies):${window}:\\S+: FAILED`).test(l)) out.failed++;
    }
  }
  return out;
}
