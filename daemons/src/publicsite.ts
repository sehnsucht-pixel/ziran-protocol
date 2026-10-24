// The results server on the internet (site and wallets, piece 2: 52A, 52D, 52E; dev,
// 2026-10-23, "all recommended").
//
// On devnet the page is hosted apart from this server (52A: Vercel) and reads it at its own
// address; the server stays on the tower and is reached from the internet only through a
// Cloudflare Tunnel (52B), which calls out from the tower, so no port is opened at home.
//
// How the server tells the internet from home: a request that came through the tunnel
// carries Cloudflare's `CF-Connecting-IP` header (the visitor's own address, set by
// Cloudflare and never passed through from the visitor). With the tower's firewall shut to
// everything but the home network and Tailscale (52F), the tunnel is the only way in from
// the internet - so a request without the header came from home. Someone at home adding the
// header only makes their own request public, which takes nothing extra.
//
// For a public request:
//   - the views only this machine's owner needs answer "home network only" (52D);
//   - a visitor (by address) may read about twice a second and send 20 transactions a
//     minute (52E), on top of the per-wallet limits that were already there;
//   - the node's address is never handed out (it holds the provider's key), and any text
//     going out has the key taken out of it;
//   - the browser may read from the hosted page's own address (`ZIRAN_SITE_ORIGINS`), and
//     nowhere else.

/** The header Cloudflare puts on every request through the tunnel. */
export const PUBLIC_HEADER = "cf-connecting-ip";

/** 52E: reads a minute for one visitor (about 2 a second). One open page reads about 1.4 a
 *  second (the state and a wallet every 3 s, the rest every 10-30 s). */
export const VISITOR_READS_PER_MIN = 120;
/** 52E: transactions a minute for one visitor, the same as for one wallet. */
export const VISITOR_SENDS_PER_MIN = 20;

/** 52D: views for this machine's owner only. Their page parts say so instead (Results'
 *  alerts and costs; the operator download, which strangers get with the testers piece). */
const HOME_ONLY = new Set(["/api/alerts", "/api/costs", "/api/report", "/api/site", "/api/download", "/api/practice-sol"]);

export function homeOnly(pathname: string): boolean {
  return HOME_ONLY.has(pathname) || pathname.startsWith("/download/");
}

export interface Visitor {
  /** Came from the internet (through the tunnel). */
  public: boolean;
  /** Who the limits count: the visitor's own address. */
  address: string;
}

export function visitorOf(headers: Record<string, string | string[] | undefined>, socketAddress: string | undefined): Visitor {
  const raw = headers[PUBLIC_HEADER];
  const given = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (given) return { public: true, address: given.slice(0, 64) };
  return { public: false, address: socketAddress ?? "unknown" };
}

/** The hosted page's addresses (`ZIRAN_SITE_ORIGINS`, comma separated), as origins. */
export function siteOrigins(text: string | undefined): string[] {
  return (text ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((s) => {
      try {
        const u = new URL(s);
        return u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1" ? [u.origin] : [];
      } catch {
        return [];
      }
    });
}

/** Whether a page at `origin` may use this server: the server's own page, or a listed one.
 *  No origin at all (an operator's software, curl) is not a page and is let through. */
export function originAllowed(origin: string | undefined, host: string | undefined, allowed: string[]): boolean {
  if (!origin) return true;
  if (allowed.includes(origin)) return true;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** The headers that let a listed page read the answer; none for anyone else. */
export function corsHeaders(origin: string | undefined, allowed: string[]): Record<string, string> {
  if (!origin || !allowed.includes(origin)) return {};
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
}

/** The answer to a browser's "may I?" before a POST from a listed page. */
export function preflight(origin: string | undefined, allowed: string[]): { code: number; headers: Record<string, string> } {
  if (!origin || !allowed.includes(origin)) return { code: 403, headers: {} };
  return {
    code: 204,
    headers: { ...corsHeaders(origin, allowed), "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" },
  };
}

/** Text going out with the node's address and any provider key taken out. */
export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join("<node>");
  return out.replace(/(api[-_]?key=)[^&\s"'<>]+/gi, "$1<hidden>");
}

/** The node address a public asker is given: only one the owner chose to publish
 *  (`ZIRAN_PUBLIC_RPC`), never the server's own - it holds the provider's key. */
export function publicRpc(given: string | undefined): string | null {
  return given && given.trim() ? given.trim() : null;
}
