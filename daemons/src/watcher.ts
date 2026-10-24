// The auto-pause watcher (step 5d, decisions HHHHHH-KKKKKK).
//
// Every keeper runs it inside its own daemon (IIIIII). Each check reads the accounts
// it needs in ONE call, so they're all from the same slot, and looks only for
// accounting facts that can't be broken unless something is wrong - never market
// conditions like price moves (HHHHHH):
//   1. ZIRAN supply is never more than ziran-mining minted minus what the protocol recorded
//      as burned. (Less is fine: any holder may burn their own ZIRAN.)
//   2. Minted never exceeds 100M.
//   3. The mint's authority is ziran-mining's PDA, or nobody once minting is retired -
//      never any other key.
//   4. Every settled window minted exactly its reward (one character's reward, or 0
//      for a ceremonial window).
//   5. Each pool's vaults hold at least the reserves its books record.
//   6. Pending SOL never drops below its rent floor.
//   7. Chapter burns never took the protocol's own accounting below the burn floor.
//
// A violation seen on two checks in a row (ruling out a read in the middle of an
// update) makes this keeper signal a pause - once. The program pauses only when 2/3
// of active keepers agree. Nothing ever resumes automatically (JJJJJJ): people running
// keepers investigate, then signal resume. Every check writes
// $ZIRAN_HOME/status/<keeper>.json, and a violation is logged as an ALERT (KKKKKK).

import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { NATIVE_MINT, Pdas, Programs, WINDOW_RETENTION_WINDOWS, homeDir } from "./chain";

export const TOTAL_SUPPLY = BigInt(100_000_000) * BigInt(1_000_000_000);
const TOTAL_CHARACTERS = 5288;
/** ziran-mining's flat reward per character (12,500,000 / 661 ZIRAN) in base units; the
 *  last character also gets the 8-unit remainder, so the total is exactly 100M. */
export function rewardFor(characterIndex: number): bigint {
  const base = TOTAL_SUPPLY / BigInt(TOTAL_CHARACTERS);
  return characterIndex === TOTAL_CHARACTERS - 1 ? base + (TOTAL_SUPPLY - base * BigInt(TOTAL_CHARACTERS)) : base;
}

/** Everything one check looks at, read at a single slot. */
export interface Snapshot {
  slot: number;
  supply: bigint;
  mintAuthority: PublicKey | null;
  expectedMintAuthority: PublicKey;
  ziranMinted: bigint;
  recordedBurns: bigint; // chapter burns + terminal-state burns + burn-to-claim
  chapterBurns: bigint;
  burnFloor: bigint;
  pools: { name: string; ziranReserve: bigint; quoteReserve: bigint; ziranVault: bigint; quoteVault: bigint }[];
  pendingSol: bigint;
  pendingSolRentFloor: bigint;
  /** Newly settled windows: what each minted, and what it should have. */
  settledWindows: { index: number; minted: bigint; expected: bigint }[];
}

/** A broken rule: `rule` (1-7, as numbered above) is what "two checks in a row" compares. */
export interface Violation {
  rule: number;
  detail: string;
}

/** The rules above, as a pure function (unit-tested in tests/daemons-watcher.ts). */
export function violations(s: Snapshot): Violation[] {
  const v: Violation[] = [];
  const add = (rule: number, detail: string) => v.push({ rule, detail });
  if (s.supply > s.ziranMinted - s.recordedBurns) {
    add(1, `supply ${s.supply} is more than minted ${s.ziranMinted} minus recorded burns ${s.recordedBurns}`);
  }
  if (s.ziranMinted > TOTAL_SUPPLY) add(2, `minted ${s.ziranMinted} is more than 100M ZIRAN`);
  if (s.mintAuthority && !s.mintAuthority.equals(s.expectedMintAuthority)) {
    add(3, `the ZIRAN mint's authority is ${s.mintAuthority.toBase58()}, not ziran-mining's PDA`);
  }
  for (const w of s.settledWindows) {
    if (w.minted !== w.expected) add(4, w.minted < BigInt(0) ? `window ${w.index} is missing` : `window ${w.index} minted ${w.minted}, not its reward ${w.expected}`);
  }
  for (const p of s.pools) {
    if (p.ziranVault < p.ziranReserve) add(5, `${p.name} pool's ZIRAN vault holds ${p.ziranVault}, less than its reserve ${p.ziranReserve}`);
    if (p.quoteVault < p.quoteReserve) add(5, `${p.name} pool's quote vault holds ${p.quoteVault}, less than its reserve ${p.quoteReserve}`);
  }
  if (s.pendingSol < s.pendingSolRentFloor) add(6, `pending SOL ${s.pendingSol} is below its rent floor ${s.pendingSolRentFloor}`);
  if (s.chapterBurns > BigInt(0) && s.ziranMinted - s.chapterBurns < s.burnFloor) {
    add(7, `chapter burns took the protocol's accounting to ${s.ziranMinted - s.chapterBurns}, below the floor ${s.burnFloor}`);
  }
  return v;
}

const tokenAmount = (data: Buffer) => data.readBigUInt64LE(64);

export class Watcher {
  private checkedUpTo = -1; // windows below this index are already checked
  private testBuild = false;
  private burnFloor = BigInt(0);
  private readonly injectAt = Number(process.env.ZIRAN_TEST_INJECT_VIOLATION_AT ?? 0);
  /** Settled windows never change: a wrong one stays wrong, so it's reported on every
   *  check from then on (otherwise it could never be seen "twice in a row"). */
  private sticky: Snapshot["settledWindows"] = [];

  constructor(
    private readonly conn: Connection,
    private readonly p: Programs,
    private readonly a: Pdas,
    private readonly name: string,
    private readonly log: (s: string) => void,
    checkedUpTo: number
  ) {
    this.checkedUpTo = checkedUpTo;
    if (this.injectAt) {
      this.log(`WARNING: ZIRAN_TEST_INJECT_VIOLATION_AT is set - this keeper will report a FAKE violation after ${this.injectAt} (tests only)`);
    }
  }

  get windowsCheckedUpTo() {
    return this.checkedUpTo;
  }

  /** Reads one snapshot and returns what's wrong with it (empty: all well). */
  async check(now: number): Promise<{ snapshot: Snapshot; problems: Violation[] }> {
    const a = this.a;
    if (this.burnFloor === BigInt(0)) {
      const g: any = await this.p.mining.account.genesisRecord.fetchNullable(a.genesis);
      this.burnFloor = g ? BigInt(g.burnFloorUnits.toString()) : BigInt(0);
      // Only the test build has the fast-forward (and its stub windows); the 10x sim
      // build is marked "not production" too, but can't skip windows (5f-i).
      const c: any = await this.p.mining.account.protocolConfig.fetch(a.config);
      this.testBuild = !!g?.testTimingBuild && c.windowDurationSecs.toNumber() <= 120;
    }
    const t0: any = await this.p.treasury.account.treasury.fetch(a.treasury);
    const pools = [
      { name: "ZIRAN/SOL", pool: a.pool(NATIVE_MINT) },
      { name: "ZIRAN/USDC", pool: a.pool(t0.usdcMint) },
    ];
    const keys = [
      a.ziranMint, a.config, a.treasury, a.pendingSol,
      ...pools.flatMap((x) => [x.pool, a.poolAcct("ziran_vault", x.pool), a.poolAcct("quote_vault", x.pool)]),
    ];
    const res = await this.conn.getMultipleAccountsInfoAndContext(keys, "confirmed");
    const [mint, cfgInfo, trInfo, pending, ...rest] = res.value;
    const cfg: any = this.p.mining.coder.accounts.decode("protocolConfig", cfgInfo!.data);
    const tr: any = this.p.treasury.coder.accounts.decode("treasury", trInfo!.data);
    const snapPools: Snapshot["pools"] = [];
    pools.forEach((x, k) => {
      const [poolInfo, ziranVault, quoteVault] = rest.slice(3 * k, 3 * k + 3);
      if (!poolInfo || !ziranVault || !quoteVault) return;
      const pool: any = this.p.amm.coder.accounts.decode("pool", poolInfo.data);
      if (!pool.open) return;
      snapPools.push({
        name: x.name, ziranReserve: BigInt(pool.ziranReserve.toString()), quoteReserve: BigInt(pool.quoteReserve.toString()),
        ziranVault: tokenAmount(ziranVault.data), quoteVault: tokenAmount(quoteVault.data),
      });
    });
    const hasAuthority = mint!.data.readUInt32LE(0) === 1;
    const chapterBurns = BigInt(tr.ziranBurnedChapters.toString());
    const snapshot: Snapshot = {
      slot: res.context.slot,
      supply: mint!.data.readBigUInt64LE(36),
      mintAuthority: hasAuthority ? new PublicKey(mint!.data.subarray(4, 36)) : null,
      expectedMintAuthority: a.mintAuthority,
      ziranMinted: BigInt(cfg.ziranMinted.toString()),
      recordedBurns: chapterBurns + BigInt(tr.protocolZiranBurned.toString()) + BigInt(tr.ziranBurnedByClaims.toString()),
      chapterBurns,
      burnFloor: this.burnFloor,
      pools: snapPools,
      pendingSol: BigInt(pending!.lamports),
      pendingSolRentFloor: BigInt(tr.pendingSolRentFloor.toString()),
      settledWindows: [],
    };
    const fresh = await this.newlySettledWindows(cfg.nextWindowIndex.toNumber());
    this.sticky.push(...fresh.filter((w) => w.minted !== w.expected));
    snapshot.settledWindows = [...this.sticky, ...fresh.filter((w) => w.minted === w.expected)];
    const problems = violations(snapshot);
    if (this.injectAt && now >= this.injectAt) problems.push({ rule: 0, detail: "TEST-INJECTED violation (ZIRAN_TEST_INJECT_VIOLATION_AT)" });
    this.writeStatus(now, snapshot, problems);
    return { snapshot, problems };
  }

  /** Settled windows not checked yet, oldest first, in batches of 100 accounts. */
  private async newlySettledWindows(next: number): Promise<Snapshot["settledWindows"]> {
    const out: Snapshot["settledWindows"] = [];
    let i = this.checkedUpTo + 1;
    while (i < next) {
      const idx = Array.from({ length: Math.min(100, next - i) }, (_, k) => i + k);
      const infos = await this.conn.getMultipleAccountsInfo(idx.map((n) => this.a.window(n)), "confirmed");
      let stop = false;
      for (let k = 0; k < idx.length; k++) {
        const info = infos[k];
        if (!info) {
          // No such window. One that 56 newer windows have opened after has been retired
          // (33B: its record closed, its deposit returned) - it was checked while it
          // stood, by the keepers running then. Otherwise: skipped by the test-only
          // fast-forward; production builds can't skip windows, so a gap among the
          // recent ones is itself a violation.
          const retired = idx[k] + WINDOW_RETENTION_WINDOWS < next;
          if (!this.testBuild && !retired) out.push({ index: idx[k], minted: BigInt(-1), expected: BigInt(0) });
          this.checkedUpTo = idx[k];
          continue;
        }
        const w: any = this.p.mining.coder.accounts.decode("miningWindow", info.data);
        if (!("settled" in w.status)) {
          stop = true; // check it again once it settles
          break;
        }
        // A test-only fast-forward stub: settled, empty, never opened for real.
        const stub = this.testBuild && w.openedAtSlot.eq(w.closedAtSlot) && w.rewardTotal.isZero() && w.minted.isZero();
        if (!stub) {
          const expected = w.ceremonial ? BigInt(0) : rewardFor(w.targetCharacterIndex);
          out.push({ index: idx[k], minted: BigInt(w.minted.toString()), expected });
        }
        this.checkedUpTo = idx[k];
      }
      if (stop) break;
      i = idx[idx.length - 1] + 1;
    }
    return out;
  }

  private writeStatus(now: number, s: Snapshot, problems: Violation[]) {
    const dir = path.join(homeDir(), "status");
    fs.mkdirSync(dir, { recursive: true });
    const status = {
      keeper: this.name,
      ok: problems.length === 0,
      checkedAt: now,
      slot: s.slot,
      problems: problems.map((p) => `rule ${p.rule}: ${p.detail}`),
      supply: s.supply.toString(),
      ziranMinted: s.ziranMinted.toString(),
      recordedBurns: s.recordedBurns.toString(),
      windowsCheckedUpTo: this.checkedUpTo,
    };
    const file = path.join(dir, `${this.name}.json`);
    fs.writeFileSync(file + ".tmp", JSON.stringify(status, null, 2));
    fs.renameSync(file + ".tmp", file);
  }
}

export { anchor };
