// Checks a Squads v4 multisig before the program's upgrade key goes to its vault (154B), and
// works out the vault's address from it, so the address handed the key is never typed in:
//
//   node deploy/squads-check.mjs <rpc-url> <multisig address>
//
// Prints the multisig's members, approvals needed and time lock, then "vault: <address>"; or
// says what's wrong and exits 1. What it requires, so the whitepaper's promise holds: Squads
// v4's program owns the account; at least 2 approvals; a time lock of at least 7 days; and no
// config authority - an autonomous multisig, whose members, threshold and time lock change
// only by its own vote and time lock (a config authority could change them at once).
import crypto from "crypto";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const { Connection, PublicKey } = require("@solana/web3.js");

export const SQUADS_V4 = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";
export const SEVEN_DAYS = 7 * 24 * 60 * 60;
const DEFAULT_KEY = "11111111111111111111111111111111";

/** Anchor's 8-byte mark for the Multisig account. */
export const MULTISIG_MARK = crypto.createHash("sha256").update("account:Multisig").digest().subarray(0, 8);

/** The Multisig account's fields (Squads v4): create_key, config_authority, threshold (u16),
 *  time_lock (u32, seconds), transaction_index, stale_transaction_index (u64), rent_collector
 *  (Option<Pubkey>), bump (u8), members (Vec of a key and a permissions byte). */
export function parseMultisig(data) {
  const b = Buffer.from(data);
  if (b.length < 8 || !b.subarray(0, 8).equals(MULTISIG_MARK)) throw new Error("that account isn't a Squads multisig");
  let o = 8;
  const key = () => { const k = new PublicKey(b.subarray(o, o + 32)).toBase58(); o += 32; return k; };
  const createKey = key();
  const configAuthority = key();
  const threshold = b.readUInt16LE(o); o += 2;
  const timeLock = b.readUInt32LE(o); o += 4;
  o += 16; // the two transaction indexes
  const hasCollector = b[o]; o += 1;
  if (hasCollector === 1) o += 32;
  o += 1; // bump
  const n = b.readUInt32LE(o); o += 4;
  const members = [];
  for (let i = 0; i < n; i++) { members.push({ key: key(), permissions: b[o] }); o += 1; }
  return { createKey, configAuthority, threshold, timeLock, members };
}

/** The multisig's vault at `index` (Squads v4's seeds: "multisig", the multisig, "vault", index). */
export function vaultOf(multisig, index = 0) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("multisig"), new PublicKey(multisig).toBuffer(), Buffer.from("vault"), Buffer.from([index])],
    new PublicKey(SQUADS_V4),
  )[0].toBase58();
}

/** What's wrong with a multisig for holding the upgrade key (154B); empty when nothing is. */
export function problems(m) {
  const out = [];
  if (m.configAuthority !== DEFAULT_KEY) out.push(`it has a config authority (${m.configAuthority}), which could change its members, approvals and time lock without a vote - make an autonomous multisig (no config authority)`);
  if (m.threshold < 2) out.push(`it needs ${m.threshold} approval - at least 2`);
  if (m.members.length < m.threshold) out.push(`it has ${m.members.length} members for ${m.threshold} approvals`);
  if (m.timeLock < SEVEN_DAYS) out.push(`its time lock is ${m.timeLock} seconds (${(m.timeLock / 86400).toFixed(2)} days) - the whitepaper promises 7 days (${SEVEN_DAYS})`);
  return out;
}

async function main() {
  const [rpc, address] = process.argv.slice(2);
  if (!rpc || !address) { console.log("usage: node deploy/squads-check.mjs <rpc-url> <multisig address>"); process.exit(1); }
  let pk;
  try { pk = new PublicKey(address); } catch { console.log(`${address} isn't an address.`); process.exit(1); }
  const info = await new Connection(rpc, "confirmed").getAccountInfo(pk);
  if (!info) { console.log(`There's no account at ${address} on this chain - is it the multisig's address (Squads' Settings page), on mainnet?`); process.exit(1); }
  if (info.owner.toBase58() !== SQUADS_V4) { console.log(`${address} isn't a Squads v4 multisig (its owner is ${info.owner.toBase58()}). Squads' Settings page shows the multisig's address; the vault's is worked out from it.`); process.exit(1); }
  let m;
  try { m = parseMultisig(info.data); } catch (e) { console.log(`${address}: ${e.message}`); process.exit(1); }
  console.log(`multisig: ${address}`);
  console.log(`members: ${m.members.length} (${m.members.map((x) => x.key).join(", ")})`);
  console.log(`approvals needed: ${m.threshold}`);
  console.log(`time lock: ${m.timeLock} seconds (${(m.timeLock / 86400).toFixed(2)} days)`);
  console.log(`config authority: ${m.configAuthority === DEFAULT_KEY ? "none (autonomous)" : m.configAuthority}`);
  const bad = problems(m);
  if (bad.length) { console.log(`Not handing the upgrade key to this multisig:\n- ${bad.join("\n- ")}`); process.exit(1); }
  console.log(`vault: ${vaultOf(address)}`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.log(`Couldn't read the multisig: ${e?.message ?? e}`); process.exit(1); });
