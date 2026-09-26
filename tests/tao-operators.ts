// Integration tests for the operator registries, tao-keeper and tao-indexer
// (ARCHITECTURE.md §1.9, build order step 3a). Run with the rest of the suite:
//   anchor test -- --features test-timing
// (test-timing shortens the 7-day unstake cooldown to 5 seconds.)
//
// Covers: stake floors (0.5 SOL keepers, 1.0 SOL indexers), one registration per
// operator, adding stake, unstaking (off duty immediately), the cooldown before
// withdrawal, withdrawal returning the full stake, and re-registering afterwards.
// Step 3b: heartbeats (one per 3-hour period - 8 s in test builds - idempotent), and the keeper list -
// active keepers only, with the last entry moving into an unstaking keeper's slot.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { assert } from "chai";

async function expectAnchorError(fn: () => Promise<unknown>, code: string) {
  try {
    await fn();
  } catch (err: any) {
    const got = err?.error?.errorCode?.code ?? String(err);
    assert.include(got, code, `expected ${code}, got: ${String(err)}`);
    return;
  }
  assert.fail(`expected ${code}, but the transaction succeeded`);
}

describe("operator registries (tao-keeper, tao-indexer)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;
  const payer = (provider.wallet as any).payer as Keypair;

  async function fund(kp: Keypair, sol: number) {
    for (let attempt = 1; ; attempt++) {
      try {
        await sendAndConfirmTransaction(
          conn,
          new Transaction().add(
            SystemProgram.transfer({
              fromPubkey: payer.publicKey,
              toPubkey: kp.publicKey,
              lamports: sol * LAMPORTS_PER_SOL,
            })
          ),
          [payer],
          { commitment: "confirmed" }
        );
        return;
      } catch (e: any) {
        if (attempt >= 5 || !String(e).includes("Blockhash not found")) throw e;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }

  async function chainTime(): Promise<number> {
    const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
    if (t === null) throw new Error("no block time");
    return t;
  }

  // The two programs have identical interfaces; only the floor differs.
  for (const [name, kind, floorSol] of [
    ["TaoKeeper", "keeper", 0.5],
    ["TaoIndexer", "indexer", 1.0],
  ] as const) {
    describe(name, () => {
      const prog: any = (anchor.workspace as any)[name];
      const registry = PublicKey.findProgramAddressSync([Buffer.from("registry")], prog.programId)[0];
      const operatorOf = (kp: Keypair | PublicKey) =>
        PublicKey.findProgramAddressSync(
          [Buffer.from("operator"), (kp instanceof Keypair ? kp.publicKey : kp).toBuffer()],
          prog.programId
        )[0];
      // tao-keeper also maintains the keeper list used to draw rotations.
      const keeperList =
        kind === "keeper"
          ? PublicKey.findProgramAddressSync([Buffer.from("keeper_list")], prog.programId)[0]
          : null;
      const listAcct = keeperList ? { keeperList } : {};
      async function listed(): Promise<PublicKey[]> {
        const info = await conn.getAccountInfo(keeperList!, "processed");
        const count = (await prog.account.keeperList.fetch(keeperList!)).count;
        return Array.from({ length: count }, (_, i) => new PublicKey(info!.data.subarray(16 + 32 * i, 48 + 32 * i)));
      }

      const register = (kp: Keypair, sol: number) =>
        prog.methods
          .register(new BN(Math.round(sol * LAMPORTS_PER_SOL)))
          .accounts({ authority: kp.publicKey, registry, ...listAcct, operator: operatorOf(kp), systemProgram: SystemProgram.programId })
          .signers([kp])
          .rpc();
      const modify = (method: string, kp: Keypair, ...args: any[]) =>
        prog.methods[method](...args)
          .accounts({ authority: kp.publicKey, registry, operator: operatorOf(kp), systemProgram: SystemProgram.programId })
          .signers([kp])
          .rpc();
      /** begin_unstake; for keepers, passes the list and the last-listed keeper to move. */
      async function unstake(kp: Keypair, moved?: PublicKey | null) {
        let extra: any = {};
        if (keeperList) {
          if (moved === undefined) {
            const l = await listed();
            const last = l[l.length - 1];
            moved = last.equals(kp.publicKey) ? null : last;
          }
          extra = { keeperList, movedOperator: moved ? operatorOf(moved) : null };
        } else {
          extra = { systemProgram: SystemProgram.programId };
        }
        return prog.methods
          .beginUnstake()
          .accounts({ authority: kp.publicKey, registry, operator: operatorOf(kp), ...extra })
          .signers([kp])
          .rpc();
      }
      const heartbeat = (kp: Keypair) =>
        prog.methods.heartbeat().accounts({ authority: kp.publicKey, operator: operatorOf(kp) }).signers([kp]).rpc();
      const withdraw = (kp: Keypair) =>
        prog.methods
          .withdraw()
          .accounts({ authority: kp.publicKey, registry, operator: operatorOf(kp) })
          .signers([kp])
          .rpc();
      // Account types are named per program (KeeperRegistry / IndexerRegistry, ...).
      const registryAccount = prog.account[`${kind}Registry`];
      const operatorAccount = prog.account[`${kind}Operator`];
      const activeCount = async () => (await registryAccount.fetch(registry)).activeCount;

      it(`stake floor ${floorSol} SOL; register, add stake, unstake, cooldown, withdraw, re-register`, async () => {
        if (!(await conn.getAccountInfo(registry, "processed"))) {
          await prog.methods
            .initializeRegistry()
            .accounts({ payer: payer.publicKey, registry, ...listAcct, systemProgram: SystemProgram.programId })
            .rpc();
        }
        // The registry exists once; a second initialization is refused.
        await expectAnchorError(
          () =>
            prog.methods
              .initializeRegistry()
              .accounts({ payer: payer.publicKey, registry, ...listAcct, systemProgram: SystemProgram.programId })
              .rpc(),
          "already in use"
        );

        const op = Keypair.generate();
        await fund(op, 5);
        const count0 = await activeCount();

        // Below the floor: refused.
        await expectAnchorError(() => register(op, floorSol - 0.01), "StakeBelowFloor");

        // At the floor: registered, Active, stake held in its operator account.
        await register(op, floorSol);
        let rec = await operatorAccount.fetch(operatorOf(op));
        assert.ok(rec.authority.equals(op.publicKey));
        assert.property(rec.status, "active");
        assert.equal(rec.stakeLamports.toNumber(), floorSol * LAMPORTS_PER_SOL);
        const rent = await conn.getMinimumBalanceForRentExemption(
          (await conn.getAccountInfo(operatorOf(op), "processed"))!.data.length
        );
        assert.equal(await conn.getBalance(operatorOf(op), "processed"), rent + floorSol * LAMPORTS_PER_SOL);
        assert.equal(await activeCount(), count0 + 1);

        // One registration per operator.
        await expectAnchorError(() => register(op, floorSol), "already in use");

        // Add stake.
        await modify("addStake", op, new BN(0.25 * LAMPORTS_PER_SOL));
        rec = await operatorAccount.fetch(operatorOf(op));
        const staked = (floorSol + 0.25) * LAMPORTS_PER_SOL;
        assert.equal(rec.stakeLamports.toNumber(), staked);

        // Someone else can't touch this operator's registration.
        const stranger = Keypair.generate();
        await fund(stranger, 1);
        await expectAnchorError(
          () =>
            prog.methods
              .addStake(new BN(1000))
              .accounts({ authority: stranger.publicKey, registry, operator: operatorOf(op), systemProgram: SystemProgram.programId })
              .signers([stranger])
              .rpc(),
          "ConstraintSeeds"
        );

        // Heartbeat: records presence for the current 3-hour period; a second one in
        // the same period changes nothing. (Test builds use 8-second periods, so if
        // the pair happens to straddle a period boundary, try again.)
        let rec2: any;
        for (let attempt = 0; attempt < 3; attempt++) {
          await heartbeat(op);
          rec = await operatorAccount.fetch(operatorOf(op));
          assert.equal(rec.presenceBits.toNumber() & 1, 1);
          await heartbeat(op);
          rec2 = await operatorAccount.fetch(operatorOf(op));
          if (rec2.lastHeartbeatPeriod.toNumber() === rec.lastHeartbeatPeriod.toNumber()) break;
        }
        assert.equal(rec2.presenceBits.toString(), rec.presenceBits.toString());
        assert.equal(rec2.lastHeartbeatPeriod.toNumber(), rec.lastHeartbeatPeriod.toNumber());

        // Withdrawing requires unstaking first.
        await expectAnchorError(() => withdraw(op), "NotUnstaking");

        // Unstake: off duty immediately, stake locked until the cooldown ends.
        if (keeperList) assert.isTrue((await listed()).some((k) => k.equals(op.publicKey)));
        await unstake(op);
        if (keeperList) assert.isFalse((await listed()).some((k) => k.equals(op.publicKey)));
        rec = await operatorAccount.fetch(operatorOf(op));
        assert.property(rec.status, "unstaking");
        assert.equal(await activeCount(), count0);
        await expectAnchorError(() => unstake(op, null), "NotActive");
        await expectAnchorError(() => heartbeat(op), "NotActive");
        await expectAnchorError(() => modify("addStake", op, new BN(1000)), "NotActive");
        await expectAnchorError(() => withdraw(op), "CooldownActive");

        // After the cooldown: the full stake (and the account's rent) comes back.
        while ((await chainTime()) < rec.unstakeUnlocksAt.toNumber()) {
          await new Promise((r) => setTimeout(r, 500));
        }
        const before = await conn.getBalance(op.publicKey, "processed");
        await withdraw(op);
        const after = await conn.getBalance(op.publicKey, "processed");
        // Exactly stake + rent (the test provider pays the transaction fee, not the operator).
        assert.equal(after - before, staked + rent);
        assert.isNull(await conn.getAccountInfo(operatorOf(op), "processed"));

        // It can register again later.
        await register(op, floorSol);
        assert.equal(await activeCount(), count0 + 1);
      });

      if (kind === "keeper") {
        it("keeper list: unstaking from the middle moves the last keeper into the gap", async () => {
          const [a, b] = [Keypair.generate(), Keypair.generate()];
          await fund(a, 2);
          await fund(b, 2);
          await register(a, 0.5);
          await register(b, 0.5); // b is now last
          const before = await listed();
          const aIndex = (await operatorAccount.fetch(operatorOf(a))).listIndex;
          assert.isTrue(before[aIndex].equals(a.publicKey));

          // The moved keeper must be passed, and must really be the last one.
          await expectAnchorError(() => unstake(a, null), "MovedOperatorRequired");
          await expectAnchorError(() => unstake(a, before[0]), "MovedOperatorMismatch");

          await unstake(a, b.publicKey);
          const after = await listed();
          assert.equal(after.length, before.length - 1);
          assert.isTrue(after[aIndex].equals(b.publicKey)); // b took a's slot
          assert.equal((await operatorAccount.fetch(operatorOf(b))).listIndex, aIndex);
          assert.isFalse(after.some((k) => k.equals(a.publicKey)));
        });
      }
    });
  }
});