// 27A/27B: sending until a transaction lands (daemons/src/send.ts), against the test
// validator - including a node that drops the first send, or every send - and the
// watchdog that says so once.

import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, SendTransactionError, SystemProgram, Transaction } from "@solana/web3.js";
import { assert } from "chai";
import { errorCode } from "../daemons/src/chain";
import { LandingWatch, NEVER_LANDED_ALERT_AFTER, NeverLanded, SteadyProvider, sendStats, sendTiming, sendTx } from "../daemons/src/send";

const bs58 = anchor.utils.bytes.bs58;

/** The real node, except that its first `drop` sends vanish (as a busy node drops packets). */
function droppingNode(conn: Connection, drop: number) {
  let dropped = 0;
  let sends = 0;
  const node = new Proxy(conn, {
    get(target, prop) {
      if (prop === "sendRawTransaction") {
        return async (raw: Buffer, opts: any) => {
          sends++;
          if (dropped < drop) {
            dropped++;
            // The node answers with the signature as usual, and then never passes it on.
            return bs58.encode(Transaction.from(raw).signature!);
          }
          return target.sendRawTransaction(raw, opts);
        };
      }
      const v = (target as any)[prop];
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return { node, sends: () => sends };
}

describe("daemons: sending until it lands (27A) and the watchdog (27B)", () => {
  const provider = anchor.AnchorProvider.env();
  const conn = new Connection(provider.connection.rpcEndpoint, "confirmed");
  const payer = (provider.wallet as anchor.Wallet).payer;
  const me = Keypair.generate();
  const saved = { ...sendTiming };
  const transfer = (lamports: number, from = me) =>
    new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: payer.publicKey, lamports }));

  before(async () => {
    sendTiming.pollMs = 300;
    sendTiming.resendMs = 600;
    await conn.confirmTransaction(await conn.requestAirdrop(me.publicKey, 2 * LAMPORTS_PER_SOL), "confirmed");
  });
  after(() => Object.assign(sendTiming, saved));

  it("lands a transaction, asking the node rather than waiting to be told", async () => {
    const before = sendStats.landed;
    const sig = await sendTx(conn, transfer(1_000), [me]);
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    assert.isNull(st!.err);
    assert.equal(sendStats.landed, before + 1);
  });

  it("sends the same bytes again when the node drops them, and it lands once", async () => {
    const { node, sends } = droppingNode(conn, 2);
    const balance = await conn.getBalance(me.publicKey, "confirmed");
    const resends = sendStats.resends;
    const sig = await sendTx(node as Connection, transfer(5_000), [me]);
    assert.isAtLeast(sends(), 3, "dropped twice, then got through");
    assert.isAtLeast(sendStats.resends - resends, 2);
    assert.isNull((await conn.getSignatureStatuses([sig])).value[0]!.err);
    // Landed once: 5,000 moved plus one fee, however many times it was sent.
    assert.equal(balance - (await conn.getBalance(me.publicKey, "confirmed")), 5_000 + 5_000);
  });

  it("a refusal at the node's simulation comes back at once, with its reason", async () => {
    const t0 = Date.now();
    try {
      await sendTx(conn, transfer(100 * LAMPORTS_PER_SOL), [me]);
      assert.fail("should have been refused");
    } catch (e: any) {
      assert.instanceOf(e, SendTransactionError);
      assert.match(errorCode(e), /insufficient/);
      assert.isBelow(Date.now() - t0, 3_000, "no waiting for a refusal");
    }
  });

  it("one that lands and fails when it runs comes back with its logs - read as a failure, not a timeout", async () => {
    const before = sendStats.failedOnChain;
    try {
      await sendTx(conn, transfer(100 * LAMPORTS_PER_SOL), [me], { skipPreflight: true });
      assert.fail("should have failed");
    } catch (e: any) {
      assert.instanceOf(e, SendTransactionError);
      assert.isNotEmpty(e.logs, "the logs come with it");
      assert.match(errorCode(e), /insufficient|lost a race/);
    }
    assert.equal(sendStats.failedOnChain, before + 1);
  });

  it("every .rpc() through the daemons' provider lands the same way, through a dropping node", async () => {
    const { node, sends } = droppingNode(conn, 1);
    const steady = new SteadyProvider(node as Connection, new anchor.Wallet(me), { commitment: "confirmed", preflightCommitment: "confirmed" });
    const sig = await steady.sendAndConfirm(transfer(1_000));
    assert.isAtLeast(sends(), 2);
    assert.isNull((await conn.getSignatureStatuses([sig])).value[0]!.err);
  });

  it("a node that drops everything: 'never landed', counted - and the watchdog says it once, then says when they land again", async () => {
    sendTiming.giveUpMs = 2_500;
    const { node } = droppingNode(conn, 1_000_000);
    const watch = new LandingWatch();
    sendStats.neverLandedInARow = 0;
    const seen: (string | null)[] = [];
    const balance = await conn.getBalance(me.publicKey, "confirmed");
    try {
      for (let i = 0; i < NEVER_LANDED_ALERT_AFTER + 1; i++) {
        try {
          await sendTx(node as Connection, transfer(1_000 + i), [me]);
          assert.fail("nothing gets through this node");
        } catch (e: any) {
          assert.instanceOf(e, NeverLanded);
          assert.match(errorCode(e), /never landed/);
        }
        seen.push(watch.check());
      }
    } finally {
      sendTiming.giveUpMs = saved.giveUpMs;
    }
    assert.deepEqual(seen, [null, null, null, null, "lost", null], "once, at the fifth");
    assert.equal(sendStats.neverLandedInARow, NEVER_LANDED_ALERT_AFTER + 1);
    assert.equal(await conn.getBalance(me.publicKey, "confirmed"), balance, "none of them landed");
    await sendTx(conn, transfer(1_000), [me]);
    assert.equal(watch.check(), "back");
    assert.isNull(watch.check(), "and only once");
  });
});
