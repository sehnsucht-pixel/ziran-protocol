// Where the page finds its results server, and two things about the page's own address
// (site and wallets, piece 2: 52A, 52I; dev, 2026-10-23). Plain functions only, so the
// checks run this very code (daemons/src/appcode.ts).

/** A server path at `base` (the results server's own address, when the page is hosted
 *  elsewhere - 52A), or on the page's own server when `base` is empty. */
export function apiUrl(base: string, path: string): string {
  const b = base.trim().replace(/\/+$/, "");
  return b ? `${b}${path.startsWith("/") ? path : `/${path}`}` : path;
}

/** 52I: a page wallets won't talk to - plain http anywhere but this machine. */
export function insecurePage(protocol: string, hostname: string): boolean {
  if (protocol !== "http:") return false;
  return !(hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname.endsWith(".localhost"));
}

/** 52I: how long a wallet gets to answer "connect" before the page says so. */
export const WALLET_WAIT_MS = 30_000;

/** 52I: what the page says when a wallet doesn't answer. */
export function noAnswer(name: string): string {
  return `${name} didn't answer. Check that its window isn't hidden behind this one, and that this page's address starts with https://.`;
}

/** `p`, or a "didn't answer" error after `ms`. The wallet's own request isn't cancelled; if
 *  it answers later, the next try finds it connected. */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}
