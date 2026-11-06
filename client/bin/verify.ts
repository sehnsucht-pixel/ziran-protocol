// Check a window yourself (109D): works out again what the chain keeps about it and prints
// each check. No key needed - it only reads.
//   npx ts-node -P client/tsconfig.json client/bin/verify.ts <window-number> [rpc-url] [program-id]
// The window number is the character's, counting from 1 as the site shows it.
// Add --watch to also witness rolls as they're taken (109B) until stopped.
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import { LOCAL_PROGRAM_ID, Ziran, clockAt, tally, verifyWindow, witnessChecks, witnessNow, type Check, type Witnessed } from "../src";

const mark = (c: Check) => (c.ok === true ? "  ✓ " : c.ok === false ? "  ✗ " : "  - ");

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== "--watch");
  const watch = process.argv.includes("--watch");
  const [shown, url = "http://127.0.0.1:8899", id] = args;
  if (!shown || !(Number(shown) >= 1)) {
    console.error("usage: verify.ts <window-number, from 1> [rpc-url] [program-id] [--watch]");
    process.exit(2);
  }
  const conn = new Connection(url, "confirmed");
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(Keypair.generate()), { commitment: "confirmed" });
  const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
  idl.address = id ? new PublicKey(id).toBase58() : LOCAL_PROGRAM_ID.toBase58();
  const z = await new Ziran(new anchor.Program(idl, provider)).load();
  const window = Number(shown) - 1;

  const v = await verifyWindow(z, window);
  console.log(`Window ${shown}: ${v.entry.nftCount} NFTs at the close, ${v.entry.seats} seats, ${v.entry.proofs} proofs; born in it: ${v.born.map((n) => `#${n}`).join(" ") || "none"}`);
  for (const [d, w] of Object.entries(v.winning)) console.log(`  draw ${Number(d) + 1}'s winning ticket numbers: ${w.join(", ") || "none"}`);
  for (const c of v.checks) console.log(`${mark(c)}${c.what}: ${c.detail}`);
  const t = tally(v.checks);
  console.log(`${t.passed} passed, ${t.failed} failed, ${t.cannot} couldn't be checked`);

  if (!watch) process.exit(t.failed ? 1 : 0);
  const seen: Witnessed[] = [];
  const printed = new Set<string>();
  console.log("watching for rolls to witness (Ctrl-C to stop)");
  for (;;) {
    try {
      const c = clockAt(z.timing, await z.chainTime());
      const cur = c.kind === "window" ? c.window : c.kind === "meditation" ? c.next - 1 : 5287;
      const got = await witnessNow(z, cur, (k, s) => seen.some((x) => x.key === k && x.closedSlot === s));
      for (const w of got) { seen.push(w); console.log(`witnessed ${w.key} from slot ${w.closedSlot}`); }
      for (const w of new Set(seen.map((x) => Number(x.key.slice(1).split(".")[0])))) {
        for (const c of await witnessChecks(z, w, seen.filter((x) => Number(x.key.slice(1).split(".")[0]) === w))) {
          const line = `${mark(c)}window ${w + 1} · ${c.what}: ${c.detail}`;
          if (c.ok !== null && !printed.has(line)) { printed.add(line); console.log(line); }
        }
      }
    } catch (e) { console.error(String(e)); }
    await new Promise((r) => setTimeout(r, 20_000));
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
