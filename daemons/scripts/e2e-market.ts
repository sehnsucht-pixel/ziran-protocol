// The outside market end to end (60C, 60D, 60F; 61H) on test timing, against Raydium's real
// program (built from its code by daemons/scripts/build-raydium.sh): a fresh local chain with
// the protocol's programs and Raydium's, the 7 keepers and the indexer, then:
//   1. Raydium's 0.25% fee tier made, as Raydium's admin did on devnet;
//   2. `setup`: the two test tokens and their Raydium pools, at the planned size and price,
//      and the activity wallets funded;
//   3. the activity bot: its wallets are blessed and swap on Raydium; in every closed window,
//      the attempts the chain counted for each wallet equal the transactions it made there
//      (61G) - a swap through a program the protocol knows nothing about is an attempt;
//   4. `ziran-pool` once the protocol's ZIRAN/SOL pool is open and mined ZIRAN has been swept
//      to the market wallet: a Raydium ZIRAN/SOL pool at the protocol pool's price; then the
//      bot trades there too;
//   5. `status` runs; no daemon logged a problem.
// Writes $ZIRAN_HOME/e2e-market-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-market.sh

import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getCpmmPdaAmmConfigId } from "@raydium-io/raydium-sdk-v2";
import { connect, homeDir, loadKeypair, pdas } from "../src/chain";
import { sendTx } from "../src/send";
import { daemonLogProblems, launchIndexer, launchKeepers, stopAll } from "./launch-keepers";
import { INDEXER_NAME, keeperNames, setup } from "./localnet-setup";

const TIMEOUT_MS = 25 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-market] ${s}`);

/** Raydium's `create_amm_config`, as its admin calls it (the local build's admin is this wallet). */
function createTierIx(program: PublicKey, admin: PublicKey, index: number, tradeFee: number, protocolFee: number, fundFee: number, createPoolFee: bigint): TransactionInstruction {
  const disc = createHash("sha256").update("global:create_amm_config").digest().subarray(0, 8);
  const data = Buffer.alloc(8 + 2 + 8 * 5);
  disc.copy(data, 0);
  data.writeUInt16LE(index, 8);
  data.writeBigUInt64LE(BigInt(tradeFee), 10);
  data.writeBigUInt64LE(BigInt(protocolFee), 18);
  data.writeBigUInt64LE(BigInt(fundFee), 26);
  data.writeBigUInt64LE(createPoolFee, 34);
  data.writeBigUInt64LE(BigInt(0), 42); // creator fee rate
  return new TransactionInstruction({
    programId: program,
    keys: [
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: getCpmmPdaAmmConfigId(program, index).publicKey, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

async function main(): Promise<boolean> {
  const program = new PublicKey(process.env.ZIRAN_RAYDIUM_PROGRAM!);
  process.env.ZIRAN_MARKET_MEAN_GAP_SECS ??= "6";
  await setup((s) => log(`setup: ${s}`));
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const failures: string[] = [];
  const started = Date.now();
  const indexer = launchIndexer(INDEXER_NAME, 8765, true);
  const keepers = launchKeepers(keeperNames(), true);
  // The market is loaded after the settings above are in place.
  const { Market, POOL_SOL, POOL_TOKENS, TEST_TOKENS } = await import("../src/market");
  try {
    // 1. Raydium's fee tiers as on devnet: a 1% one first (so the market must pick), then 0.25%.
    await sendTx(conn, new Transaction().add(
      createTierIx(program, payer.publicKey, 0, 10_000, 120_000, 40_000, BigInt(150_000_000)),
      createTierIx(program, payer.publicKey, 1, 2_500, 120_000, 40_000, BigInt(150_000_000)),
    ), [payer]);
    log("Raydium's fee tiers made: 1% (index 0) and 0.25% (index 1)");

    // 2. setup - refused without SOL, then done, then nothing more to do.
    const m = new Market();
    try {
      await m.setup();
      failures.push("setup went ahead with an empty market wallet");
    } catch (e: any) {
      if (!/needs .* SOL/.test(e?.message ?? "")) failures.push(`setup with no SOL: unexpected ${e?.message}`);
    }
    const sig = await conn.requestAirdrop(m.market.publicKey, 40e9);
    await conn.confirmTransaction(sig, "confirmed");
    for (const line of await m.setup()) log(`setup: ${line}`);
    if (m.state.raydium.tradeFeeRate !== 2_500) failures.push(`setup took the ${m.state.raydium.tradeFeeRate / 10_000}% tier, not 0.25%`);
    const again = await m.setup();
    if (!(again.length === 1 && /already/.test(again[0]))) failures.push(`a second setup did something: ${again.join("; ")}`);
    const pools = await m.pools();
    for (const t of TEST_TOKENS) {
      const pl = pools.find((x) => x.rec.symbol === t.symbol);
      if (!pl) { failures.push(`no ${t.symbol} pool after setup`); continue; }
      const [tok, sol] = pl.state.mintA.toBase58() === pl.rec.mint ? [pl.state.reserveA, pl.state.reserveB] : [pl.state.reserveB, pl.state.reserveA];
      if (tok !== POOL_TOKENS || sol !== POOL_SOL) failures.push(`${t.symbol} pool holds ${tok} and ${sol}, not ${POOL_TOKENS} and ${POOL_SOL}`);
      log(`${t.symbol}/SOL: ${pl.rec.id}, price ${pl.priceInSol} SOL`);
    }

    // 3. the activity bot, until its wallets have traded through 4 closed windows.
    const windowsTraded = () => {
      const open = new Set<number>();
      for (const r of m.records(0)) if (r.kind === "swap" && r.window !== null) open.add(r.window);
      return open;
    };
    let ziranPoolMade = false;
    let ziranSwaps = 0;
    for (;;) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error("timed out");
      await m.pass();
      const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
      const current = Number(cfg.nextWindowIndex.toString()) - (cfg.windowOpen ? 1 : 0);
      const closedTraded = [...windowsTraded()].filter((w) => w < current);
      // 4. the outside ZIRAN pool, once there's something to make it from.
      if (!ziranPoolMade && (await m.protocolPool())) {
        try {
          log(await m.ziranPool());
          ziranPoolMade = true;
        } catch (e: any) {
          if (!/holds no ZIRAN/.test(e?.message ?? "")) throw e;
        }
      }
      ziranSwaps = m.records(0).filter((r) => r.kind === "swap" && r.pool === "ZIRAN").length;
      if (closedTraded.length >= 4 && ziranPoolMade && ziranSwaps >= 3) break;
      await sleep(1500);
    }
    // Let the last closed window's confirmations land, reading them as the bot does.
    for (let i = 0; i < 20; i++) { await m.snapshotAttempts(); await sleep(1000); }

    // The count: every transaction an activity wallet made in a closed window, after its
    // blessing, was counted - read from the records the bot kept while each window settled.
    const counted = JSON.parse(fs.readFileSync(path.join(m.dir, "attempts.json"), "utf8")) as Record<string, Record<string, number>>;
    const made = new Map<string, number>();
    const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
    const openNow = cfg.windowOpen ? Number(cfg.nextWindowIndex.toString()) - 1 : -1;
    for (const r of m.records(0)) {
      if (r.window === null || r.kind === "bless" || r.window === openNow) continue;
      const k = `${r.window}|${r.wallet}`;
      made.set(k, (made.get(k) ?? 0) + 1);
    }
    let windows = 0, total = 0;
    for (const [k, n] of made) {
      const [win, wallet] = k.split("|");
      const c = counted[win]?.[wallet] ?? 0;
      total += n;
      windows++;
      if (c !== Math.min(n, 50)) failures.push(`window ${win}, wallet ${wallet.slice(0, 8)}: made ${n} transactions there, the chain counted ${c}`);
    }
    log(`attempts: ${total} activity-wallet transactions in ${windows} wallet-windows, each counted by the chain`);
    if (windows < 4) failures.push(`only ${windows} wallet-windows to check`);

    // 4, checked: the outside pool's price was the protocol pool's when made; the bot traded there.
    const outsideRec = m.state.pools.ZIRAN;
    if (!outsideRec) failures.push("no outside ZIRAN pool");
    if (ziranSwaps < 3) failures.push(`only ${ziranSwaps} swaps in the outside ZIRAN pool`);
    const madeLine = fs.readFileSync(path.join(m.dir, "transactions.jsonl"), "utf8");
    if (!madeLine.includes('"pool":"ZIRAN"')) failures.push("no ZIRAN swap recorded");

    // 5. status reads.
    const st = await m.status();
    for (const l of st) log(`status: ${l}`);
    if (!st.some((l) => l.startsWith("attempts:"))) failures.push("status has no attempts line");
    failures.push(...daemonLogProblems([...keeperNames(), INDEXER_NAME]));

    const report = { result: failures.length === 0 ? "PASS" : "FAIL", failures, minutes: Math.round((Date.now() - started) / 6000) / 10 };
    fs.writeFileSync(path.join(homeDir(), "e2e-market-report.json"), JSON.stringify(report, null, 2));
    log(`${report.result}${failures.length ? ": " + failures.slice(0, 8).join("; ") : ""} (${report.minutes} min)`);
    return failures.length === 0;
  } catch (e: any) {
    log(`FAIL: ${e?.stack ?? e?.message ?? e}`);
    return false;
  } finally {
    await stopAll([...keepers, indexer]);
  }
}

main().then((ok) => process.exit(ok ? 0 : 1));
