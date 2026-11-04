// One NFT per 10 tickets, end to end at production's numbers (93E, 95A-95C): against a
// running play chain (deploy/play.sh start - the play build, production's difficulty and
// 1 in 10), a few wallets enter every draw of a window with whatever tickets the native
// solver makes in time; once each draw's roll is in, it checks the draw's stored winner
// count is one per 10 tickets with the leftover settled by the roll (never more than the
// slots), and that exactly that many tickets win. Nothing is minted; the chore runner
// refunds the tickets.
//   npx ts-node -P client/tsconfig.json client/bin/quiet-draws.ts [rpc-url] [draws]
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import * as fs from "fs";
import { DRAWS_PER_WINDOW, LOCAL_PROGRAM_ID, Ziran, clockAt, drawTimes, isWinner, winnersOf } from "../src";
import { nodeSolver } from "../src/node-solver";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const [url = "http://127.0.0.1:8899", drawsArg = "6"] = process.argv.slice(2);
  const conn = new Connection(url, "confirmed");
  const payer = Keypair.generate();
  const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(payer), { commitment: "confirmed" });
  const idl = JSON.parse(fs.readFileSync("target/idl/ziran.json", "utf8"));
  idl.address = LOCAL_PROGRAM_ID.toBase58();
  const z = await new Ziran(new anchor.Program(idl, provider)).load();
  if (z.ticketsPerNft !== 10) throw new Error(`this chain mints 1 in ${z.ticketsPerNft}, not 1 in 10 - start it with the play build`);
  const wallets = Array.from({ length: 4 }, () => Keypair.generate());
  for (const w of wallets) await conn.confirmTransaction(await conn.requestAirdrop(w.publicKey, 5 * LAMPORTS_PER_SOL), "confirmed");
  const solve = nodeSolver();
  const chainNow = async () => (await conn.getBlockTime(await conn.getSlot("confirmed")))!;

  // The next draw that starts from now on.
  let now = await chainNow();
  const c = clockAt(z.timing, now);
  let w = c.kind === "window" ? c.window + 1 : c.kind === "meditation" ? c.next : z.timing.first;
  const plan: { w: number; d: number }[] = [];
  for (let d = 0; plan.length < Number(drawsArg); d++) {
    if (d === DRAWS_PER_WINDOW) { d = 0; w++; }
    if (z.slotsIn(w, d) > 0) plan.push({ w, d });
  }
  let failures = 0;
  for (const { w, d } of plan) {
    const dt = drawTimes(z.timing, w, d)!;
    while ((now = await chainNow()) < dt.start) await sleep(1000);
    let entered = 0, i = 0;
    while ((await chainNow()) < dt.end - 6) {
      try { await z.enterDraw(wallets[i++ % wallets.length], w, d, solve); entered++; } catch { /* the draw ended or got harder */ }
    }
    console.log(`draw ${w + 1}.${d + 1}: ${entered} tickets for ${z.slotsIn(w, d)} slots - waiting for its roll`);
    let rec: any;
    for (;;) {
      rec = await z.drawRecord(w, d);
      if (rec?.rollCaptured) break;
      await sleep(3000);
    }
    const n = rec.tickets as number;
    const expected = winnersOf(rec.roll, n, rec.slots, z.ticketsPerNft);
    const won = Array.from({ length: n }, (_, i) => i).filter((i) => isWinner(rec.roll, n, rec.winners, i)).length;
    const ok = rec.winners === expected && won === rec.winners && rec.winners <= Math.min(rec.slots, Math.floor(n / 10) + 1) && rec.winners >= Math.min(rec.slots, Math.floor(n / 10));
    if (!ok) failures++;
    console.log(`  ${n} tickets, ${rec.slots} slots: ${rec.winners} winners stored, ${won} tickets win ${ok ? "- ok" : "- WRONG"}`);
  }
  console.log(failures === 0 ? "\nALL DRAWS OK" : `\n${failures} DRAW(S) WRONG`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
