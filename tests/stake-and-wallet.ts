// 75A-75H (dev 2026-11-01): an operator's stake topped up from the site, the warnings when it
// falls short, and the practice wallet's wrapped SOL and USDC - unwrapped, and exchanged for
// SOL through the protocol's two pools. What the browser builds (app/src/tx.ts), what the
// results server passes on (daemons/src/relay.ts), and what an operator says (stakewatch.ts).
// No chain.

import * as anchor from "@coral-xyz/anchor";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { appModule } from "../daemons/src/appcode";
import { IDL_DIR, connect, pdas } from "../daemons/src/chain";
import { EXCHANGE, UNWRAP, actionsFrom, checkTransaction } from "../daemons/src/relay";
import { StakeWatch, stakeMessage, stakeState } from "../daemons/src/stakewatch";
import { timingFor, SIM_WINDOW_SECS } from "../daemons/src/timing";

const tx = appModule("tx");
const idl = (name: string) => JSON.parse(fs.readFileSync(path.join(IDL_DIR, `${name}.json`), "utf8"));
const [mining, amm, governance, keeperIdl, indexerIdl] = ["ziran_mining", "ziran_amm", "ziran_governance", "ziran_keeper", "ziran_indexer"].map(idl);
const programs = { mining: mining.address, treasury: idl("ziran_treasury").address, amm: amm.address, governance: governance.address, keeper: keeperIdl.address, indexer: indexerIdl.address };
const actions = actionsFrom({ mining, amm, governance, keeper: keeperIdl, indexer: indexerIdl });
const BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const usdcMint = new PublicKey(Keypair.generate().publicKey.toBase58());
const raw = (t: Transaction) => Buffer.from(t.serialize({ requireAllSignatures: false, verifySignatures: false }));
const named = (b: Buffer) => { const c = checkTransaction(b, actions); return c.ok ? c.action : c.why; };
const signedBy = (kp: Keypair, t: Transaction) => { t.sign(kp); return raw(t); };
const pk = (k: Keypair) => new PublicKey(k.publicKey.toBase58());
const SOL = BigInt(1_000_000_000);

describe("75A: adding to an operator's stake", () => {
  it("is built as the interface files describe add_stake, for either role", async () => {
    const funder = pk(Keypair.generate()), signing = pk(Keypair.generate());
    const { programs: p } = connect(Keypair.generate());
    const a = pdas(p);
    for (const [role, prog, reg, op] of [["keeper", p.keeper, a.keeperRegistry, a.keeperOperator(signing)], ["indexer", p.indexer, a.indexerRegistry, a.indexerOperator(signing)]] as const) {
      const want = await prog.methods.addStake(new anchor.BN(2_190_000_000)).accounts({ funder, registry: reg, operator: op, systemProgram: SystemProgram.programId }).instruction();
      const got = tx.addStakeInstruction(programs, role, funder, signing, BigInt(2_190_000_000));
      assert.equal(got.programId.toBase58(), want.programId.toBase58(), role);
      assert.deepEqual([...got.data], [...want.data], role);
      assert.deepEqual(got.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), want.keys.map((k: any) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), role);
    }
    assert.deepEqual(tx.ADD_STAKE, keeperIdl.instructions.find((i: any) => i.name === "add_stake").discriminator);
    assert.deepEqual(tx.ADD_STAKE, indexerIdl.instructions.find((i: any) => i.name === "add_stake").discriminator);
  });

  it("tops up to the requirement plus 10%, rounded up to 0.01 SOL; nothing if it's there already", () => {
    // The tower on 2026-11-01: keepers staked 1 SOL against 3.190209816, indexers 0.5 against 1.595104908.
    assert.equal(tx.stakeTopUp(SOL, BigInt(3_190_209_816)), BigInt(2_510_000_000)); // to 3.51 (3.509230798 rounded up)
    assert.equal(tx.stakeTopUp(SOL / BigInt(2), BigInt(1_595_104_908)), BigInt(1_260_000_000)); // to 1.76
    assert.equal(tx.stakeTopUp(BigInt(4) * SOL, BigInt(3_190_209_816)), BigInt(0));
    assert.equal(tx.stakeTopUp(SOL, SOL), BigInt(100_000_000), "exactly at the requirement: still the 10% headroom");
  });

  it("is passed on alone, for the wallet that signs and pays; not for another wallet, nor with anything riding along", () => {
    const kp = Keypair.generate(), signing = pk(Keypair.generate());
    const t = () => new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH });
    assert.equal(named(signedBy(kp, t().add(tx.addStakeInstruction(programs, "keeper", pk(kp), signing, SOL)))), "add keeper stake");
    assert.equal(named(signedBy(kp, t().add(tx.addStakeInstruction(programs, "indexer", pk(kp), signing, SOL)))), "add indexer stake");
    const stranger = pk(Keypair.generate());
    const forOther = tx.addStakeInstruction(programs, "keeper", stranger, signing, SOL);
    assert.match(named(signedBy(kp, t().add(forOther))), /isn't for the wallet that signed it|signed by one wallet/);
    assert.equal(named(signedBy(kp, t().add(tx.addStakeInstruction(programs, "keeper", pk(kp), signing, SOL), SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: stranger, lamports: 1000 })))), "it does something this page can't do yet - only the actions built so far are passed on");
    assert.equal(named(signedBy(kp, t().add(tx.addStakeInstruction(programs, "keeper", pk(kp), signing, SOL), tx.addStakeInstruction(programs, "indexer", pk(kp), signing, SOL)))), "one action at a time");
  });
});

describe("75B: an operator says when its stake falls short", () => {
  const grace = 14 * 86_400;
  it("short, soon (the last 2 of the 14 days), stopped, and back to ok", () => {
    const req = BigInt(3) * SOL;
    assert.deepEqual(stakeState(BigInt(3) * SOL, req, 0, 1_000, grace), { state: "ok", stopsAt: null });
    assert.deepEqual(stakeState(SOL, req, 0, 1_000, grace), { state: "short", stopsAt: null }, "short, not marked yet");
    assert.deepEqual(stakeState(SOL, req, 1_000, 1_000 + 86_400, grace), { state: "short", stopsAt: 1_000 + grace });
    assert.equal(stakeState(SOL, req, 1_000, 1_000 + 12 * 86_400, grace).state, "soon");
    assert.equal(stakeState(SOL, req, 1_000, 1_000 + 12 * 86_400 - 1, grace).state, "short");
    assert.equal(stakeState(SOL, req, 1_000, 1_000 + grace, grace).state, "stopped");
    assert.equal(stakeState(BigInt(4) * SOL, req, 1_000, 1_000 + grace, grace).state, "ok", "topped up (the program clears its mark then)");
    const m = stakeMessage("keeper-1", stakeState(SOL, req, 1_000, 1_000 + 86_400, grace), SOL, req, 1_000 + 86_400)!;
    assert.equal(m.key, "stake-short");
    assert.match(m.text, /keeper-1: staked 1\.000 SOL, the requirement is now 3\.000 SOL.*Pay stops in 13 days unless it is topped up - the owner can add to the stake from the site's Keepers page/);
    assert.equal(stakeMessage("k", { state: "stopped", stopsAt: 5 }, SOL, req, 9)!.priority, "urgent");
  });

  it("says each change once - in its log and to the owner's phone - and looks at most once a heartbeat period", async () => {
    const lines: string[] = [], alerts: string[] = [];
    let required = BigInt(3) * SOL;
    const timing = { stakeGraceSecs: grace, heartbeatPeriodSecs: 600 };
    const w = new StakeWatch("keeper-2", () => timing, (l) => lines.push(l), (k) => alerts.push(k));
    const op = (stake: bigint, since: number) => ({ stakeLamports: stake, underfundedSince: since });
    await w.look(0, op(BigInt(4) * SOL, 0), async () => required);
    assert.deepEqual(alerts, [], "all well from the start: nothing said");
    await w.look(600, op(SOL, 0), async () => required);
    await w.look(700, op(SOL, 600), async () => required); // too soon to look again
    await w.look(1_200, op(SOL, 600), async () => required); // still short: said once
    await w.look(600 + 12 * 86_400, op(SOL, 600), async () => required);
    await w.look(600 + grace, op(SOL, 600), async () => required);
    await w.look(600 + grace + 600, op(BigInt(4) * SOL, 0), async () => required);
    assert.deepEqual(alerts, ["stake-short", "stake-short-soon", "stake-short-stopped", "stake-ok"]);
    assert.equal(lines.filter((l) => l.startsWith("WARNING: ")).length, 3);
  });

  it("the daemons' grace is the programs' STAKE_GRACE_SECS, build by build", () => {
    for (const prog of ["ziran-keeper", "ziran-indexer"]) {
      const src = fs.readFileSync(path.join(__dirname, "..", "programs", prog, "src", "lib.rs"), "utf8");
      const values = [...src.matchAll(/pub const STAKE_GRACE_SECS: i64 = ([^;]+);/g)].map((m) => m[1].replace(/_/g, "").split("*").map((x) => x.trim()).reduce((acc, x) => (x.includes("/") ? acc * Number(x.split("/")[0]) / Number(x.split("/")[1]) : acc * Number(x)), 1));
      // In the source: production, the test build, the 10x build.
      assert.deepEqual(values, [timingFor(3 * 60 * 60).stakeGraceSecs, timingFor(60).stakeGraceSecs, timingFor(SIM_WINDOW_SECS).stakeGraceSecs], prog);
    }
  });
});

describe("75F-75H: the practice wallet's wrapped SOL and USDC", () => {
  it("unwrapping: closing its own wrapped-SOL account, alone, is passed on; anyone else's isn't", () => {
    const kp = Keypair.generate();
    assert.equal(named(signedBy(kp, tx.unwrapTransaction(pk(kp), BLOCKHASH))), UNWRAP);
    const other = Keypair.generate();
    const theirs = new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH }).add(...tx.unwrapTransaction(pk(other), BLOCKHASH).instructions);
    assert.notEqual(named(signedBy(kp, theirs)), UNWRAP);
  });

  it("the exchange: two swaps through two pools - a buy of ZIRAN with USDC, then the sale of no more than it's sure to give - is passed on", () => {
    const kp = Keypair.generate();
    const t = tx.exchangeTransaction(programs, pk(kp), usdcMint, BigInt(5_000_000), BigInt(400_000_000_000), BigInt(30_000_000), BLOCKHASH);
    assert.equal(named(signedBy(kp, t)), EXCHANGE);
    // Its swaps, in order, as the app's own swap builder makes them.
    const swaps = t.instructions.filter((ix: any) => ix.programId.toBase58() === amm.address);
    assert.equal(swaps.length, 2);
    assert.deepEqual([...swaps[0].data], [...tx.swapInstruction(programs, pk(kp), usdcMint, BigInt(5_000_000), BigInt(400_000_000_000), false).data]);
    assert.deepEqual([...swaps[1].data], [...tx.swapInstruction(programs, pk(kp), tx.NATIVE_MINT, BigInt(400_000_000_000), BigInt(30_000_000), true).data]);
  });

  it("refuses two swaps that aren't that exchange, and three", () => {
    const kp = Keypair.generate(), me = pk(kp);
    const t = (...ixs: any[]) => signedBy(kp, new Transaction({ feePayer: kp.publicKey, recentBlockhash: BLOCKHASH }).add(...ixs));
    const buyUsdc = tx.swapInstruction(programs, me, usdcMint, BigInt(5_000_000), BigInt(1_000), false);
    const sellSol = (n: bigint) => tx.swapInstruction(programs, me, tx.NATIVE_MINT, n, BigInt(1), true);
    assert.match(named(t(buyUsdc, sellSol(BigInt(1_001)))), /sells no more ZIRAN than its buy is sure to give/);
    assert.match(named(t(sellSol(BigInt(10)), buyUsdc)), /a buy of ZIRAN, then its sale/);
    assert.match(named(t(buyUsdc, tx.swapInstruction(programs, me, usdcMint, BigInt(1_000), BigInt(1), true))), /two different pools/);
    assert.equal(named(t(buyUsdc, sellSol(BigInt(500)), sellSol(BigInt(400)))), "one action at a time");
  });

  it("the quote: through ZIRAN/USDC then ZIRAN/SOL at the pools' reserves, 1% kept back on each swap", () => {
    const { swapOut } = appModule("math");
    const s: any = { feeBps: 40, pools: [
      { name: "ZIRAN/USDC", open: true, ziranReserve: "288806623000000", quoteReserve: "135302535216" },
      { name: "ZIRAN/SOL", open: true, ziranReserve: "607756195000000", quoteReserve: "1936067987839" },
    ] };
    const usdc = BigInt(644_375_530); // what the tower's owner wallet held
    const z = swapOut(usdc, BigInt(s.pools[0].quoteReserve), BigInt(s.pools[0].ziranReserve), 40)!.out;
    const minZ = tx.minimumOut(z, 100);
    const sol = swapOut(minZ, BigInt(s.pools[1].ziranReserve), BigInt(s.pools[1].quoteReserve), 40)!.out;
    assert.deepEqual(tx.exchangeQuote(s.pools, s.feeBps, usdc), { kind: "exchange", usdc, minZiran: minZ, outSol: sol, minSol: tx.minimumOut(sol, 100) });
    assert.isNull(tx.exchangeQuote([s.pools[1]], 40, usdc), "no ZIRAN/USDC pool open: no exchange");
    // About $644 of USDC at about $147 a SOL, less two 0.40% fees and the 1% kept back: about 4.3 SOL.
    assert.isAbove(Number(sol) / 1e9, 4.0);
    assert.isBelow(Number(sol) / 1e9, 4.6);
  });
});
