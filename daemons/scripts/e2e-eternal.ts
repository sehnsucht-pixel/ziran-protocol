// End-to-end check of the Eternal Journey chores (step 5c-ii, decision FFFFFF).
//
// The Eternal Journey starts only after all 5,288 windows, so this scenario uses the
// TEST-ONLY fast-forward (refused by production builds - the same one the program
// tests use) to jump the window counter. The keepers do everything else themselves:
//
//   1. local setup; 7 keeper daemons start and run window 0;
//   2. the test pauses the protocol (2/3 of keepers signal - the test holds their
//      keys), waits for every open window to settle, fast-forwards to the last
//      Genesis character, and resumes;
//   3. the keepers open and close window 5,287: Genesis ends, the Eternal Journey
//      begins after the chapter's meditation, and settling that window mints the
//      last reward (to the treasury, since nobody mined) and retires minting;
//   4. the test pauses and fast-forwards again, to the last character of chapter 1
//      second time round (window 5,346), and resumes;
//   5. the keepers open and close it (a chapter end), and must by themselves:
//      create the burn vault, tell the pools the Eternal Journey began (26B), route
//      the treasury's new ZIRAN to the pools (26C), and run the chapter's burn.
//   (Nothing is traded here - no pool is open without blessings - so the burn is of
//   an empty vault; the sell -> carve-out -> burn path is checked in tests/ziran-voting.ts.)
//   Checks: the Eternal Journey began; minting ended; the chapter's burn ran; the pools know;
//   supply = everything minted - everything burned, and never below the floor; the
//   burn vault is empty. Writes $ZIRAN_HOME/e2e-eternal-report.json. Exit 0 = pass.
//
//   daemons/scripts/e2e-eternal.sh

import * as anchor from "@coral-xyz/anchor";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { connect, errorCode, homeDir, keyFile, keysDir, loadKeypair, pdas } from "../src/chain";
import { launchKeepers, stopAll } from "./launch-keepers";
import { keeperNames, setup } from "./localnet-setup";

const TIMEOUT_MS = 20 * 60 * 1000;
/** Test builds' burn floor: 1,000 ZIRAN (production: 10M; see the genesis record). */
const TEST_FLOOR = BigInt(1_000) * BigInt(1_000_000_000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`${new Date().toISOString()} [e2e-eternal] ${s}`);

async function main() {
  await setup((s) => log(`setup: ${s}`));
  // (No indexer daemon runs in this scenario, so none records an address: keepers read nothing.)
  const payer = loadKeypair(process.env.ZIRAN_PAYER ?? path.join(os.homedir(), ".config", "solana", "id.json"));
  const { conn, programs: p } = connect(payer);
  const a = pdas(p);
  const keepers = keeperNames().map((n) => keyFile(keysDir(), n));
  const started = Date.now();
  let children: ReturnType<typeof launchKeepers> = [];
  const cfg = () => p.mining.account.protocolConfig.fetch(a.config) as Promise<any>;
  const treasury = () => p.treasury.account.treasury.fetch(a.treasury) as Promise<any>;
  const supply = async () => BigInt((await conn.getTokenSupply(a.ziranMint, "confirmed")).value.amount);
  const waitFor = async (what: string, ok: () => Promise<boolean>) => {
    while (!(await ok())) {
      if (Date.now() - started > TIMEOUT_MS) throw new Error(`timed out waiting for: ${what}`);
      for (const c of children) if (c.exitCode !== null) throw new Error("a keeper daemon exited");
      await sleep(2000);
    }
    log(what);
  };
  const ammPauser = PublicKey.findProgramAddressSync([Buffer.from("amm_pauser")], p.mining.programId)[0];
  const signal = (kind: "signalPause" | "signalResume", k: Keypair) =>
    p.mining.methods[kind]().accounts({
      keeper: k.publicKey, keeperOperator: a.keeperOperator(k.publicKey), keeperRegistry: a.keeperRegistry, config: a.config,
      signal: PublicKey.findProgramAddressSync([Buffer.from("pause_signal"), k.publicKey.toBuffer()], p.mining.programId)[0],
      ammConfig: a.ammConfig, ammPauser, ammProgram: p.amm.programId, systemProgram: SystemProgram.programId,
    }).signers([k]).rpc();
  /** Pause, let every opened window settle, fast-forward so `stub` is the last settled window, resume. */
  const jumpTo = async (stub: number) => {
    for (const k of keepers.slice(0, 5)) await signal("signalPause", k); // 5 of 7 = 2/3
    await waitFor(`paused; waiting for every opened window to settle before jumping to ${stub}`, async () => {
      const c = await cfg();
      return c.paused && !c.windowOpen && c.windowsSettled === c.nextWindowIndex.toNumber();
    });
    const prev = (await cfg()).nextWindowIndex.toNumber() - 1;
    await p.mining.methods.testFastForward(new anchor.BN(prev), new anchor.BN(stub)).accounts({
      payer: payer.publicKey, config: a.config, previous: a.window(prev), stub: a.window(stub), systemProgram: SystemProgram.programId,
    }).rpc();
    log(`TEST fast-forward: window ${prev} -> ${stub} (settled stub); resuming`);
    for (const k of keepers.slice(0, 5)) await signal("signalResume", k);
  };

  /** Whether `cond` comes true within `secs` seconds (never throws). */
  const waitForQuiet = async (cond: () => Promise<boolean>, secs: number) => {
    for (let i = 0; i < secs; i++) {
      if (await cond().catch(() => false)) return true;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  };

  log("starting 7 keeper daemons");
  children = launchKeepers(keeperNames(), true);
  try {
    await waitFor("window 0 is open", async () => (await cfg()).windowOpen);
    await jumpTo(5286);
    await waitFor("the keepers opened window 5,287, the last Genesis character", async () => (await cfg()).nextWindowIndex.toNumber() >= 5288);
    await waitFor("window 5,287 closed: Genesis is over, the Eternal Journey begins", async () => "eternalJourney" in (await cfg()).phase);
    await waitFor("window 5,287 settled: the last reward minted, minting retired", async () => {
      const w: any = await p.mining.account.miningWindow.fetch(a.window(5287));
      return "settled" in w.status;
    });
    const mintedTotal = await supply();
    await waitFor("the first ceremonial window (5,288) is open", async () => (await cfg()).nextWindowIndex.toNumber() >= 5289);
    await jumpTo(5345);
    await waitFor("the keepers opened window 5,346 (chapter 1's last character, second time round)", async () => (await cfg()).nextWindowIndex.toNumber() >= 5347);
    await waitFor("window 5,346 closed: chapter 1 ended, a burn is due", async () => (await treasury()).chaptersEnded >= 1);
    await waitFor("the keepers burned chapter 1", async () => (await treasury()).chaptersBurned >= 1);

    // --- checks ---------------------------------------------------------------
    const failures: string[] = [];
    const c = await cfg();
    const t = await treasury();
    const burned = BigInt(t.ziranBurnedChapters.toString());
    const now = await supply();
    const mintInfo = await conn.getAccountInfo(a.ziranMint);
    const mintAuthorityGone = mintInfo!.data.readUInt32LE(0) === 0;
    const burnVault = PublicKey.findProgramAddressSync([Buffer.from("burn_vault")], p.treasury.programId)[0];
    const vault = BigInt((await conn.getTokenAccountBalance(burnVault)).value.amount);
    if (!("eternalJourney" in c.phase)) failures.push("the Eternal Journey never began");
    if (!mintAuthorityGone) failures.push("minting was not retired after the last Genesis window settled");
    if (t.chaptersBurned < 1) failures.push("the chapter's burn never ran");
    if (!(await p.amm.account.ammConfig.fetch(a.ammConfig)).eternalJourney) failures.push("the keepers never told the pools the Eternal Journey began (26B)");
    if (now !== mintedTotal - burned) failures.push(`supply ${now} != minted ${mintedTotal} - burned ${burned}`);
    if (now < TEST_FLOOR) failures.push(`supply ${now} fell below the floor ${TEST_FLOOR}`);
    if (vault !== BigInt(0)) failures.push(`burn vault still holds ${vault}`);
    // 33B: window 0 is thousands of windows old after the jumps - a keeper has retired
    // its record, and the deposit went back to whoever paid it. The windows of the last
    // 56 are all still there.
    {
      const next = (await cfg()).nextWindowIndex.toNumber();
      const gone = await waitForQuiet(async () => (await p.mining.account.miningWindow.fetchNullable(a.window(0))) === null, 60);
      if (!gone) failures.push("window 0's record was never retired by the keepers, a minute after it could be");
      const newest: any = await p.mining.account.miningWindow.fetchNullable(a.window(next - 1));
      if (!newest) failures.push(`the newest window (${next - 1}) has no record`);
      log(`retiring (33B): window 0's record is ${gone ? "retired" : "STILL THERE"}; the newest window's record stands`);
    }
    // The auto-pause watcher (5d) must not mistake the Eternal Journey, retired
    // minting, burns or the test's fast-forward stubs for impossible states.
    for (const n of keeperNames()) {
      const f = path.join(homeDir(), "status", `${n}.json`);
      const st = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
      if (!st) failures.push(`${n} never wrote a watcher status`);
      else if (!st.ok) failures.push(`false alarm from ${n}'s watcher: ${st.problems.join("; ")}`);
    }
    const report = {
      result: failures.length === 0 ? "PASS" : "FAIL",
      failures,
      minutes: Math.round((Date.now() - started) / 6000) / 10,
      phase: Object.keys(c.phase)[0],
      mintedTotal: mintedTotal.toString(),
      burnedInChapterBurns: burned.toString(),
      supplyNow: now.toString(),
      chaptersEnded: t.chaptersEnded,
      chaptersBurned: t.chaptersBurned,
      earmarkedForPools: t.ejZiranForPools.toString(),
    };
    fs.writeFileSync(path.join(homeDir(), "e2e-eternal-report.json"), JSON.stringify(report, null, 2));
    log(JSON.stringify(report));
    log(`${report.result}${failures.length ? ": " + failures.join("; ") : ""}`);
    return failures.length === 0;
  } catch (e) {
    log(`FAIL: ${errorCode(e)}`);
    return false;
  } finally {
    await stopAll(children);
  }
}

main().then((ok) => process.exit(ok ? 0 : 1));
