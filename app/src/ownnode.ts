// Your own node (136B, 136C, 136F): everyone brings their own chain node for doing anything -
// tickets, mining, helping - because the site keeps no paid node for its visitors (the dev
// won't carry everyone's node bills, 2026-11-13). Without one, the site only looks, through
// the chain's public node, at a visitor's slow pace. The address is kept in this browser only.
import type { Store } from "./proofstore";

const KEY = (chain: string) => `ziran.node.${chain}`;

/** Why an address can't be a node, or null if it can: https only (a node key rides in it, and
 *  a page on https can't call plain http anyway), a whole URL. */
export function nodeUrlProblem(url: string): string | null {
  const t = url.trim();
  if (!t) return "Paste your node's address.";
  let u: URL;
  try { u = new URL(t); } catch { return "That isn't a web address - it should start with https://"; }
  if (u.protocol !== "https:") return "Use the node's https:// address.";
  return null;
}

/** The node saved in this browser for `chain`, or null. */
export function savedNode(store: Store | null, chain: string): string | null {
  try {
    const v = store?.getItem(KEY(chain)) ?? null;
    return v && nodeUrlProblem(v) === null ? v : null;
  } catch {
    return null;
  }
}
export function saveNode(store: Store | null, chain: string, url: string) {
  try { store?.setItem(KEY(chain), url.trim()); } catch { /* storage off: this visit can't keep it */ }
}
export function forgetNode(store: Store | null, chain: string) {
  try { store?.removeItem(KEY(chain)); } catch { /* nothing kept */ }
}

export interface NodeTest { ok: boolean; problem?: string; slot?: number; nftLookup: boolean; search?: boolean }

/** Tests a node with two calls (136B): it answers (`getSlot`), and whether it has the NFT lookup
 *  the site lists your NFTs with (`getAssetsByOwner`) - Helius has it. Without it they're found
 *  by number (170A), so it's good to know, not needed. Given the program, also whether it does
 *  program-wide searches (171D). */
export async function testNode(url: string, f: typeof fetch = fetch, program?: { id: string; mark: string }): Promise<NodeTest> {
  const bad = nodeUrlProblem(url);
  if (bad) return { ok: false, problem: bad, nftLookup: false };
  const call = async (method: string, params: unknown) => {
    const r = await f(url.trim(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    if (r.status === 429) throw Object.assign(new Error("429 Too Many Requests"), { status: 429 });
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error(`${r.status}: the node refused this address or key`), { status: r.status });
    return r.json();
  };
  let slot: number;
  try {
    const j = await call("getSlot", []);
    if (typeof j?.result !== "number") return { ok: false, problem: j?.error?.message ? `The node answered: ${j.error.message}` : "The node didn't answer as a Solana node does.", nftLookup: false };
    slot = j.result;
  } catch (e) {
    return { ok: false, problem: nodeProblem(e, true) ?? `It couldn't be reached: ${(e as Error)?.message ?? e}`, nftLookup: false };
  }
  let nftLookup = false;
  try {
    const j = await call("getAssetsByOwner", { ownerAddress: "11111111111111111111111111111111", page: 1, limit: 1 });
    nftLookup = !!j?.result && !j?.error;
  } catch { /* no lookup */ }
  if (!program) return { ok: true, slot, nftLookup };
  // 171D: a program-wide search with a known answer - the one ledger - so an empty answer is
  // told from a real one.
  let search = false;
  try {
    const j = await call("getProgramAccounts", [program.id, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 }, filters: [{ memcmp: { offset: 0, bytes: program.mark } }] }]);
    search = Array.isArray(j?.result) && j.result.length > 0;
  } catch { /* no search */ }
  return { ok: true, slot, nftLookup, search };
}

/** What a node that answered can do (170B, 171D), and what the site does about what it can't.
 *  Only what the test saw is claimed. */
export function nodeTestWords(nftLookup: boolean, search = true): string {
  if (nftLookup && search) return "It has the NFT lookup and does program-wide searches too: everything the site needs.";
  const without: string[] = [];
  if (!nftLookup) without.push("no NFT lookup (getAssetsByOwner), so the site finds your NFTs by number");
  if (!search) without.push("no program-wide searches (getProgramAccounts), so the site follows the tickets this browser sends, finds others in your wallet's transactions, and reads NFT records by number");
  return `It has ${without.join("; and ")}. That takes a few more calls.`;
}

/** A node problem in plain words (136C), or null if it isn't one: over its limit, refused, or
 *  out of reach. `own`: your node, or the public node a visitor looks through. */
export function nodeProblem(e: unknown, own: boolean): string | null {
  const m = String((e as any)?.message ?? e);
  const status = (e as any)?.status;
  const who = own ? "Your node" : "The public node";
  const fix = own ? "Check your plan with your node's provider, or wait and try again." : "Add your own node (wallet panel, top right) to keep going.";
  if (status === 429 || /\b429\b|too many requests|rate limit|credits/i.test(m)) return `${who} is over its limit (429). ${fix}`;
  // PublicNode's own refusals (164D): a batch over its limit, or a program-wide search.
  if (/maximum of \d+ accounts/i.test(m)) return `${who} refused a read of too many accounts at once (403).${own ? "" : " This page splits its reads for it - reload if this stays."}`;
  if (/indexed requests require/i.test(m)) return `${who} doesn't do program-wide searches (403). ${fix}`;
  if (status === 401 || status === 403 || /\b40[13]\b|unauthorized|forbidden/i.test(m)) return `${who} refused the request (${status ?? "403"}) - check its address and key.`;
  if (/failed to fetch|networkerror|load failed|econnrefused|enotfound/i.test(m)) return `${who} can't be reached right now.`;
  return null;
}

/** Calls a month at a rate an hour, running all day (136G). */
export const callsAMonth = (perHour: number) => Math.round(perHour * 24 * 30);
