// The results view's server (step 6a, decisions IIIIIII-MMMMMMM).
//
// Read-only: it holds no keys (its "wallet" is a throwaway that never signs), answers
// only GET requests, and only reads - the chain, the keepers' watcher status files,
// and the alert log in $TAO_HOME. It serves the page (app/dist) and three JSON views:
//   GET /api/state    - everything as of now: protocol, current window, supply,
//                       pools, treasury, keepers, indexers, proposals, watchers
//   GET /api/history  - every settled window (one row each) and snapshots over time,
//                       for the charts (KKKKKKK: kept in its own SQLite file, so the
//                       charts cover the whole run), and trading volume per window
//                       (FFFFFFFF/GGGGGGGG: from the pools' own fee totals)
//   GET /api/alerts   - the latest alerts the daemons sent (newest first)
// and the app's views (step 6b-i, appviews.ts): /api/chapters, /api/app, /api/wallet and
// /api/wallets - the same kind of read, for the app's pages.
//
//   daemons/src/dashboard.ts [--port 8780] [--host 0.0.0.0]
// As a service: tao-dashboard.service. Listens on the home network (IIIIIII); the page
// shows nothing secret, and nothing it serves can change anything.

import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { NATIVE_MINT, chainClock, connect, dataDir, errorCode, homeDir, pdas } from "./chain";
import { PYTH_SOL_USD } from "./cranks";
import { Store } from "./store";
import { AppViews, chaptersView } from "./appviews";
import { SIM_WINDOW_SECS, timingFor } from "./timing";
import { rewardFor } from "./watcher";

const ROOT = path.join(__dirname, "..", "..");
const DIST = path.join(ROOT, "app", "dist");
const TEXT = [...JSON.parse(fs.readFileSync(path.join(ROOT, "data", "chapters.json"), "utf8")).full_text as string];
const UPTIME_PERIODS = 56; // tao-keeper UPTIME_PERIODS

const n = (x: any) => (x === null || x === undefined ? 0 : typeof x === "number" ? x : Number(x.toString()));
const s = (x: any) => (x === null || x === undefined ? "0" : x.toString()); // big numbers stay exact as text
const variant = (e: any) => (e && typeof e === "object" ? Object.keys(e)[0] : String(e));
const short = (k: PublicKey | string) => {
  const t = typeof k === "string" ? k : k.toBase58();
  return `${t.slice(0, 4)}…${t.slice(-4)}`;
};

/** tao-keeper's uptime_bps, in percent (the same arithmetic as the program). */
export function uptimePercent(bits: bigint, lastPeriod: number, registeredPeriod: number, nowPeriod: number): number {
  const window = Math.max(1, Math.min(UPTIME_PERIODS, nowPeriod - registeredPeriod + 1));
  const age = nowPeriod - lastPeriod;
  const current = age >= 0 && age < 64 ? (bits << BigInt(age)) & ((BigInt(1) << BigInt(64)) - BigInt(1)) : BigInt(0);
  const mask = window >= 64 ? (BigInt(1) << BigInt(64)) - BigInt(1) : (BigInt(1) << BigInt(window)) - BigInt(1);
  let present = 0;
  for (let v = current & mask; v > BigInt(0); v >>= BigInt(1)) present += Number(v & BigInt(1));
  return Math.floor((present * 10_000) / window) / 100;
}

/** Trading volume from the pools' fee totals (decision GGGGGGGG). Every swap pays
 *  fee = ceil(amount in x fee rate), in the token it pays in, and the pool keeps the running
 *  total by token; so between two snapshots, volume in = fee growth / fee rate. Each step
 *  uses the fee rate of the later snapshot (a governance change mid-step reads slightly off),
 *  and the rounding up adds at most 1/fee-rate base units per swap (334 at 0.30%). Volumes
 *  are base units; a window's volume is the growth between the snapshot taken as it closed
 *  and the one as the window before it closed. */
export function tradingFrom(snapshots: any[], windows: any[]) {
  const keys = ["sol_fees_q", "sol_fees_t", "usdc_fees_q", "usdc_fees_t"] as const;
  const cum: { at: number; v: bigint[]; row: any }[] = [];
  let prev: any = null;
  let v = [BigInt(0), BigInt(0), BigInt(0), BigInt(0)];
  for (const r of snapshots) {
    if (r.fee_bps === null || r.fee_bps === undefined || r.sol_fees_q === null || r.sol_fees_q === undefined) continue; // older rows
    const bps = BigInt(r.fee_bps);
    v = v.map((x, k) => x + ((BigInt(r[keys[k]]) - (prev ? BigInt(prev[keys[k]]) : BigInt(0))) * BigInt(10_000)) / bps);
    cum.push({ at: r.at, v, row: r });
    prev = r;
  }
  const at = (t: number) => {
    let best: (typeof cum)[number] | null = null;
    for (const c of cum) if (c.at <= t) best = c; else break;
    return best;
  };
  const units = (x: bigint, d: number) => Number(x) / 10 ** d;
  const perWindow = [];
  let before = [BigInt(0), BigInt(0), BigInt(0), BigInt(0)];
  for (const w of windows) {
    if (!w.closed_at) continue;
    const c = at(w.closed_at);
    if (!c) continue;
    const d = c.v.map((x, k) => x - before[k]);
    before = c.v;
    const solUsd = c.row.sol_usd ?? null;
    const usd = solUsd === null ? null
      : units(d[0], 9) * solUsd + units(d[1], 9) * (c.row.sol_price ?? 0) * solUsd + units(d[2], 6) + units(d[3], 9) * (c.row.usdc_price ?? 0);
    perWindow.push({ idx: w.idx, solIn: units(d[0], 9), solPoolTaoIn: units(d[1], 9), usdcIn: units(d[2], 6), usdcPoolTaoIn: units(d[3], 9), usd });
  }
  const last = cum.length ? cum[cum.length - 1].v : [BigInt(0), BigInt(0), BigInt(0), BigInt(0)];
  return {
    // Totals in base units (exact text): TAO/SOL buys (SOL in) and sells (TAO in), TAO/USDC the same.
    totals: { solPoolQuoteIn: last[0].toString(), solPoolTaoIn: last[1].toString(), usdcPoolQuoteIn: last[2].toString(), usdcPoolTaoIn: last[3].toString() },
    since: cum.length ? cum[0].at : null,
    windows: perWindow,
  };
}

/** Backing per TAO (the app's Asset Backing page; tao-amm's `quote_backing`, decision V):
 *  the treasury's SOL and USDC reserves plus the SOL and USDC side of the protocol's own
 *  pool positions, over all TAO in existence. TAO held anywhere counts for nothing. SOL is
 *  valued as the program values it - by the two pools' own prices - or, until TAO/USDC
 *  opens, by the Pyth price the treasury uses (`source` says which). Dollars; display only. */
export function backingOf(pools: any[], treasury: any, supply: bigint, pythSolUsd: number | null) {
  if (!treasury) return null;
  const sol = pools.find((x) => x.name === "TAO/SOL");
  const usdc = pools.find((x) => x.name === "TAO/USDC");
  const share = (p: any) => (p && BigInt(p.lpSupply) > BigInt(0) ? (BigInt(p.quoteReserve) * BigInt(p.protocolLp)) / BigInt(p.lpSupply) : BigInt(0));
  const lpSol = share(sol), lpUsdc = share(usdc);
  const implied = sol?.price && usdc?.price ? usdc.price / sol.price : null; // dollars per SOL, by the pools
  const solPrice = implied ?? pythSolUsd;
  const reserveSol = BigInt(treasury.solReserve), reserveUsdc = BigInt(treasury.usdcReserve);
  const solSide = Number(lpSol + reserveSol) / 1e9, usdcSide = Number(lpUsdc + reserveUsdc) / 1e6;
  const totalUsd = solPrice === null ? null : usdcSide + solSide * solPrice;
  const taoSupply = Number(supply) / 1e9;
  return {
    solPriceUsd: solPrice, source: implied !== null ? "pools" : pythSolUsd !== null ? "pyth" : null,
    protocolLpSol: lpSol.toString(), protocolLpUsdc: lpUsdc.toString(), reserveSol: reserveSol.toString(), reserveUsdc: reserveUsdc.toString(),
    reservesUsd: solPrice === null ? null : Number(reserveUsdc) / 1e6 + (Number(reserveSol) / 1e9) * solPrice,
    liquidityUsd: solPrice === null ? null : Number(lpUsdc) / 1e6 + (Number(lpSol) / 1e9) * solPrice,
    totalUsd, perTaoUsd: totalUsd === null || taoSupply <= 0 ? null : totalUsd / taoSupply,
  };
}

export class Dashboard {
  private readonly conn: Connection;
  private readonly p: any;
  private readonly a: ReturnType<typeof pdas>;
  private readonly store: Store;
  private server?: http.Server;
  private stopped = false;
  private lastSnapshotAt = 0;
  private names = new Map<string, string>();
  readonly views: AppViews;

  constructor(private readonly port: number, private readonly host: string) {
    const { conn, programs } = connect(Keypair.generate()); // never signs anything
    this.conn = conn;
    this.p = programs;
    this.a = pdas(programs);
    this.store = new Store(path.join(dataDir(), "dashboard.sqlite"));
    this.store.exec(`
      CREATE TABLE IF NOT EXISTS windows (
        idx INTEGER PRIMARY KEY, chapter INTEGER, character TEXT, ceremonial INTEGER,
        participants INTEGER, hash_winners INTEGER, facts INTEGER, blessings INTEGER, blessing_slots INTEGER,
        minted TEXT, expected TEXT, lottery_winner INTEGER, opened_at INTEGER, closed_at INTEGER);
      CREATE TABLE IF NOT EXISTS snapshots (
        at INTEGER PRIMARY KEY, supply TEXT, minted TEXT, burned TEXT, sol_price REAL, usdc_price REAL,
        pending_sol TEXT, blessed INTEGER, windows_settled INTEGER);`);
    // Trading (FFFFFFFF/GGGGGGGG): each snapshot also keeps both pools' fee totals (base
    // units, per token), the fee rate then, and SOL's dollar price. Added after the first
    // runs, so older snapshots have them empty (the store keeps its tables across updates).
    // backing: the protocol's assets per TAO, in dollars (the app's Asset Backing page).
    for (const col of ["sol_fees_q TEXT", "sol_fees_t TEXT", "usdc_fees_q TEXT", "usdc_fees_t TEXT", "fee_bps INTEGER", "sol_usd REAL", "backing REAL"]) {
      try { this.store.exec(`ALTER TABLE snapshots ADD COLUMN ${col}`); } catch { /* already there */ }
    }
    this.views = new AppViews(this.conn, this.p, this.a, this.store, (m) => this.log(m));
  }

  log(msg: string) {
    console.log(`${new Date().toISOString()} [dashboard] ${msg}`);
  }

  stop() {
    this.stopped = true;
    this.server?.close();
  }

  /** Names from the local setup (keeper-1 ...), where there is one; otherwise short addresses. */
  private nameOf(k: PublicKey): string {
    if (this.names.size === 0) {
      try {
        const setup = JSON.parse(fs.readFileSync(path.join(homeDir(), "setup.json"), "utf8"));
        for (const x of [...(setup.keepers ?? []), ...(setup.indexers ?? []), ...(setup.indexer ? [setup.indexer] : [])]) {
          if (x?.signing && x?.name) this.names.set(x.signing, x.name);
        }
      } catch {
        /* no local setup: short addresses */
      }
    }
    return this.names.get(k.toBase58()) ?? short(k);
  }

  /** SOL's dollar price from the Pyth account the treasury uses (display only; null if it
   *  can't be read). PriceUpdateV2: a fully verified message starts at byte 41; the price
   *  is 32 bytes in, the exponent 48 bytes in. */
  private async solUsd(): Promise<number | null> {
    const d = (await this.conn.getAccountInfo(PYTH_SOL_USD, "confirmed"))?.data;
    if (!d || d.length < 93 || d[40] !== 1) return null;
    const price = Number(d.readBigInt64LE(73));
    const expo = d.readInt32LE(89);
    return price > 0 && expo <= 0 && expo >= -18 ? price * 10 ** expo : null;
  }

  private async tokenAmount(account: PublicKey): Promise<bigint> {
    const info = await this.conn.getAccountInfo(account, "confirmed");
    return info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : BigInt(0);
  }

  async state() {
    const a = this.a;
    const p = this.p;
    const { slot, now } = await chainClock(this.conn);
    const cfg: any = await p.mining.account.protocolConfig.fetch(a.config);
    const genesis: any = await p.mining.account.genesisRecord.fetchNullable(a.genesis);
    const tr: any = await p.treasury.account.treasury.fetchNullable(a.treasury);
    const ammCfg: any = await p.amm.account.ammConfig.fetchNullable(a.ammConfig);
    const windowSecs = n(cfg.windowDurationSecs);
    const periodSecs = timingFor(windowSecs).heartbeatPeriodSecs; // HEARTBEAT_PERIOD_SECS for this build
    const nowPeriod = Math.floor(now / periodSecs);

    // The window in progress (or the last one opened).
    const next = n(cfg.nextWindowIndex);
    let current: any = null;
    if (next > 0) {
      const w: any = await p.mining.account.miningWindow.fetchNullable(a.window(next - 1));
      if (w) {
        const status = variant(w.status);
        const revealed = status !== "open";
        const ci = n(w.targetCharacterIndex);
        current = {
          index: next - 1, status, chapter: n(w.chapter), ceremonial: !!w.ceremonial,
          openedAt: n(w.openedAt), closesAt: n(w.closesAt), closedAt: n(w.closedAt),
          participants: n(w.participants), blessingSlots: n(w.blessingSlots), blessingsUsed: n(w.blessingsUsed),
          factsConfirmed: n(w.factsConfirmed), hashWinners: n(w.hashWinners),
          // The character stays hidden until the window closes and reveals it.
          character: revealed ? TEXT[ci] ?? "" : "?", characterIndex: revealed ? ci : null,
        };
      }
    }

    // Supply and burns.
    const mintInfo = await this.conn.getAccountInfo(a.taoMint, "confirmed");
    const supply = mintInfo ? mintInfo.data.readBigUInt64LE(36) : BigInt(0);
    const burns = tr
      ? { chapters: s(tr.taoBurnedChapters), protocol: s(tr.protocolTaoBurned), claims: s(tr.taoBurnedByClaims) }
      : { chapters: "0", protocol: "0", claims: "0" };

    // Pools.
    const solUsd = await this.solUsd();
    const feeBps = n(ammCfg?.feeBps);
    const pools: any[] = [];
    for (const [name, quote, quoteDecimals] of [["TAO/SOL", NATIVE_MINT, 9], ["TAO/USDC", tr?.usdcMint, 6]] as const) {
      if (!quote) continue;
      const pool: any = await p.amm.account.pool.fetchNullable(a.pool(quote));
      if (!pool) continue;
      const taoR = n(pool.taoReserve) / 1e9;
      const quoteR = n(pool.quoteReserve) / 10 ** quoteDecimals;
      const price = pool.open && taoR > 0 ? quoteR / taoR : null;
      pools.push({
        name, open: !!pool.open, taoReserve: s(pool.taoReserve), quoteReserve: s(pool.quoteReserve), quoteDecimals,
        price, lpSupply: s(pool.lpSupply),
        // The protocol's own share of the pool (its LP units; the rest belongs to other providers).
        protocolLp: s(await this.tokenAmount(pool.protocolLp)),
        // TAO's dollar price in this pool (TAO/SOL through SOL's Pyth price).
        priceUsd: price === null ? null : name === "TAO/SOL" ? (solUsd === null ? null : price * solUsd) : price,
        // Every swap fee ever charged, by the token paid in: quote = buys, TAO = sells.
        feesQuote: s(pool.quoteFeesTotal), feesTao: s(pool.taoFeesTotal),
        // The protocol's operations share (decision AA), in the quote token: paid out + still owed.
        opsQuote: (BigInt(s(pool.opsSettledQuote)) + BigInt(s(pool.opsOwedQuote))).toString(),
      });
    }

    // Treasury.
    const treasury = tr
      ? {
          pendingSol: s(Math.max(0, (await this.conn.getBalance(a.pendingSol, "confirmed")) - n(tr.pendingSolRentFloor))),
          solReserve: s(await this.tokenAmount(a.solReserve)), // wrapped SOL, held as a token account
          usdcReserve: s(await this.tokenAmount(a.usdcReserve)),
          waitingRoomTao: s(await this.tokenAmount(tr.taoAccount)),
          settlementsRecorded: n(tr.settlementsRecorded), settlementsPaired: n(tr.settlementsPaired),
          conversionsDone: n(tr.conversionsDone), keeperRequiredStake: s(tr.keeperRequiredStake),
          indexerRequiredStake: s(tr.indexerRequiredStake), chaptersEnded: n(tr.chaptersEnded), chaptersBurned: n(tr.chaptersBurned),
          // The settings governance can change (the app's Keepers and Governance pages).
          keeperStakeRateBps: n(tr.keeperStakeRateBps), indexerStakeRateBps: n(tr.indexerStakeRateBps),
          keeperUptimeBps: n(tr.keeperUptimeBps), indexerUptimeBps: n(tr.indexerUptimeBps),
          // The deposit float (MMMMMMMM): pays the rent of keepers' records, refunded on close.
          float: await (async () => {
            const book: any = await p.treasury.account.floatBook.fetchNullable(a.floatBook);
            if (!book) return null;
            return {
              balance: s(await this.conn.getBalance(a.depositFloat, "confirmed")), toppedUp: s(book.toppedUp),
              reimbursed: s(book.reimbursed), shortfalls: n(book.shortfalls),
            };
          })(),
        }
      : null;

    const backing = backingOf(pools, treasury, supply, solUsd);

    // Keepers and indexers: on-chain uptime, fee balance, and each keeper's watcher.
    const onDuty = new Set<string>();
    if (next > 0) {
      const w: any = await p.mining.account.miningWindow.fetchNullable(a.window(next - 1));
      if (w) {
        const list = w.rotationDrawn ? w.rotation.slice(0, n(w.rotationLen)) : w.inheritedRotation.slice(0, n(w.inheritedLen));
        list.forEach((k: PublicKey) => onDuty.add(k.toBase58()));
      }
    }
    const operator = async (acct: any, kind: "keeper" | "indexer") => {
      const o = acct.account;
      const name = this.nameOf(o.authority);
      let watcher: any = null;
      if (kind === "keeper") {
        const f = path.join(homeDir(), "status", `${name}.json`);
        if (fs.existsSync(f)) {
          const st = JSON.parse(fs.readFileSync(f, "utf8"));
          watcher = { ok: st.ok, problems: st.problems, checkedAt: st.checkedAt, windowsCheckedUpTo: st.windowsCheckedUpTo };
        }
      }
      return {
        name, kind, address: o.authority.toBase58(), status: variant(o.status), stake: s(o.stakeLamports),
        uptime: uptimePercent(BigInt(o.presenceBits.toString()), n(o.lastHeartbeatPeriod), n(o.registeredPeriod), nowPeriod),
        heartbeatAgo: (nowPeriod - n(o.lastHeartbeatPeriod)) * periodSecs,
        balance: s(await this.conn.getBalance(o.authority, "confirmed")),
        onDuty: onDuty.has(o.authority.toBase58()), watcher,
      };
    };
    const keepers = await Promise.all((await p.keeper.account.keeperOperator.all()).map((x: any) => operator(x, "keeper")));
    const indexers = await Promise.all((await p.indexer.account.indexerOperator.all()).map((x: any) => operator(x, "indexer")));
    const byName = (x: any, y: any) => x.name.localeCompare(y.name, undefined, { numeric: true });

    // Governance.
    const proposals = (await p.governance.account.proposal.all())
      .map((x: any) => {
        const pr = x.account;
        return {
          id: n(pr.id), param: variant(pr.param), value: s(pr.value), status: variant(pr.status),
          votesFor: s(pr.votesFor), votesAgainst: s(pr.votesAgainst), voters: n(pr.voters), eligible: n(pr.eligibleWallets),
          votingEndsAt: n(pr.votingEndsAt), executableAt: n(pr.executableAt), proposer: short(pr.proposer),
        };
      })
      .sort((x: any, y: any) => y.id - x.id);

    return {
      now, slot, servedAt: Math.floor(Date.now() / 1000),
      build: {
        testTiming: !!genesis?.testTimingBuild, windowSecs, meditationSecs: n(cfg.meditationDurationSecs),
        speed: !genesis?.testTimingBuild ? "production" : windowSecs === SIM_WINDOW_SECS ? "sim-10x" : "test",
      },
      protocol: {
        phase: variant(cfg.phase), paused: !!cfg.paused, pauseSignals: n(cfg.pauseSignals), ammPaused: !!ammCfg?.paused,
        woundDown: n(cfg.woundDownAt) > 0, windowOpen: !!cfg.windowOpen, nextWindowIndex: next,
        nextWindowEarliestAt: n(cfg.nextWindowEarliestAt), genesisStartsAt: n(cfg.genesisStartsAt),
        windowsSettled: n(cfg.windowsSettled), charactersRevealed: n(cfg.charactersRevealed), totalCharacters: TEXT.length,
        blessedWallets: n(cfg.blessedWalletCount), rotationSize: n(cfg.rotationSize),
        blessingSol: s(cfg.blessingLamportsCollected), accelerationSol: s(cfg.accelerationLamportsCollected),
      },
      current,
      supply: { supply: s(supply), minted: s(cfg.taoMinted), cap: "100000000000000000", burns },
      pools, treasury, feeBps, solUsd, backing,
      keepers: keepers.sort(byName), indexers: indexers.sort(byName),
      proposals,
      sim: this.simStatus(),
    };
  }

  /** A simulation's summary (5f-ii), when one is running on this chain: which run, and its
   *  trades by user type (HHHHHHHH). Null when there's no simulation. */
  private simStatus() {
    const f = path.join(homeDir(), "sim", "status.json");
    if (!fs.existsSync(f)) return null;
    try {
      const st = JSON.parse(fs.readFileSync(f, "utf8"));
      return { scenario: st.scenario, label: st.label, note: st.note, seed: st.seed, updatedAt: st.updatedAt, window: st.window, users: st.users, trades: st.trades ?? null, market: st.market ?? null };
    } catch {
      return null; // mid-write: the next reading has it
    }
  }

  private lastWindowSeen = "";

  /** Records newly settled windows (they never change) and, now and then, a snapshot. */
  async record(state: any) {
    const have = this.store.all("SELECT MAX(idx) m FROM windows")[0]?.m;
    let i = have === null || have === undefined ? 0 : have + 1;
    const next = state.protocol.nextWindowIndex;
    while (i < next) {
      const idx = Array.from({ length: Math.min(100, next - i) }, (_, k) => i + k);
      const infos = await this.conn.getMultipleAccountsInfo(idx.map((k) => this.a.window(k)), "confirmed");
      let stop = false;
      for (let k = 0; k < idx.length; k++) {
        const info = infos[k];
        if (!info) {
          // Skipped by the test-only fast-forward: nothing to show.
          this.store.run("INSERT OR IGNORE INTO windows (idx) VALUES (?)", idx[k]);
          continue;
        }
        const w: any = this.p.mining.coder.accounts.decode("miningWindow", info.data);
        if (variant(w.status) !== "settled") {
          stop = true;
          break;
        }
        const ci = n(w.targetCharacterIndex);
        this.store.run(
          "INSERT OR REPLACE INTO windows VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          idx[k], n(w.chapter), TEXT[ci] ?? "", w.ceremonial ? 1 : 0, n(w.participants), n(w.hashWinners), n(w.factsConfirmed),
          n(w.blessingsUsed), n(w.blessingSlots), s(w.minted), w.ceremonial ? "0" : rewardFor(ci).toString(),
          n(w.lotteryWinnerIndex), n(w.openedAt), n(w.closedAt)
        );
      }
      if (stop) break;
      i = idx[idx.length - 1] + 1;
    }
    // A snapshot every sixth of a window (10 s in test builds, 30 min in production), and one
    // as soon as a window closes or opens, so trading volume splits cleanly by window.
    const every = Math.max(10, Math.floor(state.build.windowSecs / 6));
    const seen = state.current ? `${state.current.index}:${state.current.status === "open" ? "open" : "closed"}` : "";
    if (state.now - this.lastSnapshotAt >= every || seen !== this.lastWindowSeen) {
      this.lastSnapshotAt = state.now;
      this.lastWindowSeen = seen;
      const b = state.supply.burns;
      const burned = BigInt(b.chapters) + BigInt(b.protocol) + BigInt(b.claims);
      const pool = (name: string) => state.pools.find((x: any) => x.name === name);
      this.store.run(
        `INSERT OR REPLACE INTO snapshots (at, supply, minted, burned, sol_price, usdc_price, pending_sol, blessed, windows_settled,
           sol_fees_q, sol_fees_t, usdc_fees_q, usdc_fees_t, fee_bps, sol_usd, backing) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        state.now, state.supply.supply, state.supply.minted, burned.toString(), pool("TAO/SOL")?.price ?? null, pool("TAO/USDC")?.price ?? null,
        state.treasury?.pendingSol ?? "0", state.protocol.blessedWallets, state.protocol.windowsSettled,
        pool("TAO/SOL")?.feesQuote ?? "0", pool("TAO/SOL")?.feesTao ?? "0", pool("TAO/USDC")?.feesQuote ?? "0", pool("TAO/USDC")?.feesTao ?? "0",
        state.feeBps || null, state.solUsd, state.backing?.perTaoUsd ?? null
      );
    }
  }

  history() {
    const windows = this.store.all("SELECT * FROM windows WHERE chapter IS NOT NULL ORDER BY idx");
    const snapshots = this.store.all("SELECT * FROM snapshots ORDER BY at");
    return { windows, snapshots, trading: tradingFrom(snapshots, windows) };
  }

  alerts(limit = 200) {
    const f = path.join(homeDir(), "alerts.jsonl");
    if (!fs.existsSync(f)) return [];
    const lines = fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).slice(-limit);
    return lines
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .reverse();
  }

  private cached: { at: number; body: string } | null = null;

  private async stateJson(): Promise<string> {
    // Many open pages share one read of the chain per second.
    if (this.cached && Date.now() - this.cached.at < 1000) return this.cached.body;
    const st = await this.state();
    this.cached = { at: Date.now(), body: JSON.stringify(st) };
    return this.cached.body;
  }

  private serve() {
    const types: Record<string, string> = {
      ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png",
      ".svg": "image/svg+xml", ".json": "application/json", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff",
    };
    this.server = http.createServer(async (req, res) => {
      const send = (code: number, body: string | Buffer, type = "application/json") => {
        res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        res.end(body);
      };
      if (req.method !== "GET" && req.method !== "HEAD") return send(405, JSON.stringify({ error: "read-only" }));
      const url = new URL(req.url ?? "/", "http://x");
      try {
        if (url.pathname === "/api/state") return send(200, await this.stateJson());
        if (url.pathname === "/api/history") return send(200, JSON.stringify(this.history()));
        if (url.pathname === "/api/alerts") return send(200, JSON.stringify(this.alerts()));
        // The app's views (appviews.ts).
        if (url.pathname === "/api/chapters") return send(200, JSON.stringify(chaptersView(JSON.parse(await this.stateJson()).protocol.charactersRevealed)));
        if (url.pathname === "/api/app") return send(200, JSON.stringify(await this.views.app(JSON.parse(await this.stateJson()))));
        if (url.pathname === "/api/wallets") return send(200, JSON.stringify(await this.views.wallets()));
        if (url.pathname === "/api/wallet") {
          const w = await this.views.wallet(url.searchParams.get("address") ?? "", JSON.parse(await this.stateJson()));
          return w ? send(200, JSON.stringify(w)) : send(400, JSON.stringify({ error: "that isn't a Solana address" }));
        }
        if (url.pathname.startsWith("/api/")) return send(404, JSON.stringify({ error: "no such view" }));
        // The page: files from app/dist only (never outside it); anything else gets the page itself.
        let file = path.normalize(path.join(DIST, decodeURIComponent(url.pathname)));
        if (!file.startsWith(DIST + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
          file = path.join(DIST, "index.html");
        }
        if (!fs.existsSync(file)) return send(503, "The page isn't built yet (deploy/update.sh builds it).", "text/plain");
        return send(200, fs.readFileSync(file), types[path.extname(file)] ?? "application/octet-stream");
      } catch (e: any) {
        return send(502, JSON.stringify({ error: `can't read the chain right now: ${errorCode(e)}` }));
      }
    });
    this.server.listen(this.port, this.host);
    this.log(`serving the results view on http://${this.host}:${this.port} (read-only)`);
  }

  async run() {
    this.serve();
    // Every 5 seconds; every 2 in the 60-second test build, where a wallet's window record
    // can be finished and closed within a few seconds (the app's views copy them, appviews.ts).
    let everyMs = 5000;
    while (!this.stopped) {
      try {
        const state = await this.state();
        everyMs = state.build.windowSecs <= 120 ? 2000 : 5000;
        await this.record(state);
        await this.views.record(state);
      } catch (e: any) {
        this.log(`recording failed: ${errorCode(e)}`);
      }
      await new Promise((r) => setTimeout(r, everyMs));
    }
    this.store.close();
  }
}

export { LAMPORTS_PER_SOL, anchor };

if (require.main === module) {
  const arg = (k: string) => {
    const i = process.argv.indexOf(`--${k}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const d = new Dashboard(Number(arg("port") ?? process.env.TAO_DASHBOARD_PORT ?? 8780), arg("host") ?? process.env.TAO_DASHBOARD_HOST ?? "0.0.0.0");
  process.on("SIGTERM", () => d.stop());
  process.on("SIGINT", () => d.stop());
  d.run().then(() => process.exit(0));
}
