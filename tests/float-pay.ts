// Site and wallets, piece 2, patch B: giving to the deposit float (52G) and "is operating
// paying?" on the Keepers page (52H). No chain: the gift as the page builds it goes through
// the real route's check; the float's address is the program's; the page's sums are its own
// code; and the real server's new view is open to the internet while the cost table isn't.

import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { appModule } from "../daemons/src/appcode";
import { IDL_DIR, connect, pdas } from "../daemons/src/chain";
import { SEND_SOL, actionsFrom, checkTransaction } from "../daemons/src/relay";
import { PUBLIC_HEADER } from "../daemons/src/publicsite";

const idl = (name: string) => JSON.parse(fs.readFileSync(path.join(IDL_DIR, `${name}.json`), "utf8"));
const actions = actionsFrom({ mining: idl("ziran_mining"), amm: idl("ziran_amm"), governance: idl("ziran_governance"), keeper: idl("ziran_keeper"), indexer: idl("ziran_indexer") });
const tx = appModule("tx");
const { FLOAT_RESERVE_LAMPORTS, floatCovers, coversText } = appModule("float");
const BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const SOL = BigInt(1_000_000_000);

describe("piece 2, patch B: the deposit float (52G)", () => {
  const { programs } = connect(Keypair.generate());
  const float = pdas(programs).depositFloat;

  it("the float's address is the treasury program's own [deposit_float] address", () => {
    const want = PublicKey.findProgramAddressSync([Buffer.from("deposit_float")], programs.treasury.programId)[0];
    assert.equal(float.toBase58(), want.toBase58());
    const seed = fs.readFileSync(path.join(__dirname, "..", "programs", "ziran-treasury", "src", "float.rs"), "utf8");
    assert.include(seed, 'DEPOSIT_FLOAT_SEED: &[u8] = b"deposit_float"', "the seed the program uses");
  });

  it("a gift as the page builds it is passed on by the route: a plain send of the wallet's own SOL", () => {
    const kp = Keypair.generate();
    const me = new PublicKey(kp.publicKey.toBase58());
    const gift = tx.sendSolTransaction(me, new PublicKey(float.toBase58()), SOL, BLOCKHASH) as Transaction;
    gift.sign(kp);
    const c = checkTransaction(Buffer.from(gift.serialize({ requireAllSignatures: false, verifySignatures: false })), actions);
    assert.deepEqual(c.ok && [c.action, c.wallet], [SEND_SOL, me.toBase58()]);
    // The page's own check: the least, and not more than the wallet holds.
    assert.isNull(tx.sendSolProblem(me, new PublicKey(float.toBase58()), SOL, SOL * BigInt(3)));
    assert.include(tx.sendSolProblem(me, new PublicKey(float.toBase58()), BigInt(1000), SOL) ?? "", "least");
    assert.include(tx.sendSolProblem(me, new PublicKey(float.toBase58()), SOL * BigInt(2), SOL) ?? "", "doesn't hold");
  });

  it("how far the float goes: windows as busy as the busiest so far, after its reserve", () => {
    assert.equal(FLOAT_RESERVE_LAMPORTS, BigInt(1_000_000));
    const rs = fs.readFileSync(path.join(__dirname, "..", "programs", "ziran-treasury", "src", "float.rs"), "utf8");
    assert.include(rs, "FLOAT_RESERVE_LAMPORTS: u64 = 1_000_000;", "the page and the program agree on the reserve");
    const busiest = BigInt(50_000_000); // 0.05 SOL of record rent in the busiest window
    assert.equal(floatCovers(SOL + FLOAT_RESERVE_LAMPORTS, busiest), 20);
    assert.equal(floatCovers(SOL, busiest), 19, "rounded down, the reserve left out");
    assert.equal(floatCovers(BigInt(500_000), busiest), 0);
    assert.isNull(floatCovers(SOL, BigInt(0)), "no records yet");
    assert.include(coversText(SOL + FLOAT_RESERVE_LAMPORTS, busiest), "About 20 windows");
    assert.include(coversText(SOL, BigInt(0)), "No records opened yet");
    assert.include(coversText(BigInt(0), busiest), "keepers front the rest");
  });
});

describe("piece 2, patch B: is operating paying? open to the internet (52H)", function () {
  this.timeout(60_000);
  const saved = { ...process.env };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-pnl-"));
  let d: any;
  let base = "";
  before(async () => {
    process.env.ZIRAN_HOME = home;
    process.env.ZIRAN_RPC = "http://127.0.0.1:9";
    const { Dashboard } = await import("../daemons/src/dashboard");
    d = new Dashboard(0, "127.0.0.1");
    d.serve();
    await new Promise((r) => d.server.once("listening", r));
    base = `http://127.0.0.1:${d.server.address().port}`;
  });
  after(() => {
    d?.stop();
    process.env = saved;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("the Keepers page's view isn't refused from the internet; the Results page's cost table is", async () => {
    const pnl = await fetch(`${base}/api/operator-pnl`, { headers: { [PUBLIC_HEADER]: "198.51.100.9" } });
    assert.notEqual(pnl.status, 403, "open (with no chain behind it, it can't be read - but it isn't refused)");
    const costs = await fetch(`${base}/api/costs`, { headers: { [PUBLIC_HEADER]: "198.51.100.9" } });
    assert.equal(costs.status, 403);
  });
});
