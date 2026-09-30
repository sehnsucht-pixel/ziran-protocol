// The results view's server (step 6a, decisions IIIIIII-MMMMMMM).
//
// Read-only: it holds no keys (its "wallet" is a throwaway that never signs), answers
// only GET requests, and only reads - the chain, the keepers' watcher status files,
// and the alert log in $TAO_HOME. It serves the page (app/dist) and three JSON views:
//   GET /api/state    - everything as of now: protocol, current window, supply,
//                       pools, treasury, keepers, indexers, proposals, watchers
//   GET /api/history  - every settled window (one row each) and snapshots over time,
//                       for the charts (KKKKKKK: kept in its own SQLite file, so the
//                       charts cover the whole run)
//   GET /api/alerts   - the latest alerts the daemons sent (newest first)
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
import { Store } from "./store";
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

export class Dashboard {
  private readonly conn: Connection;
  private readonly p: any;
  private readonly a: ReturnType<typeof pdas>;
  private readonly store: Store;
  private server?: http.Server;
  private stopped = false;
  private lastSnapshotAt = 0;
  private names = new Map<string, string>();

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
    const pools: any[] = [];
    for (const [name, quote, quoteDecimals] of [["TAO/SOL", NATIVE_MINT, 9], ["TAO/USDC", tr?.usdcMint, 6]] as const) {
      if (!quote) continue;
      const pool: any = await p.amm.account.pool.fetchNullable(a.pool(quote));
      if (!pool) continue;
      const taoR = n(pool.taoReserve) / 1e9;
      const quoteR = n(pool.quoteReserve) / 10 ** quoteDecimals;
      pools.push({
        name, open: !!pool.open, taoReserve: s(pool.taoReserve), quoteReserve: s(pool.quoteReserve), quoteDecimals,
        price: pool.open && taoR > 0 ? quoteR / taoR : null, lpSupply: s(pool.lpSupply),
        feesQuote: s(pool.quoteFeesTotal), feesTao: s(pool.taoFeesTotal),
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
        }
      : null;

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
      pools, treasury,
      keepers: keepers.sort(byName), indexers: indexers.sort(byName),
      proposals,
    };
  }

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
    // A snapshot every sixth of a window (10 s in test builds, 30 min in production).
    const every = Math.max(10, Math.floor(state.build.windowSecs / 6));
    if (state.now - this.lastSnapshotAt >= every) {
      this.lastSnapshotAt = state.now;
      const b = state.supply.burns;
      const burned = BigInt(b.chapters) + BigInt(b.protocol) + BigInt(b.claims);
      const price = (name: string) => state.pools.find((x: any) => x.name === name)?.price ?? null;
      this.store.run(
        "INSERT OR REPLACE INTO snapshots VALUES (?,?,?,?,?,?,?,?,?)",
        state.now, state.supply.supply, state.supply.minted, burned.toString(), price("TAO/SOL"), price("TAO/USDC"),
        state.treasury?.pendingSol ?? "0", state.protocol.blessedWallets, state.protocol.windowsSettled
      );
    }
  }

  history() {
    return {
      windows: this.store.all("SELECT * FROM windows WHERE chapter IS NOT NULL ORDER BY idx"),
      snapshots: this.store.all("SELECT * FROM snapshots ORDER BY at"),
    };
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
      ".svg": "image/svg+xml", ".json": "application/json", ".ico": "image/x-icon", ".woff2": "font/woff2",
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
    while (!this.stopped) {
      try {
        await this.record(await this.state());
      } catch (e: any) {
        this.log(`recording failed: ${errorCode(e)}`);
      }
      await new Promise((r) => setTimeout(r, 5000));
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
