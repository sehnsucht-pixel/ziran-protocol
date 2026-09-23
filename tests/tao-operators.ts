// Integration tests for the operator registries, tao-keeper and tao-indexer
// (ARCHITECTURE.md §1.9, build order step 3a). Run with the rest of the suite:
//   anchor test -- --features test-timing
// (test-timing shortens the 7-day unstake cooldown to 5 seconds.)
//
// Covers: stake floors (0.5 SOL keepers, 1.0 SOL indexers), one registration per
// operator, adding stake, unstaking (off duty immediately), the cooldown before
// withdrawal, withdrawal returning the full stake, and re-registering afterwards.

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
      const operatorOf = (kp: Keypair) =>
        PublicKey.findProgramAddressSync([Buffer.from("operator"), kp.publicKey.toBuffer()], prog.programId)[0];

      const register = (kp: Keypair, sol: number) =>
        prog.methods
          .register(new BN(Math.round(sol * LAMPORTS_PER_SOL)))
          .accounts({ authority: kp.publicKey, registry, operator: operatorOf(kp), systemProgram: SystemProgram.programId })
          .signers([kp])
          .rpc();
      const modify = (method: string, kp: Keypair, ...args: any[]) =>
        prog.methods[method](...args)
          .accounts({ authority: kp.publicKey, registry, operator: operatorOf(kp), systemProgram: SystemProgram.programId })
          .signers([kp])
          .rpc();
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
            .accounts({ payer: payer.publicKey, registry, systemProgram: SystemProgram.programId })
            .rpc();
        }
        // The registry exists once; a second initialization is refused.
        await expectAnchorError(
          () =>
            prog.methods
              .initializeRegistry()
              .accounts({ payer: payer.publicKey, registry, systemProgram: SystemProgram.programId })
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
              .beginUnstake()
              .accounts({ authority: stranger.publicKey, registry, operator: operatorOf(op), systemProgram: SystemProgram.programId })
              .signers([stranger])
              .rpc(),
          "ConstraintSeeds"
        );

        // Withdrawing requires unstaking first.
        await expectAnchorError(() => withdraw(op), "NotUnstaking");

        // Unstake: off duty immediately, stake locked until the cooldown ends.
        await modify("beginUnstake", op);
        rec = await operatorAccount.fetch(operatorOf(op));
        assert.property(rec.status, "unstaking");
        assert.equal(await activeCount(), count0);
        await expectAnchorError(() => modify("beginUnstake", op), "NotActive");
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
    });
  }
});
