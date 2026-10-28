// What a daemon costs to run (operator kit, piece 1; decisions 10S and 10V): every
// lookup it makes of the chain, by kind, and every transaction it sends.
//
// An operator's real bills are two: the SOL its signing key pays in transaction fees,
// and its access to a Solana node, which providers charge for by the lookup. Nobody but
// the daemon itself knows how many lookups it makes, so it counts them here and writes
// the running totals to $ZIRAN_HOME/costs/<name>.json once every 15 seconds. The results
// server reads those files (costs.ts) and counts the transactions that actually landed
// from the chain itself.
//
// The totals carry on across restarts (the file is read back at start), so a rate is
// always "the change between two readings", never "since the daemon last started".
//
// Since 2026-10-08 (decisions 21A, 21C, 21D):
//   - the file also keeps the last two days hour by hour, so the operator's own `status`
//     can say "lookups in the last 24 hours" without anyone else's help;
//   - it counts the times the node refused a request for being over its plan's limit;
//   - an operator that knows its site sends it the totals once a minute, signed with its
//     operator key - the site can't read another machine's files (or another account's).

import { Connection, Keypair } from "@solana/web3.js";
import { AsyncLocalStorage } from "async_hooks";
import { PRIORITIES, type AlertRecord } from "./alerts";
import * as fs from "fs";
import * as path from "path";
import { homeDir, nodeStats, IDL_DIR } from "./chain";
import { signWith, signedBy, signatureBytes } from "./reports";
import * as anchor from "@coral-xyz/anchor";

export type Role = "keeper" | "indexer";

/** One hour's counts (`hour`: hours since 1970, this machine's clock). */
export interface HourCount { hour: number; lookups: number; sent: number; refused: number; credits?: number; searches?: Record<string, number> }

/** 44D: what a node provider charges for each kind of request, in credits. Helius's rates
 *  (helius.dev/pricing, checked 2026-10-15): 1 credit a request, except a search of a whole
 *  program (getProgramAccounts), 10. (Helius also charges 10 for "archival" requests - old
 *  history; a daemon here reads only recent transactions, so none are counted as such.) */
export const CREDITS: Record<string, number> = { getProgramAccounts: 10 };
export const creditsOf = (method: string) => CREDITS[methodOf(method)] ?? 1;

// 58B (dev 2026-10-25): a lookup made while checking one fact - its record, its wallet's
// blessing - grows with the facts, not with time, but its kind (getAccountInfo, say) is the
// same as the steady watching's. Lookups made inside `forFacts` are counted under the kind
// with FOR_FACTS after it ("getAccountInfoForFacts"), so the site's sums (costs.ts) put them
// with the facts and project them as facts grow. (A read answered from a batch - 44B - is
// no lookup at all, and isn't counted either way.)
export const FOR_FACTS = "ForFacts";
const factScope = new AsyncLocalStorage<true>();
/** Runs `fn` with its lookups counted as made for a fact. */
export const forFacts = <T>(fn: () => Promise<T>): Promise<T> => factScope.run(true, fn);
/** The request's own kind, without FOR_FACTS. */
export const methodOf = (counted: string) => (counted.endsWith(FOR_FACTS) ? counted.slice(0, -FOR_FACTS.length) : counted);
export const countedForFacts = (counted: string) => counted.endsWith(FOR_FACTS);
/** Credits for a set of counts by kind. */
export const creditsFor = (lookups: Record<string, number>) => Object.entries(lookups).reduce((n, [m, k]) => n + k * creditsOf(m), 0);

/** 45B: what a whole-program search was looking for - the account type its first filter
 *  names (Anchor's `.all()` filters on the type's 8-byte tag at offset 0), from the
 *  interface files in daemons/idl. "Other" for a search with no such filter (a token
 *  program search, say). */
let tags: Map<string, string> | null = null;
function tagNames(): Map<string, string> {
  if (tags) return tags;
  tags = new Map();
  try {
    for (const f of fs.readdirSync(IDL_DIR)) {
      if (!f.endsWith(".json")) continue;
      const idl = JSON.parse(fs.readFileSync(path.join(IDL_DIR, f), "utf8"));
      for (const a of idl.accounts ?? []) if (Array.isArray(a.discriminator)) tags.set(anchor.utils.bytes.bs58.encode(Buffer.from(a.discriminator)), String(a.name));
    }
  } catch { /* no interface files: every search is "Other" */ }
  return tags;
}
export function searchName(args: unknown): string {
  const config = Array.isArray(args) ? (args[1] as any) : undefined;
  const first = Array.isArray(config?.filters) ? config.filters.find((f: any) => f?.memcmp && Number(f.memcmp.offset) === 0) : undefined;
  const name = typeof first?.memcmp?.bytes === "string" ? tagNames().get(first.memcmp.bytes) : undefined;
  return name && /^[A-Za-z]{1,40}$/.test(name) ? name : "Other";
}
/** Adds `b`'s counts into `a`. */
const addInto = (a: Record<string, number>, b: Record<string, number> | undefined) => { for (const [k, v] of Object.entries(b ?? {})) a[k] = (a[k] ?? 0) + v; return a; };

export interface MeterFile {
  name: string;
  role: Role;
  /** When counting began, and when this was written (seconds, this machine's clock). */
  since: number;
  at: number;
  /** Lookups of the chain so far, by the node's name for each kind ("getAccountInfo" ...). */
  lookups: Record<string, number>;
  /** Transactions handed to the node so far (landed or not). */
  sent: number;
  /** Times the node refused a request for being over its limit, so far (21C). */
  refused?: number;
  /** The last 48 hours, hour by hour (21D). */
  hours?: HourCount[];
  /** 45B: whole-program searches so far, by what they looked for ("IndexerOperator" ...). */
  searches?: Record<string, number>;
  /** 64A: lookups so far by the daemon's loop that made them ("main", "votes", ...), then by
   *  kind - where a daemon's lookups go, so its pacing can be checked. "other" is outside any loop. */
  byLoop?: Record<string, Record<string, number>>;
}

export const costsDir = () => path.join(homeDir(), "costs");
export const HOURS_KEPT = 48;
/** 21C: this many refusals within ten minutes means the node plan is too small. */
export const REFUSALS_THAT_MATTER = 5;
export const REFUSAL_WINDOW_SECS = 600;
/** One alert an hour about it, at most. */
export const REFUSAL_ALERT_EVERY_SECS = 3600;

/** What an operator's own counters say about the last 24 hours (21D): lookups, what that
 *  comes to in a 30-day month, transactions sent, and refusals. Counted over the hours
 *  the file holds: `hoursCounted` < 24 means the figures are scaled up from less (null if
 *  there is under an hour to go on). */
export function lastDay(file: Pick<MeterFile, "hours">, nowSecs: number): { hoursCounted: number; lookups: number; perMonth: number; credits: number; creditsPerMonth: number; sent: number; refused: number; searches: Record<string, number> } | null {
  const nowHour = Math.floor(nowSecs / 3600);
  // Whole hours only: the hour under way would read low.
  const hours = (file.hours ?? []).filter((h) => h.hour < nowHour && h.hour >= nowHour - 24);
  if (!hours.length) return null;
  const sum = (k: "lookups" | "sent" | "refused") => hours.reduce((n, h) => n + h[k], 0);
  const scale = 24 / hours.length;
  const lookups = Math.round(sum("lookups") * scale);
  // (An hour counted before 44D has no credits: its lookups stand in, at 1 each.)
  const credits = Math.round(hours.reduce((n, h) => n + (h.credits ?? h.lookups), 0) * scale);
  // 45B: searches by what they looked for, scaled the same way (hours before 45B have none).
  const searches: Record<string, number> = {};
  for (const h of hours) addInto(searches, h.searches);
  for (const k of Object.keys(searches)) searches[k] = Math.round(searches[k] * scale);
  return { hoursCounted: hours.length, lookups, perMonth: lookups * 30, credits, creditsPerMonth: credits * 30, sent: Math.round(sum("sent") * scale), refused: sum("refused"), searches };
}

// --- a reading sent to the site (21A) -------------------------------------------------

export const READING_DOMAIN = Buffer.from("ZIRAN cost reading v1\n");
export const READING_MAX_AGE_SECS = 300;
export const READING_MAX_BYTES = 16 * 1024;

export interface SignedReading { by: string; reading: MeterFile; sig: string }
/** How many alerts one reading may carry, and how long their texts may be (23L). */
export const READING_MAX_ALERTS = 10;
const ALERT_TEXT_MAX = { key: 80, title: 120, message: 500 };

/** Where an operator's alerts wait for the site (alerts.ts Alerter). */
export interface AlertOutbox { forSite(max?: number): AlertRecord[]; delivered(list: AlertRecord[]): void }

/** The exact bytes signed: the domain, who, and the reading as the JSON text sent. */
const readingMessage = (by: string, text: string) => Buffer.concat([READING_DOMAIN, Buffer.from(by + "\n"), Buffer.from(text)]);

/** A reading (without its hourly history - the site keeps its own) signed with the
 *  operator's key, as the text to POST. */
export function signReading(key: Keypair, reading: MeterFile, alerts: AlertRecord[] = []): string {
  const { hours: _hours, ...totals } = reading;
  const text = JSON.stringify(alerts.length ? { ...totals, alerts: alerts.slice(0, READING_MAX_ALERTS) } : totals);
  const by = key.publicKey.toBase58();
  return JSON.stringify({ by, reading: text, sig: anchor.utils.bytes.bs58.encode(signWith(key, readingMessage(by, text))) });
}

/** What the site makes of a posted reading: the reading and who signed it, or why not.
 *  It still has to check that `by` is a registered operator - that needs the chain. */
export function checkReading(body: any, nowSecs: number): { by: string; reading: MeterFile; alerts: AlertRecord[] } | { why: string } {
  if (!body || typeof body.by !== "string" || typeof body.reading !== "string" || typeof body.sig !== "string") return { why: "not a signed reading" };
  if (body.reading.length > READING_MAX_BYTES) return { why: "too large" };
  const sig = signatureBytes(body.sig);
  let ok = false;
  try { ok = !!sig && signedBy(body.by, readingMessage(body.by, body.reading), sig); } catch { ok = false; }
  if (!ok) return { why: "the signature isn't that operator's" };
  let r: any;
  try { r = JSON.parse(body.reading); } catch { return { why: "not a reading" }; }
  const whole = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
  if (!r || (r.role !== "keeper" && r.role !== "indexer") || typeof r.name !== "string" || !whole(r.since) || !whole(r.at) || !whole(r.sent)
    || typeof r.lookups !== "object" || r.lookups === null || Object.keys(r.lookups).length > 64 || !Object.entries(r.lookups).every(([k, v]) => /^[A-Za-z]{1,40}$/.test(k) && whole(v))
    || (r.refused !== undefined && !whole(r.refused))
    || (r.searches !== undefined && (typeof r.searches !== "object" || r.searches === null || Object.keys(r.searches).length > 64 || !Object.entries(r.searches).every(([k, v]) => /^[A-Za-z]{1,40}$/.test(k) && whole(v))))) return { why: "not a reading" };
  if (Math.abs(nowSecs - r.at) > READING_MAX_AGE_SECS) return { why: "too old (or this machine's clock and the operator's disagree)" };
  // 23L: the operator's alerts, if it sent any - each one checked whole, or the reading isn't taken.
  const text = (x: unknown, max: number) => typeof x === "string" && x.length > 0 && x.length <= max;
  const alerts = r.alerts ?? [];
  if (!Array.isArray(alerts) || alerts.length > READING_MAX_ALERTS
    || !alerts.every((a: any) => a && whole(a.at) && a.at <= nowSecs + READING_MAX_AGE_SECS && text(a.key, ALERT_TEXT_MAX.key) && text(a.title, ALERT_TEXT_MAX.title)
      && text(a.message, ALERT_TEXT_MAX.message) && PRIORITIES.includes(a.priority))) return { why: "its alerts aren't as they should be" };
  return {
    by: body.by,
    reading: { name: r.name.slice(0, 64), role: r.role, since: r.since, at: r.at, lookups: r.lookups, sent: r.sent, refused: r.refused ?? 0, ...(r.searches ? { searches: r.searches } : {}) },
    alerts: alerts.map((a: any) => ({ at: a.at, key: a.key, title: a.title, priority: a.priority, message: a.message })),
  };
}

export class Meter {
  readonly lookups: Record<string, number> = {};
  /** 45B: whole-program searches, by what they looked for. */
  readonly searches: Record<string, number> = {};
  /** 64A: lookups by loop, then kind (see MeterFile.byLoop). */
  readonly byLoop: Record<string, Record<string, number>> = {};
  /** 64A: tells the meter which loop is running (the daemon's batched reads know). */
  loopOf: () => string | undefined = () => undefined;
  sent = 0;
  refused = 0;
  private hours: HourCount[] = [];
  private since: number;
  private timer?: NodeJS.Timeout;
  private poster?: NodeJS.Timeout;
  /** The node's refusal count (this process) when last folded in. */
  private refusedSeen = nodeStats.refused;
  /** When the node refused lately (seconds), for the alert rule. */
  private refusals: number[] = [];
  private alertedAt = -Infinity;

  constructor(readonly name: string, readonly role: Role, private readonly now: () => number = () => Math.floor(Date.now() / 1000), private readonly dir: string | null = costsDir()) {
    this.since = this.now();
    // Carry on from the last totals written, if there are any.
    try {
      if (this.dir) {
        const old: MeterFile = JSON.parse(fs.readFileSync(path.join(this.dir, `${name}.json`), "utf8"));
        if (old.name === name && old.role === role) {
          Object.assign(this.lookups, old.lookups);
          if (old.searches) Object.assign(this.searches, old.searches);
          if (old.byLoop) for (const [k, v] of Object.entries(old.byLoop)) this.byLoop[k] = { ...v };
          this.sent = old.sent;
          this.since = old.since;
          this.refused = old.refused ?? 0;
          this.hours = Array.isArray(old.hours) ? old.hours.filter((h) => h && Number.isFinite(h.hour)) : [];
        }
      }
    } catch {
      /* no file yet: counting begins now */
    }
  }

  private thisHour(): HourCount {
    const hour = Math.floor(this.now() / 3600);
    let h = this.hours[this.hours.length - 1];
    if (!h || h.hour !== hour) {
      h = { hour, lookups: 0, sent: 0, refused: 0, credits: 0 };
      this.hours.push(h);
      this.hours = this.hours.filter((x) => x.hour > hour - HOURS_KEPT);
    }
    return h;
  }

  /** One request to the node. Sending a transaction is counted apart from looking something up. */
  count(method: string, args?: unknown) {
    const h = this.thisHour();
    if (method === "sendTransaction") { this.sent++; h.sent++; }
    else {
      // 58B: getTransaction is a fact's lookup wherever it's made; anything else inside a fact's check is counted as one.
      const as = factScope.getStore() && method !== "getTransaction" ? method + FOR_FACTS : method;
      this.lookups[as] = (this.lookups[as] ?? 0) + 1; h.lookups++; h.credits = (h.credits ?? 0) + creditsOf(method);
      const loop = this.loopOf() ?? "other";
      const l = (this.byLoop[loop] ??= {});
      l[as] = (l[as] ?? 0) + 1;
    }
    if (method === "getProgramAccounts") {
      const what = searchName(args);
      this.searches[what] = (this.searches[what] ?? 0) + 1;
      h.searches = addInto(h.searches ?? {}, { [what]: 1 });
    }
  }

  /** The node said "over your limit" `n` more times. */
  countRefused(n: number) {
    if (n <= 0) return;
    this.refused += n;
    this.thisHour().refused += n;
    const t = this.now();
    for (let i = 0; i < Math.min(n, REFUSALS_THAT_MATTER); i++) this.refusals.push(t);
  }

  /** 21C: whether to say, now, that the node plan is refusing requests - several refusals
   *  within ten minutes, and not said within the last hour. Returns how many, or null. */
  refusalAlertDue(): number | null {
    this.foldRefusals();
    const t = this.now();
    this.refusals = this.refusals.filter((x) => t - x <= REFUSAL_WINDOW_SECS);
    if (this.refusals.length < REFUSALS_THAT_MATTER || t - this.alertedAt < REFUSAL_ALERT_EVERY_SECS) return null;
    this.alertedAt = t;
    return this.refusals.length;
  }

  private foldRefusals() {
    const n = nodeStats.refused - this.refusedSeen;
    this.refusedSeen = nodeStats.refused;
    this.countRefused(n);
  }

  /** Counts every request this connection makes, single or batched. */
  watch(conn: Connection): this {
    const c = conn as any;
    const single = c._rpcRequest, batch = c._rpcBatchRequest;
    if (typeof single === "function") c._rpcRequest = (method: string, args: unknown[]) => { this.count(method, args); return single(method, args); };
    if (typeof batch === "function") c._rpcBatchRequest = (requests: { methodName: string; args?: unknown[] }[]) => { for (const r of requests) this.count(r.methodName, r.args); return batch(requests); };
    return this;
  }

  snapshot(): MeterFile {
    this.foldRefusals();
    return { name: this.name, role: this.role, since: this.since, at: this.now(), lookups: { ...this.lookups }, sent: this.sent, refused: this.refused, hours: this.hours.map((h) => ({ ...h, ...(h.searches ? { searches: { ...h.searches } } : {}) })), searches: { ...this.searches }, byLoop: Object.fromEntries(Object.entries(this.byLoop).map(([k, v]) => [k, { ...v }])) };
  }

  /** Writes the totals now (whole file at once, so a reader never sees half of one). */
  write() {
    if (!this.dir) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const file = path.join(this.dir, `${this.name}.json`);
      fs.writeFileSync(file + ".tmp", JSON.stringify(this.snapshot()));
      fs.renameSync(file + ".tmp", file);
    } catch {
      /* counting is never worth stopping a daemon for */
    }
  }

  /** Writes the totals every 15 seconds until `stop`. */
  start(): this {
    this.write();
    this.timer = setInterval(() => this.write(), 15_000);
    this.timer.unref();
    return this;
  }

  /** 21A: sends the totals to the operator's site once a minute (every 10 seconds when
   *  `fast`, for the test build), signed with its key. Nothing if no site is set. A site
   *  that doesn't answer costs nothing: the next reading carries the same totals. */
  reportTo(site: string | undefined, key: Keypair, fast = false, outbox?: AlertOutbox): this {
    if (!site || !/^https?:\/\//.test(site)) return this;
    const url = `${site.replace(/\/$/, "")}/api/cost-reading`;
    const post = async () => {
      const alerts = outbox?.forSite(READING_MAX_ALERTS) ?? [];
      try {
        const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: signReading(key, this.snapshot(), alerts), signal: AbortSignal.timeout(8000) });
        // 23L: alerts leave the outbox only once the site has taken them; otherwise they go again.
        if (res.ok && alerts.length) outbox!.delivered(alerts);
      } catch { /* tried again in a minute */ }
    };
    void post();
    this.poster = setInterval(() => void post(), fast ? 10_000 : 60_000);
    this.poster.unref();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.poster) clearInterval(this.poster);
    this.write();
  }
}
