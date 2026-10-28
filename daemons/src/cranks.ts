// The treasury and AMM chores keepers run (step 5c-i, decisions ZZZZZ-CCCCCC).
//
// All of these are permissionless; keepers do them with the same lead-and-back-up
// rule as the window chores (ZZZZZ). A crank that keeps failing is retried with
// growing delays and never holds up window work (CCCCCC).
//
//   pair         - pairs blessing SOL and waiting ZIRAN into ZIRAN/SOL after each settlement
//   fees         - cashes in the protocol LP's fee share of each open pool (50/40/10)
//   convert      - converts queued SOL to USDC (flash-fill: the keeper supplies USDC
//                  in the same transaction and receives the SOL - BBBBBB: locally the
//                  keeper already holds stand-in USDC; the real Jupiter route waits
//                  for the pre-mainnet fork run)
//   pair-usdc    - pairs converted USDC with queued ZIRAN into ZIRAN/USDC
//   stake        - once a day: stake requirements from protocol assets; then marks
//                  operators below it (their 14-day grace)
//   payouts      - each day, for keepers and indexers: open the day during its roll
//                  call, put present operators on the roll, pay each one (to its cold
//                  key), close the day
//
// Step 5c-ii:
//   governance   - finalizes every proposal whose vote has ended, and executes every
//                  passed one once its timelock is over, for every kind the program has
//                  (DDDDDD): settings, rotation size, wind-down, code upgrades, the
//                  freeze. An unknown kind is logged loudly and left alone. Also
//                  closes every vote receipt once its vote has ended; the rent goes
//                  back to the voter (LLLLLL).
//   eternal      - in the Eternal Journey: creates the burn vault once, routes newly
//                  received ZIRAN (half to the burn vault, half to the pools), and burns
//                  the vault at each chapter end (never below the 10M floor - the
//                  program enforces it).

import * as anchor from "@coral-xyz/anchor";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, SYSVAR_INSTRUCTIONS_PUBKEY, SYSVAR_RENT_PUBKEY, Transaction, TransactionInstruction,
} from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, Pdas, Programs, SystemProgram, TOKEN_PROGRAM_ID, errorCode, keeperSeasoned, listedKeepers, MIN_ON_DUTY, STAND_DOWN_PERIODS } from "./chain";
import { Timing } from "./timing";
import { sendTx } from "./send";
import type { OperatorBook } from "./operators";

/** Pyth's SOL/USD price account (pinned by the treasury; a stand-in locally). */
export { PYTH_SOL_USD } from "./route";
import { PYTH_SOL_USD, routeOn } from "./route";
const KEEPER_ROLE = 0;
const INDEXER_ROLE = 1;
const PAYOUT_DAY_PERIODS = 8;
/** An operator's first payout makes its three token accounts, which on its own can take
 *  close to the default 200,000 compute units (measured on a local chain: 143,000-
 *  200,000). Payouts ask for more room; the fee is the same. */
export const PAY_ALLOWANCE = ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 });

/** "Nothing to do right now" answers from the programs. */
export const CRANK_BENIGN = [
  "NoNewSettlement", "NothingToCollect", "NothingToConvert", "NothingToPair", "SolPoolNotReady", "AlreadyRefreshed",
  "NotRollCall", "RollCallOver", "RollCallNotOver", "NotEligible", "NotSeasoned", "NotPresent", "PayoutsPending", "PoolNotOpen",
  "already in use", "AccountNotInitialized", "ConversionActive", "Paused", "PriceDeviates",
  "NotAbsent", "TooFewOnDuty", "NotOnDutyList",
  "NotVoting", "VotingStillOpen", "NotPassed", "TimelockNotOver", "NothingToRoute", "NoChapterToBurn", "NotEternalJourney",
  // 39A, 39D: a ZIRAN/USDC opening or pairing waits for a price reading about 30 minutes old.
  "NoSettledPrice",
];

/** The upgradeable loader, and the six programs in ziran-governance's PROGRAM_IDS order. */
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const programData = (id: PublicKey) => PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0];
const PARAM = { AMM_FEE: 0, ROTATION_SIZE: 5, WIND_DOWN: 6, UPGRADE: 7, EMERGENCY_UPGRADE: 8, FREEZE: 9, LAST: 9 };

export function ataIx(payer: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  const ata = anchor.utils.token.associatedAddress({ mint, owner });
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // CreateIdempotent
  });
}

interface Ctx {
  conn: Connection;
  p: Programs;
  a: Pdas;
  me: Keypair;
  timing: Timing;
  now: number;
  /** The lead-and-back-up rule (keeper.ts); `offset` spreads cranks across keepers. */
  myTurn: (chore: string, offset: number) => boolean;
  act: (chore: string, fn: () => Promise<unknown>) => Promise<boolean | "benign">;
  log: (s: string) => void;
  /** 45C: every keeper and indexer, without searching for them each time (operators.ts). */
  books: { keeper: OperatorBook; indexer: OperatorBook };
  /** 45E: the keeper's own database (what it has finished with, kept across restarts). */
  store?: { get(key: string): any; set(key: string, value: any): void };
}

export class Cranks {
  /** 64B: operators found not eligible for a day's roll call (role, day, operator). */
  private readonly notEligible = new Set<string>();
  /** Per crank: consecutive real failures and when it may run next (CCCCCC). */
  private backoff = new Map<string, { failures: number; until: number }>();

  private allowed(name: string, now: number) {
    return (this.backoff.get(name)?.until ?? 0) <= now;
  }
  private result(name: string, ok: boolean | "benign", now: number, log: (s: string) => void, restSecs = 0) {
    if (ok !== false) {
      this.backoff.delete(name);
      // (21B) Nothing to do (or not this keeper's turn): with no deadline of minutes on
      // any of these chores, it isn't asked again for a few quiet intervals - each asking
      // costs several lookups and a trial transaction. Not on the test build.
      if (ok === "benign" && restSecs > 0) this.backoff.set(name, { failures: 0, until: now + restSecs });
      return;
    }
    const b = this.backoff.get(name) ?? { failures: 0, until: 0 };
    b.failures++;
    const wait = Math.min(3600, 5 * 2 ** Math.min(b.failures, 10));
    b.until = now + wait;
    this.backoff.set(name, b);
    log(`crank ${name} failed ${b.failures} time(s) in a row - retrying in ${wait} s`);
  }

  /** Runs every due crank once; never throws. */
  async run(c: Ctx) {
    const cranks: [string, number, () => Promise<boolean | "benign">][] = [
      ["pair", 1, () => this.pair(c)],
      ["fees", 2, () => this.fees(c)],
      ["convert", 3, () => this.convert(c)],
      ["pair-usdc", 4, () => this.pairUsdc(c)],
      ["stake", 5, () => this.stake(c)],
      ["observe", 7, () => this.observe(c)],
      ["payouts", 6, () => this.payouts(c)],
      ["governance", 8, () => this.governance(c)],
      ["eternal", 9, () => this.eternal(c)],
      ["absent", 10, () => this.absent(c)],
    ];
    for (const [name, offset, fn] of cranks) {
      if (!this.allowed(name, c.now)) continue;
      // The price log keeps its own cadence (LLLLLLLL): never rested.
      const rest = name === "observe" || c.timing.quietMs <= c.timing.pollMs ? 0 : (5 * c.timing.quietMs) / 1000;
      try {
        this.result(name, await fn(), c.now, c.log, rest);
      } catch (e) {
        c.log(`crank ${name}: ${errorCode(e)}`);
        this.result(name, false, c.now, c.log);
      }
    }
  }

  /** Runs `fn` as chore `id` if it's this keeper's turn; true/false = did/failed, "benign" = not needed. */
  private async chore(c: Ctx, id: string, offset: number, fn: () => Promise<unknown>): Promise<boolean | "benign"> {
    if (!c.myTurn(id, offset)) return "benign";
    return c.act(id, fn);
  }

  private async pair(c: Ctx) {
    const t: any = await c.p.treasury.account.treasury.fetch(c.a.treasury);
    if (t.settlementsRecorded <= t.settlementsPaired) return "benign";
    const a = c.a;
    const solPool = a.pool(NATIVE_MINT);
    return this.chore(c, `pair:${t.settlementsRecorded}`, 1, () =>
      c.p.treasury.methods.pairLiquidity().accounts({
        treasury: a.treasury, authority: a.treasuryAuthority, pendingSol: a.pendingSol, pairingSol: a.pairingSol,
        usdcQueueSol: a.usdcQueueSol, usdcQueueZiran: a.usdcQueueZiran, waitingRoom: a.treasuryZiran, ammConfig: a.ammConfig,
        solPool, ziranVault: a.poolAcct("ziran_vault", solPool), quoteVault: a.poolAcct("quote_vault", solPool),
        lpMint: a.poolAcct("lp_mint", solPool), protocolLp: a.poolAcct("protocol_lp", solPool),
        solPriceLog: a.priceLog(solPool), depositFloat: a.depositFloat, floatBook: a.floatBook,
        ammProgram: c.p.amm.programId, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      }).rpc()
    );
  }

  /** LLLLLLLL: a price reading of each open pool, once per reading interval (the program
   *  refuses one sooner, so it's skipped when the log's newest reading is that recent). */
  private async observe(c: Ctx) {
    const a = c.a;
    const t: any = await c.p.treasury.account.treasury.fetch(a.treasury);
    const epoch = Math.floor(c.now / c.timing.priceObsSecs);
    let result: boolean | "benign" = "benign";
    for (const quoteMint of [NATIVE_MINT, t.usdcMint as PublicKey]) {
      const pool = a.pool(quoteMint);
      const p: any = await c.p.amm.account.pool.fetchNullable(pool);
      if (!p?.open) continue;
      const log: any = await c.p.treasury.account.priceLog.fetchNullable(a.priceLog(pool));
      if (log && log.count > 0) {
        const newest = log.obs[(log.next + log.obs.length - 1) % log.obs.length];
        if (c.now - Number(newest.at) < c.timing.priceObsSecs) continue;
      }
      const tag = quoteMint.equals(NATIVE_MINT) ? "sol" : "usdc";
      const r = await this.chore(c, `observe:${tag}:${epoch}`, 7, () =>
        c.p.treasury.methods.observePrice().accounts({
          payer: c.me.publicKey, treasury: a.treasury, pool, priceLog: a.priceLog(pool), systemProgram: SystemProgram.programId,
        }).rpc()
      );
      if (r === false) result = false;
    }
    return result;
  }

  private async fees(c: Ctx) {
    const a = c.a;
    const t: any = await c.p.treasury.account.treasury.fetch(a.treasury);
    // Every few minutes in production (every 30 s locally): fees accumulate slowly.
    const epoch = Math.floor(c.now / (c.timing.pollMs <= 2000 ? 30 : 600));
    let result: boolean | "benign" = "benign";
    for (const quoteMint of [NATIVE_MINT, t.usdcMint as PublicKey]) {
      const pool = a.pool(quoteMint);
      const p: any = await c.p.amm.account.pool.fetchNullable(pool);
      if (!p?.open) continue;
      const tag = quoteMint.equals(NATIVE_MINT) ? "sol" : "usdc";
      const r = await this.chore(c, `fees:${tag}:${epoch}`, 2, () =>
        c.p.amm.methods.collectProtocolFees().accounts({
          pool, ziranVault: a.poolAcct("ziran_vault", pool), quoteVault: a.poolAcct("quote_vault", pool),
          lpMint: a.poolAcct("lp_mint", pool), protocolLp: a.poolAcct("protocol_lp", pool),
          treasuryQuoteReserve: quoteMint.equals(NATIVE_MINT) ? a.solReserve : a.usdcReserve,
          indexerPoolQuote: a.opPool("indexer_pool", quoteMint), keeperPoolQuote: a.opPool("keeper_pool", quoteMint),
          // 26C: the Eternal Journey's ZIRAN carve-out goes straight to the burn vault.
          treasuryBurnVault: PublicKey.findProgramAddressSync([Buffer.from("burn_vault")], c.p.treasury.programId)[0],
          tokenProgram: TOKEN_PROGRAM_ID,
        }).rpc()
      );
      if (r === false) result = false;
    }
    return result;
  }

  private genesisHash: string | null = null;
  private noRouteSaid = false;

  private async convert(c: Ctx) {
    const a = c.a;
    const queued = await tokenBalance(c.conn, a.usdcQueueSol);
    if (queued === BigInt(0)) return "benign";
    const t: any = await c.p.treasury.account.treasury.fetch(a.treasury);
    const usdc: PublicKey = t.usdcMint;
    const me = c.me.publicKey;
    const mySol = anchor.utils.token.associatedAddress({ mint: NATIVE_MINT, owner: me });
    const myUsdc = anchor.utils.token.associatedAddress({ mint: usdc, owner: me });
    // The keeper holds no USDC for this (13Q): the borrowed SOL is swapped in the middle of
    // the transaction - through the practice exchange here, through Jupiter on mainnet
    // (route.ts). A chain with no route: said once, and the conversion left alone.
    this.genesisHash ??= await c.conn.getGenesisHash();
    const route = await routeOn(c.p, this.genesisHash, usdc);
    if ("none" in route) {
      if (!this.noRouteSaid) { this.noRouteSaid = true; c.log(`SOL waits to be converted to USDC, but ${route.none}`); }
      return "benign";
    }
    this.noRouteSaid = false;
    return this.chore(c, `convert:${t.conversionsDone}`, 3, async () => {
      // One transaction: make sure both token accounts exist, borrow the queued SOL, swap
      // it, hand back at least 99% of its Pyth value in USDC. What the swap paid above
      // that stays with the keeper.
      const swap = await route.swap(me, queued, mySol, myUsdc);
      const begin = await c.p.treasury.methods.beginUsdcConversion(new anchor.BN(queued.toString())).accounts({
        converter: me, treasury: a.treasury, authority: a.treasuryAuthority, usdcQueueSol: a.usdcQueueSol,
        converterSol: mySol, pythSolUsd: PYTH_SOL_USD, instructions: SYSVAR_INSTRUCTIONS_PUBKEY, ammConfig: a.ammConfig,
        tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction();
      const finish = await c.p.treasury.methods.finishUsdcConversion().accounts({
        converter: me, treasury: a.treasury, converterUsdc: myUsdc, usdcQueueUsdc: a.usdcQueueUsdc, tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction();
      const tx = new Transaction().add(ataIx(me, me, NATIVE_MINT), ataIx(me, me, usdc), begin, ...swap, finish);
      return sendTx(c.conn, tx, [c.me]);
    });
  }

  private async pairUsdc(c: Ctx) {
    const a = c.a;
    const t: any = await c.p.treasury.account.treasury.fetch(a.treasury);
    if (t.conversionsDone <= t.conversionsPaired) return "benign";
    const usdcPool = a.pool(t.usdcMint);
    return this.chore(c, `pair-usdc:${t.conversionsDone}`, 4, () =>
      c.p.treasury.methods.pairUsdcLiquidity().accounts({
        treasury: a.treasury, authority: a.treasuryAuthority, usdcQueueUsdc: a.usdcQueueUsdc, usdcQueueZiran: a.usdcQueueZiran,
        ammConfig: a.ammConfig, usdcPool, pool: usdcPool, ziranVault: a.poolAcct("ziran_vault", usdcPool),
        quoteVault: a.poolAcct("quote_vault", usdcPool), lpMint: a.poolAcct("lp_mint", usdcPool),
        protocolLp: a.poolAcct("protocol_lp", usdcPool), usdcPriceLog: a.priceLog(usdcPool), solPool: a.pool(NATIVE_MINT),
        solPriceLog: a.priceLog(a.pool(NATIVE_MINT)), pythSolUsd: PYTH_SOL_USD,
        ammProgram: c.p.amm.programId, tokenProgram: TOKEN_PROGRAM_ID,
      }).rpc()
    );
  }

  private async stake(c: Ctx) {
    const a = c.a;
    const t: any = await c.p.treasury.account.treasury.fetch(a.treasury);
    const today = Math.floor(Math.floor(c.now / c.timing.heartbeatPeriodSecs) / PAYOUT_DAY_PERIODS);
    if (today <= t.lastStakeRefreshDay.toNumber()) return "benign";
    const solPool = a.pool(NATIVE_MINT);
    const usdcPool = a.pool(t.usdcMint);
    const r = await this.chore(c, `stake:${today}`, 5, () =>
      c.p.treasury.methods.refreshStakeRequirements().accounts({
        treasury: a.treasury, authority: a.treasuryAuthority, solReserve: a.solReserve, usdcReserve: a.usdcReserve,
        solPool, usdcPool, solProtocolLp: a.poolAcct("protocol_lp", solPool), usdcProtocolLp: a.poolAcct("protocol_lp", usdcPool),
        solPriceLog: a.priceLog(solPool), usdcPriceLog: a.priceLog(usdcPool), pythSolUsd: PYTH_SOL_USD, keeperRegistry: a.keeperRegistry, indexerRegistry: a.indexerRegistry,
        keeperProgram: c.p.keeper.programId, indexerProgram: c.p.indexer.programId,
      }).rpc()
    );
    if (r !== true) return r;
    // The requirement may have moved: mark (or clear) every operator's grace.
    for (const op of await c.books.keeper.all()) {
      await c.act(`checkstake:k:${op.publicKey.toBase58().slice(0, 8)}`, () =>
        c.p.keeper.methods.checkStake().accounts({ registry: a.keeperRegistry, operator: op.publicKey }).rpc()
      );
    }
    for (const op of await c.books.indexer.all()) {
      await c.act(`checkstake:i:${op.publicKey.toBase58().slice(0, 8)}`, () =>
        c.p.indexer.methods.checkStake().accounts({ registry: a.indexerRegistry, operator: op.publicKey }).rpc()
      );
    }
    return true;
  }

  /** The heartbeat period in which the duty list was last gone through and nobody on it
   *  was found absent (the list is read once a period: a keeper can only become
   *  stand-down-able when a period ends). */
  private absentCheckedIn = -1;
  /**
   * Standing down (30B): a keeper on the duty list that has sent no heartbeat for 8
   * periods in a row - a day - is taken off it, so a switched-off machine stops being
   * drawn. Never below 3 on the list (the program refuses). It loses nothing else, and
   * goes back on with its next heartbeat.
   */
  private async absent(c: Ctx): Promise<boolean | "benign"> {
    const period = Math.floor(c.now / c.timing.heartbeatPeriodSecs);
    if (period === this.absentCheckedIn) return "benign";
    // 45C: only keepers on the duty list can be stood down: read just those, by address.
    const onList = await listedKeepers(c.conn, c.p, c.a.keeperList);
    const records: any[] = onList.length ? await c.p.keeper.account.keeperOperator.fetchMultiple(onList.map((k) => c.a.keeperOperator(k))) : [];
    const gone = onList.map((k, j) => ({ publicKey: c.a.keeperOperator(k), account: records[j] }))
      .filter((op: any) => op.account && keeperSeasoned(op.account) && period - Number(op.account.lastHeartbeatPeriod) > STAND_DOWN_PERIODS);
    if (gone.length === 0) {
      this.absentCheckedIn = period;
      return "benign";
    }
    let result: boolean | "benign" = "benign";
    for (const op of gone) {
      // Read afresh each time: standing one down moves the list's last keeper into its place.
      const listed = await listedKeepers(c.conn, c.p, c.a.keeperList);
      if (listed.length <= MIN_ON_DUTY) break;
      const auth: PublicKey = (op.account as any).authority;
      if (!listed.some((k) => k.equals(auth))) continue;
      const last = listed[listed.length - 1];
      const missed = period - Number((op.account as any).lastHeartbeatPeriod) - 1;
      const r = await this.chore(c, `stand-down:${auth.toBase58().slice(0, 8)}:${(op.account as any).lastHeartbeatPeriod}`, 10, () =>
        c.p.keeper.methods.standDown().accounts({
          registry: c.a.keeperRegistry, keeperList: c.a.keeperList, operator: op.publicKey,
          movedOperator: last.equals(auth) ? null : c.a.keeperOperator(last),
        }).rpc()
      );
      if (r === true) c.log(`stood down keeper ${auth.toBase58().slice(0, 4)}..${auth.toBase58().slice(-4)}: no heartbeat for ${missed} periods in a row; it is off the duty list until its next heartbeat`);
      if (r === false) result = false;
    }
    return result;
  }

  private async payouts(c: Ctx) {
    let result: boolean | "benign" = "benign";
    for (const role of [KEEPER_ROLE, INDEXER_ROLE]) {
      const r = await this.payoutRole(c, role);
      if (r === false) result = false;
    }
    return result;
  }

  private async governance(c: Ctx): Promise<boolean | "benign"> {
    const g = c.p.governance;
    const at = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, g.programId)[0];
    const config = at(Buffer.from("governance"));
    const cfg: any = await g.account.governanceConfig.fetchNullable(config);
    if (!cfg) return "benign"; // governance not set up
    const authority = at(Buffer.from("governance_authority"));
    const ids: PublicKey[] = [c.p.mining, c.p.keeper, c.p.indexer, c.p.treasury, c.p.amm, g].map((x: any) => x.programId);
    let result: boolean | "benign" = "benign";
    const nextId = cfg.nextProposalId.toNumber();
    for (const pr of await this.openProposals(c, nextId)) {
      const p: any = pr.account;
      const id = p.id.toNumber();
      const common = {
        config, proposal: pr.publicKey, proposerState: at(Buffer.from("proposer"), p.proposer.toBuffer()),
        proposer: p.proposer, governanceAuthority: authority,
      };
      const hasBuffer = !p.buffer.equals(PublicKey.default);
      if ("voting" in p.status && c.now >= p.votingEndsAt.toNumber()) {
        // A rejected upgrade closes its buffer: pass it and the loader (unused otherwise).
        const r = await this.chore(c, `finalize-proposal:${id}`, 8, () =>
          g.methods.finalizeProposal(new anchor.BN(id)).accounts({ ...common, pendingSol: c.a.pendingSol })
            .remainingAccounts(hasBuffer ? [
              { pubkey: p.buffer, isWritable: true, isSigner: false }, { pubkey: LOADER, isWritable: false, isSigner: false },
            ] : []).rpc()
        );
        if (r === false) result = false;
      } else if ("passed" in p.status && c.now >= p.executableAt.toNumber() + c.timing.executionWindowSecs) {
        // 39R: passed but not applied within its 30 days (an upgrade after the freeze,
        // an emergency upgrade after the pause lifted): closed, the bond back to its
        // proposer, an upload returned.
        const r = await this.chore(c, `expire-proposal:${id}`, 8, () =>
          g.methods.expireProposal(new anchor.BN(id)).accounts({
            config, proposal: pr.publicKey, proposerState: common.proposerState, proposer: p.proposer, governanceAuthority: authority,
          }).remainingAccounts(hasBuffer ? [
            { pubkey: p.buffer, isWritable: true, isSigner: false }, { pubkey: LOADER, isWritable: false, isSigner: false },
          ] : []).rpc()
        );
        if (r === true) c.log(`proposal ${id} passed but wasn't applied within its window: closed, bond back to its proposer`);
        if (r === false) result = false;
      } else if ("passed" in p.status && c.now >= p.executableAt.toNumber()) {
        const plan = this.executionPlan(c, p, ids);
        if (!plan) {
          c.log(`WARNING: proposal ${id} has a kind this keeper doesn't know (setting ${p.param}) - not executing it`);
          continue;
        }
        const r = await this.chore(c, `execute-proposal:${id}`, 8, () =>
          g.methods.executeProposal(new anchor.BN(id)).accounts({ ...common, target: plan.target, targetProgram: plan.program, miningConfig: c.a.config })
            .remainingAccounts(plan.remaining.map(([pubkey, isWritable]) => ({ pubkey, isWritable, isSigner: false }))).rpc()
        );
        if (r === false) result = false;
      }
    }
    // Vote receipts whose vote has ended: close them, refunding each voter (LLLLLL).
    for (const v of await this.endedReceipts(c, nextId)) {
      const rec: any = v.account;
      if (c.now < rec.votingEndsAt.toNumber()) continue;
      const r = await this.chore(c, `close-vote:${v.publicKey.toBase58().slice(0, 8)}`, 8, () =>
        g.methods.closeVote(rec.proposalId).accounts({ voter: rec.voter, voteRecord: v.publicKey }).rpc()
      );
      if (r === false) result = false;
    }
    return result;
  }

  /** 45E: the oldest proposal number that may still be open (proposals close for good and
   *  numbers are never reused), and the proposals as last read. */
  private proposalsFrom = 1;
  private proposals = new Map<number, any>();
  private proposalAt = (c: Ctx, id: number) =>
    PublicKey.findProgramAddressSync([Buffer.from("proposal"), u64(id)], c.p.governance.programId)[0];

  /** Every proposal not yet closed, read at its address (by number, from the oldest that
   *  may still be open to the newest) - not searched for. */
  private async openProposals(c: Ctx, nextId: number): Promise<{ publicKey: PublicKey; account: any }[]> {
    const ids: number[] = [];
    for (let id = this.proposalsFrom; id < nextId; id++) ids.push(id);
    if (!ids.length) { this.proposals.clear(); return []; }
    const found: any[] = await c.p.governance.account.proposal.fetchMultiple(ids.map((id) => this.proposalAt(c, id)));
    this.proposals = new Map(ids.flatMap((id, k) => (found[k] ? [[id, found[k]]] : [])) as [number, any][]);
    let k = 0;
    while (k < ids.length && !found[k]) k++;
    this.proposalsFrom = k < ids.length ? ids[k] : nextId;
    return ids.flatMap((id, k) => (found[k] ? [{ publicKey: this.proposalAt(c, id), account: found[k] }] : []));
  }

  /** 45E: vote receipts to close: only for a proposal whose vote has ended (or that has
   *  closed), that had voters, and whose receipts haven't all been found closed - each
   *  such proposal's receipts are searched for at most once a heartbeat period, until
   *  none are left. Kept in the keeper's database: `votesFrom` (every proposal below it is
   *  done) and `votesDone:<id>`. The first time ever, one search of every receipt there
   *  is sets that up. */
  private readonly receiptsSearchedAt = new Map<number, number>();
  private async endedReceipts(c: Ctx, nextId: number): Promise<{ publicKey: PublicKey; account: any }[]> {
    const g = c.p.governance;
    const st = c.store;
    const done = (id: number) => st?.get(`votesDone:${id}`) !== undefined;
    const markDone = (id: number) => st?.set(`votesDone:${id}`, 1);
    const stored = st?.get("votesFrom");
    let from = stored === undefined ? undefined : Number(stored);
    if (from === undefined || !Number.isFinite(from)) {
      // First time: every receipt there is, once. A proposal whose vote has ended (or that
      // has closed) with none of its receipts left is done.
      const all = await g.account.voteRecord.all();
      const pending = new Set(all.map((v: any) => v.account.proposalId.toNumber()));
      for (let id = 1; id < nextId; id++) {
        const p = this.proposals.get(id);
        if (!pending.has(id) && !(p && c.now < p.votingEndsAt.toNumber())) markDone(id);
      }
      st?.set("votesFrom", 1);
      return all.filter((v: any) => c.now >= v.account.votingEndsAt.toNumber());
    }
    const out: { publicKey: PublicKey; account: any }[] = [];
    const every = c.timing.heartbeatPeriodSecs;
    for (let id = from; id < nextId; id++) {
      if (done(id)) continue;
      const p = this.proposals.get(id);
      if (p && c.now < p.votingEndsAt.toNumber()) continue; // still voting
      if (p && p.voters === 0) { markDone(id); continue; }
      const last = this.receiptsSearchedAt.get(id);
      if (last !== undefined && c.now - last < every) continue;
      this.receiptsSearchedAt.set(id, c.now);
      const left = await g.account.voteRecord.all([{ memcmp: { offset: 8, bytes: anchor.utils.bytes.bs58.encode(u64(id)) } }]);
      if (!left.length) { markDone(id); this.receiptsSearchedAt.delete(id); continue; }
      out.push(...left);
    }
    while (from < nextId && done(from)) from++;
    st?.set("votesFrom", from);
    return out;
  }

  /** The accounts `execute_proposal` needs for each kind of proposal (ziran-governance's lib.rs). */
  private executionPlan(c: Ctx, p: any, ids: PublicKey[]): { target: PublicKey; program: PublicKey; remaining: [PublicKey, boolean][] } | null {
    const a = c.a;
    const param: number = p.param;
    const value: number = p.value.toNumber();
    if (param === PARAM.AMM_FEE) return { target: a.ammConfig, program: c.p.amm.programId, remaining: [] };
    if (param >= 1 && param <= 4) return { target: a.treasury, program: c.p.treasury.programId, remaining: [] };
    if (param === PARAM.ROTATION_SIZE) return { target: a.config, program: c.p.mining.programId, remaining: [] };
    if (param === PARAM.WIND_DOWN) {
      const ammPauser = PublicKey.findProgramAddressSync([Buffer.from("amm_pauser")], c.p.mining.programId)[0];
      return {
        target: a.config, program: c.p.mining.programId,
        remaining: [[a.ammConfig, true], [ammPauser, false], [c.p.amm.programId, false], [a.treasury, true], [a.treasuryNotifier, false], [c.p.treasury.programId, false]],
      };
    }
    if (param === PARAM.UPGRADE || param === PARAM.EMERGENCY_UPGRADE) {
      if (value < 0 || value >= ids.length) return null;
      return {
        target: programData(ids[value]), program: LOADER,
        remaining: [[ids[value], true], [p.buffer, true], [SYSVAR_RENT_PUBKEY, false], [SYSVAR_CLOCK_PUBKEY, false]],
      };
    }
    if (param === PARAM.FREEZE) return { target: programData(ids[0]), program: LOADER, remaining: ids.map((id) => [programData(id), true] as [PublicKey, boolean]) };
    return null;
  }

  private async eternal(c: Ctx): Promise<boolean | "benign"> {
    const a = c.a;
    const t: any = await c.p.treasury.account.treasury.fetch(a.treasury);
    if (t.eternalJourneyAt.toNumber() === 0) return "benign";
    const burnVault = PublicKey.findProgramAddressSync([Buffer.from("burn_vault")], c.p.treasury.programId)[0];
    const common = { treasury: a.treasury, authority: a.treasuryAuthority, burnVault, ziranMint: a.ziranMint, tokenProgram: TOKEN_PROGRAM_ID };
    if (!(await c.conn.getAccountInfo(burnVault))) {
      return this.chore(c, "burn-vault", 9, () =>
        c.p.treasury.methods.initializeBurnVault().accounts({ payer: c.me.publicKey, ...common, systemProgram: SystemProgram.programId }).rpc()
      );
    }
    let result: boolean | "benign" = "benign";
    // 26B: once, tell the pools the Eternal Journey has begun (the ZIRAN carve-out burns from then on).
    const ammConfig = a.ammConfig;
    const cfg: any = await c.p.amm.account.ammConfig.fetch(ammConfig);
    if (!cfg.eternalJourney) {
      const r = await this.chore(c, "tell-amm-eternal", 9, () =>
        c.p.treasury.methods.tellAmmEternal().accounts({ treasury: a.treasury, authority: a.treasuryAuthority, ammConfig, ammProgram: c.p.amm.programId }).rpc()
      );
      if (r === false) result = false;
    }
    // Route ZIRAN that reached the waiting room since the last routing (to the pools, 26C).
    const waiting = await tokenBalance(c.conn, a.treasuryZiran);
    // 39C: the program routes only once a whole ZIRAN has arrived.
    if (waiting >= BigInt(t.ejZiranForPools.toString()) + BigInt(1_000_000_000)) {
      const r = await this.chore(c, `route:${waiting}`, 9, () =>
        c.p.treasury.methods.routeEternalZiran().accounts({ ...common, waitingRoom: a.treasuryZiran }).rpc()
      );
      if (r === false) result = false;
    }
    if (t.chaptersEnded > t.chaptersBurned) {
      const r = await this.chore(c, `burn-chapter:${t.chaptersBurned + 1}`, 9, () =>
        c.p.treasury.methods.burnChapter().accounts({ ...common, waitingRoom: a.treasuryZiran }).rpc()
      );
      if (r === false) result = false;
    }
    return result;
  }

  private async payoutRole(c: Ctx, role: number): Promise<boolean | "benign"> {
    const a = c.a;
    const t: any = await c.p.treasury.account.treasury.fetch(a.treasury);
    const period = Math.floor(c.now / c.timing.heartbeatPeriodSecs);
    const today = Math.floor(period / PAYOUT_DAY_PERIODS);
    const dayLen = PAYOUT_DAY_PERIODS * c.timing.heartbeatPeriodSecs;
    const rollCall = c.timing.rollCallSecs; // ROLL_CALL_SECS (was 24 hours on the 10x build too - fixed with 46G)
    const dayEnd = (d: number) => (d + 1) * dayLen;
    const seed = role === KEEPER_ROLE ? "keeper_pool" : "indexer_pool";
    const pools = {
      poolSol: a.opPool(seed as any, NATIVE_MINT), poolUsdc: a.opPool(seed as any, t.usdcMint), poolZiran: a.opPool(seed as any, a.ziranMint),
    };
    const dayPda = (d: number) =>
      PublicKey.findProgramAddressSync([Buffer.from("payout_day"), Buffer.from([role]), u64(d)], c.p.treasury.programId)[0];
    const entryPda = (pd: PublicKey, auth: PublicKey) =>
      PublicKey.findProgramAddressSync([Buffer.from("payout_entry"), pd.toBuffer(), auth.toBuffer()], c.p.treasury.programId)[0];
    const opPda = (auth: PublicKey) => (role === KEEPER_ROLE ? a.keeperOperator(auth) : a.indexerOperator(auth));
    const operators = await (role === KEEPER_ROLE ? c.books.keeper : c.books.indexer).all();
    let result: boolean | "benign" = "benign";
    const note = (r: boolean | "benign") => { if (r === false) result = false; };

    // The day that just ended: open it and hold its roll call while the roll call runs.
    const d = today - 1;
    if (d >= 0 && c.now >= dayEnd(d) && c.now < dayEnd(d) + rollCall) {
      const pd = dayPda(d);
      if (!(await c.conn.getAccountInfo(pd))) {
        note(await this.chore(c, `payday-open:${role}:${d}`, 6 + role, () =>
          c.p.treasury.methods.openPayoutDay(role, new anchor.BN(d)).accounts({
            payer: c.me.publicKey, treasury: a.treasury, payoutDay: pd, ...pools, systemProgram: SystemProgram.programId,
          }).rpc()
        ));
      }
      if (await c.conn.getAccountInfo(pd)) {
        for (const op of operators) {
          const auth: PublicKey = (op.account as any).authority;
          if (!("active" in (op.account as any).status)) continue;
          // A keeper still seasoning isn't paid (28B): the roll call would refuse it.
          if (role === KEEPER_ROLE && !keeperSeasoned(op.account)) continue;
          // 64B: an operator the program found not eligible for a day (its uptime over that
          // day, which can't change once the day is over) isn't put to it again every round.
          const once = `${role}:${d}:${auth.toBase58()}`;
          if (this.notEligible.has(once)) continue;
          const entry = entryPda(pd, auth);
          if (await c.conn.getAccountInfo(entry)) continue;
          let refused = "";
          note(await this.chore(c, `rollcall:${role}:${d}:${auth.toBase58().slice(0, 8)}`, 6 + role, async () => {
            try {
              return await c.p.treasury.methods.rollCall(role, new anchor.BN(d)).accounts({
                payer: c.me.publicKey, treasury: a.treasury, payoutDay: pd, operatorAuthority: auth, operator: opPda(auth),
                entry, work: a.keeperWork(auth), chores: a.choreTally(auth), systemProgram: SystemProgram.programId,
              }).rpc();
            } catch (e) {
              refused = errorCode(e);
              throw e;
            }
          }));
          if (refused.includes("NotEligible")) {
            this.notEligible.add(once);
            if (this.notEligible.size > 10_000) this.notEligible.clear();
          }
        }
      }
    }

    // Earlier days whose roll call is over: pay every entry, then close the day.
    // 45D: days are read at their addresses (role and day number) from the oldest that may
    // still be open; the whole program is searched for them only at the start and once a day.
    const days = await this.openDays(c, role, today, dayPda, (d) => c.now >= dayEnd(d) + rollCall);
    for (const pdAcc of days) {
      const day: any = pdAcc.account;
      const dn = day.day.toNumber();
      if (c.now < dayEnd(dn) + rollCall) continue;
      // 45D: a day's entries, at their addresses (the day and each operator in the book).
      // Only if the day's own count says more remain than were found (an operator who has
      // since left the book) is the program searched for them.
      const keys = operators.map((o: any) => entryPda(pdAcc.publicKey, (o.account as any).authority));
      const found: any[] = keys.length ? await c.p.treasury.account.payoutEntry.fetchMultiple(keys) : [];
      let entries: { publicKey: PublicKey; account: any }[] = keys.map((publicKey, k) => ({ publicKey, account: found[k] })).filter((e) => e.account);
      if (entries.length < day.entries - day.entriesSettled) {
        entries = await c.p.treasury.account.payoutEntry.all([{ memcmp: { offset: 8, bytes: pdAcc.publicKey.toBase58() } }]);
      }
      for (const e of entries) {
        const auth: PublicKey = (e.account as any).authority;
        const op: any = operators.find((o: any) => o.account.authority.equals(auth))?.account;
        // Pay goes to the operator's cold key (JJJJJ). If it no longer exists, nothing is paid.
        const payee: PublicKey = op ? op.withdrawAuthority : auth;
        note(await this.chore(c, `pay:${role}:${dn}:${auth.toBase58().slice(0, 8)}`, 6 + role, () =>
          c.p.treasury.methods.payOperator(role, new anchor.BN(dn)).accounts({
            payer: c.me.publicKey, treasury: a.treasury, authority: a.treasuryAuthority, payoutDay: pdAcc.publicKey,
            entry: e.publicKey, rentPayer: (e.account as any).rentPayer, operator: opPda(auth), payee, signingKey: auth, unwrap: a.unwrap(e.publicKey), ...pools,
            nativeMint: NATIVE_MINT, usdcMint: t.usdcMint, ziranMint: a.ziranMint,
            destSol: anchor.utils.token.associatedAddress({ mint: NATIVE_MINT, owner: payee }),
            destUsdc: anchor.utils.token.associatedAddress({ mint: t.usdcMint, owner: payee }),
            destZiran: anchor.utils.token.associatedAddress({ mint: a.ziranMint, owner: payee }),
            tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
          }).preInstructions([PAY_ALLOWANCE]).rpc()
        ));
      }
      if (entries.length === 0 && day.entriesSettled >= day.entries) {
        note(await this.chore(c, `payday-close:${role}:${dn}`, 6 + role, () =>
          c.p.treasury.methods.closePayoutDay(role, new anchor.BN(dn)).accounts({
            treasury: a.treasury, payoutDay: pdAcc.publicKey, opener: day.opener,
          }).rpc()
        ));
      }
    }
    return result;
  }

  /** 45D, per role: the oldest payout day that may still be open, and the day the program
   *  was last searched for them. */
  private readonly dayFrom = new Map<number, number>();
  private readonly daysSearchedOn = new Map<number, number>();

  /** The role's payout days that exist (any not yet closed), read at their addresses from
   *  the oldest that may still be open up to yesterday. A day no one opened during its roll
   *  call never can be, and a closed one never comes back: those are passed by for good. */
  private async openDays(c: Ctx, role: number, today: number, dayPda: (d: number) => PublicKey, rollCallOver: (d: number) => boolean) {
    const from = this.dayFrom.get(role);
    if (from === undefined || this.daysSearchedOn.get(role) !== today) {
      const days = await c.p.treasury.account.payoutDay.all([{ memcmp: { offset: 8, bytes: anchor.utils.bytes.bs58.encode(Buffer.from([role])) } }]);
      this.daysSearchedOn.set(role, today);
      this.dayFrom.set(role, days.length ? Math.min(...days.map((d: any) => d.account.day.toNumber())) : Math.max(0, today - 1));
      return days;
    }
    const wanted: number[] = [];
    for (let d = from; d <= today - 1; d++) wanted.push(d);
    if (!wanted.length) return [];
    const found: any[] = await c.p.treasury.account.payoutDay.fetchMultiple(wanted.map(dayPda));
    let next = from;
    for (let k = 0; k < wanted.length && !found[k] && rollCallOver(wanted[k]); k++) next = wanted[k] + 1;
    this.dayFrom.set(role, next);
    return wanted.map((d, k) => ({ publicKey: dayPda(d), account: found[k] })).filter((x) => x.account);
  }
}

function u64(i: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(i));
  return b;
}

async function tokenBalance(conn: Connection, account: PublicKey): Promise<bigint> {
  const info = await conn.getAccountInfo(account);
  if (!info) return BigInt(0);
  return BigInt((await conn.getTokenAccountBalance(account)).value.amount);
}
