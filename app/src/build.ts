// Which kind of site this is (102D). The play build (`VITE_ZIRAN_PLAY=1`, made by
// deploy/play.sh) keeps a practice wallet in the browser and can be pointed at any chain with
// `?rpc=` - right for play money on the tower's chain. Any other build talks to one fixed chain
// (`VITE_ZIRAN_RPC`, which the build requires) and never keeps a key: a link can't
// point it at a made-up chain, and real wallets sign. The build's own settings are read in
// buildenv.ts; these are plain functions, tested without a browser. The guards below (120F)
// are used by vite.config.ts at build time and by the page as it starts.

/** The chain's address for a page at this location. */
export function chooseRpc(play: boolean, search: string, protocol: string, hostname: string, fixed: string): string {
  if (!play) return fixed;
  return new URLSearchParams(search).get("rpc") ?? `${protocol}//${hostname}:8899`;
}

/** The chain's address as the page shows it (125A): its host and port, never a node key in
 *  its query (`?api-key=...`). The key is in the page's code either way - what protects it is
 *  the node allowing it only from the site's own address - but it needn't be on screen. */
export function shownRpc(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url.replace(/\?.*$/, "");
  }
}

/** Whether this build may keep a practice wallet (a key in browser storage). */
export const practiceWalletAllowed = (play: boolean) => play;

/** A name or address only a private network reaches (120F): this computer, a home network,
 *  Tailscale's addresses (100.64.0.0/10), or a machine's bare name ("tower"). Tailscale's
 *  `*.ts.net` names are left out: Funnel serves those to the whole internet. */
export function privateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1") return true;
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  if (h.includes(":")) return /^f[cd][0-9a-f]{2}:/.test(h) || h.startsWith("fe80:");
  if (!h.includes(".")) return h.length > 0;
  return /\.(local|lan|internal|home\.arpa)$/.test(h);
}

/** This computer only: a chain here is a local check, never a real one. */
export function localHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h);
}

const hostOf = (url: string): string | null => {
  try { return new URL(url).hostname; } catch { return null; }
};

/** The build's settings, as Vite reads them (VITE_ZIRAN_*). */
export interface BuildSettings { play?: string; rpc?: string; siteUrl?: string; chain?: string }

/** Which program interface a build is made with (121B), as a path from the repository's top:
 *  a build for a real chain uses the one committed for it (`deploy/devnet/ziran.json`,
 *  written by `deploy/devnet.sh build`); the play build and a check against a chain on this
 *  computer use the one `deploy/play.sh` copies in, which git ignores. */
export function idlFile(s: BuildSettings): string {
  const h = s.rpc ? hostOf(s.rpc) : null;
  if ((s.play ?? "") !== "" || h === null || localHost(h)) return GENERATED_IDL;
  return `deploy/${(s.chain || "solana:devnet").replace(/^solana:/, "")}/ziran.json`;
}
export const GENERATED_IDL = "app/src/generated/ziran.json";

/** Why this build must not be made, or null (120F, O-06). The play build keeps practice keys,
 *  so it can't name a public address; any other build names its chain, and unless that chain
 *  is on this computer (a check against a local chain), the program's interface it's built
 *  with must be the one committed for that chain - not one a play chain left behind. */
export function buildRefusal(s: BuildSettings, idlAddress: string | null, committed: Record<string, string>, idlPath = idlFile(s)): string | null {
  const play = s.play ?? "";
  if (play !== "" && play !== "1") return `VITE_ZIRAN_PLAY is "${play}": set it to 1 for the play build, or leave it unset.`;
  if (play === "1") {
    const h = s.siteUrl ? hostOf(s.siteUrl) : null;
    if (s.siteUrl && (h === null || !privateHost(h))) return `A play build keeps practice keys in the browser, so it can't be built for a public address (VITE_ZIRAN_SITE_URL is ${s.siteUrl}).`;
    return null;
  }
  if (!s.rpc) return "Set VITE_ZIRAN_RPC to the chain this site talks to (a play build sets VITE_ZIRAN_PLAY=1 instead).";
  const rpcHost = hostOf(s.rpc);
  if (rpcHost === null) return `VITE_ZIRAN_RPC isn't an address: ${s.rpc}`;
  if (localHost(rpcHost)) return null;
  const chain = s.chain || "solana:devnet";
  const script = chain === "solana:mainnet" ? "deploy/mainnet.sh" : "deploy/devnet.sh";
  if (!idlAddress) return `The program's interface (${idlPath}) is missing${idlPath === GENERATED_IDL ? "" : ` - ${script} build writes it`}.`;
  const expected = committed[chain];
  if (!expected) return `No program address is committed for ${chain} yet (deploy/program-addresses.json - ${script} key writes it).`;
  if (idlAddress !== expected) return `The program's interface (${idlPath}) is for ${idlAddress}, not ${chain}'s program ${expected}${idlPath === GENERATED_IDL ? " - one a play chain left behind? Build from a clean copy" : ""}.`;
  return null;
}

/** Why this page must not run, or null (120F, O-06): a play build at a public address. */
export function runRefusal(play: boolean, hostname: string): string | null {
  return play && !privateHost(hostname) ? "This is a play build of the Ziran site - it keeps practice keys in the browser, so it doesn't run at a public address." : null;
}

export const TEST_CHAIN_REFUSED = "This chain runs a test build of Ziran's program, not the real one - this site works only with the real one.";

/** Whether a chain's program may be used by this build (120F): a build for the real chain
 *  refuses a test or play build of the program, unless the chain is on this computer. */
export function chainRefusal(play: boolean, rpc: string, testBuild: boolean): string | null {
  if (play || !testBuild) return null;
  const h = hostOf(rpc);
  if (h !== null && localHost(h)) return null;
  return TEST_CHAIN_REFUSED;
}
