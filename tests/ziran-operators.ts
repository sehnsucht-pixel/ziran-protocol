// Integration tests for the operator registries, ziran-keeper and ziran-indexer
// (ARCHITECTURE.md §1.9, build order step 3a). Run with the rest of the suite:
//   anchor test -- --features test-timing
// (test-timing shortens the 7-day unstake cooldown to 5 seconds.)
//
// Covers: stake floors (1.0 SOL keepers, 0.5 SOL indexers - 31A), one registration per
// operator, adding stake, unstaking (off duty immediately), the cooldown before
// withdrawal, withdrawal returning the full stake, and re-registering afterwards.
// Step 3b: heartbeats (one per 3-hour period - 8 s in test builds - idempotent), and the keeper list -
// active keepers only, with the last entry moving into an unstaking keeper's slot.
// Decision JJJJJ (2026-09-27): a separate cold key - only it unstakes, withdraws
// (and receives the stake), or names a new cold key; anyone may add stake.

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
import { coldOf } from "./cold-keys";
import { seasoning } from "./shared";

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

describe("operator registries (ziran-keeper, ziran-indexer)", () => {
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
    ["ZiranKeeper", "keeper", 1.0],
    ["ZiranIndexer", "indexer", 0.5],
  ] as const) {
    describe(name, () => {
      const prog: any = (anchor.workspace as any)[name];
      const registry = PublicKey.findProgramAddressSync([Buffer.from("registry")], prog.programId)[0];
      const operatorOf = (kp: Keypair | PublicKey) =>
        PublicKey.findProgramAddressSync(
          [Buffer.from("operator"), (kp instanceof Keypair ? kp.publicKey : kp).toBuffer()],
          prog.programId
        )[0];
      // ziran-keeper also maintains the keeper list used to draw rotations.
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

      const register = (kp: Keypair, sol: number, cold: PublicKey = coldOf(kp).publicKey) =>
        prog.methods
          .register(new BN(Math.round(sol * LAMPORTS_PER_SOL)), cold)
          .accounts({ authority: kp.publicKey, registry, ...listAcct, operator: operatorOf(kp), systemProgram: SystemProgram.programId })
          .signers([kp])
          .rpc();
      /** add_stake, funded by `funder` (anyone - J3) into `kp`'s registration. */
      const addStake = (kp: Keypair, lamports: BN, funder: Keypair = kp) =>
        prog.methods
          .addStake(lamports)
          .accounts({ funder: funder.publicKey, registry, operator: operatorOf(kp), systemProgram: SystemProgram.programId })
          .signers([funder])
          .rpc();
      /** begin_unstake, signed by `signer` (the cold key unless a test says otherwise);
       *  for keepers, passes the list and the last-listed keeper to move. */
      async function unstake(kp: Keypair, moved?: PublicKey | null, signer: Keypair = coldOf(kp)) {
        let extra: any = {};
        if (keeperList) {
          if (moved === undefined) {
            const l = await listed();
            const last = l[l.length - 1];
            moved = last.equals(kp.publicKey) ? null : last;
          }
          extra = { keeperList, movedOperator: moved ? operatorOf(moved) : null };
        }
        return prog.methods
          .beginUnstake()
          .accounts({ withdrawAuthority: signer.publicKey, registry, operator: operatorOf(kp), ...extra })
          .signers([signer])
          .rpc();
      }
      const heartbeat = (kp: Keypair) =>
        prog.methods.heartbeat().accounts({ authority: kp.publicKey, operator: operatorOf(kp) }).signers([kp]).rpc();
      const withdraw = (kp: Keypair, signer: Keypair = coldOf(kp)) =>
        prog.methods
          .withdraw()
          .accounts({ withdrawAuthority: signer.publicKey, registry, operator: operatorOf(kp) })
          .signers([signer])
          .rpc();
      const setCold = (kp: Keypair, signer: Keypair, next: PublicKey) =>
        prog.methods
          .setWithdrawAuthority(next)
          .accounts({ withdrawAuthority: signer.publicKey, operator: operatorOf(kp) })
          .signers([signer])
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
        // The cold key must be a different key (JJJJJ).
        await expectAnchorError(() => register(op, floorSol, op.publicKey), "WithdrawAuthorityMustDiffer");
        await expectAnchorError(() => register(op, floorSol, PublicKey.default), "WithdrawAuthorityMustDiffer");

        // At the floor: registered, Active, stake held in its operator account.
        await register(op, floorSol);
        let rec = await operatorAccount.fetch(operatorOf(op));
        assert.ok(rec.authority.equals(op.publicKey));
        assert.ok(rec.withdrawAuthority.equals(coldOf(op).publicKey));
        assert.property(rec.status, "active");
        assert.equal(rec.stakeLamports.toNumber(), floorSol * LAMPORTS_PER_SOL);
        const rent = await conn.getMinimumBalanceForRentExemption(
          (await conn.getAccountInfo(operatorOf(op), "processed"))!.data.length
        );
        assert.equal(await conn.getBalance(operatorOf(op), "processed"), rent + floorSol * LAMPORTS_PER_SOL);
        assert.equal(await activeCount(), count0 + 1);

        // One registration per operator.
        await expectAnchorError(() => register(op, floorSol), "already in use");

        // Add stake - the operator itself, or anyone else (J3).
        await addStake(op, new BN(0.25 * LAMPORTS_PER_SOL));
        const stranger = Keypair.generate();
        await fund(stranger, 1);
        await addStake(op, new BN(1000), stranger);
        rec = await operatorAccount.fetch(operatorOf(op));
        const staked = (floorSol + 0.25) * LAMPORTS_PER_SOL + 1000;
        assert.equal(rec.stakeLamports.toNumber(), staked);

        // An indexer's address for keepers (13A, 14A, 14B): kept in its own record, set by
        // its own signing key and nobody else's, a web address of at most 128 characters.
        if (kind === "indexer") {
          const setEndpoint = (url: string, signer: Keypair = op, of: Keypair = op) =>
            prog.methods.setEndpoint(url).accounts({ authority: signer.publicKey, operator: operatorOf(of) }).signers([signer]).rpc();
          assert.equal(rec.endpoint, "", "none recorded at registering");
          await setEndpoint("http://192.168.0.60:8766");
          assert.equal((await operatorAccount.fetch(operatorOf(op))).endpoint, "http://192.168.0.60:8766");
          const longest = `https://${"a".repeat(120)}`; // 128 characters
          await setEndpoint(longest);
          assert.equal((await operatorAccount.fetch(operatorOf(op))).endpoint, longest);
          for (const bad of [`https://${"a".repeat(121)}`, "ftp://indexer.example.org", "indexer.example.org:8766", "http://", "http:///facts", "http://a b", "http://a\nb"]) {
            await expectAnchorError(() => setEndpoint(bad), "BadEndpoint");
          }
          // Not the cold key, not a stranger (the record is found by the signer's own key).
          await expectAnchorError(() => setEndpoint("http://127.0.0.1:1", coldOf(op)), "ConstraintSeeds");
          await expectAnchorError(() => setEndpoint("http://127.0.0.1:1", stranger), "ConstraintSeeds");
          assert.equal((await operatorAccount.fetch(operatorOf(op))).endpoint, longest, "refused requests changed nothing");
          // The stake and everything else in the record are untouched; an empty address clears it.
          await setEndpoint("");
          rec = await operatorAccount.fetch(operatorOf(op));
          assert.equal(rec.endpoint, "");
          assert.equal(rec.stakeLamports.toNumber(), staked);
          await setEndpoint("https://indexer.example.org");
          assert.equal(await conn.getBalance(operatorOf(op), "processed"), rent + staked, "the record's own SOL is its rent and its stake");
        }

        // Only the cold key unstakes or names a new cold key: not the signing key
        // (what a daemon holds, so what a thief would steal), not a stranger (J2, J1).
        await expectAnchorError(() => unstake(op, undefined, op), "ConstraintHasOne");
        await expectAnchorError(() => unstake(op, undefined, stranger), "ConstraintHasOne");
        await expectAnchorError(() => setCold(op, op, stranger.publicKey), "ConstraintHasOne");
        await expectAnchorError(() => setCold(op, stranger, stranger.publicKey), "ConstraintHasOne");
        await expectAnchorError(() => setCold(op, coldOf(op), op.publicKey), "WithdrawAuthorityMustDiffer");
        // The cold key can hand over to a new one; the old one loses its powers.
        const cold2 = Keypair.generate();
        await setCold(op, coldOf(op), cold2.publicKey);
        assert.ok((await operatorAccount.fetch(operatorOf(op))).withdrawAuthority.equals(cold2.publicKey));
        await expectAnchorError(() => unstake(op, undefined, coldOf(op)), "ConstraintHasOne");
        await setCold(op, cold2, coldOf(op).publicKey);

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
        // (A keeper that registered after Genesis started is still seasoning - 28B - so it
        // isn't on the duty list; it can leave all the same, and nobody moves in the list.)
        const founding = keeperList ? (await registryAccount.fetch(registry)).genesisStartedAt.toNumber() === 0 : true;
        if (keeperList) assert.equal((await listed()).some((k) => k.equals(op.publicKey)), founding);
        await unstake(op);
        if (keeperList) assert.isFalse((await listed()).some((k) => k.equals(op.publicKey)));
        rec = await operatorAccount.fetch(operatorOf(op));
        assert.property(rec.status, "unstaking");
        assert.equal(await activeCount(), count0);
        await expectAnchorError(() => unstake(op, null), "NotActive");
        await expectAnchorError(() => heartbeat(op), "NotActive");
        if (kind === "indexer") {
          // An indexer that has left can't change its address (and is no longer read: only active ones are).
          await expectAnchorError(() => prog.methods.setEndpoint("http://127.0.0.1:1").accounts({ authority: op.publicKey, operator: operatorOf(op) }).signers([op]).rpc(), "NotActive");
        }
        await expectAnchorError(() => addStake(op, new BN(1000)), "NotActive");
        await expectAnchorError(() => withdraw(op), "CooldownActive");

        // After the cooldown: the full stake (and the account's rent) comes back.
        while ((await chainTime()) < rec.unstakeUnlocksAt.toNumber()) {
          await new Promise((r) => setTimeout(r, 500));
        }
        // Only the cold key withdraws, and the stake goes to it (J3).
        await expectAnchorError(() => withdraw(op, op), "ConstraintHasOne");
        const cold = coldOf(op).publicKey;
        const before = await conn.getBalance(cold, "processed");
        const hotBefore = await conn.getBalance(op.publicKey, "processed");
        await withdraw(op);
        const after = await conn.getBalance(cold, "processed");
        // Exactly stake + rent (the test provider pays the transaction fee, not the operator).
        assert.equal(after - before, staked + rent);
        assert.equal(await conn.getBalance(op.publicKey, "processed"), hotBefore, "nothing to the signing key");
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
          await register(a, 1.0);
          await register(b, 1.0);
          // After Genesis has started both season first (28B); a goes onto the list
          // before b, so b is last.
          if ((await registryAccount.fetch(registry)).genesisStartedAt.toNumber() > 0) {
            const s = seasoning(prog);
            await expectAnchorError(() => s.season(a.publicKey), "NotYetSeasoned");
            const stop = s.keepBeating([b]);
            await s.seasonAll([a]);
            await s.seasonAll([b]);
            stop();
          }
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

        it("standing down (30B): a keeper on the duty list that misses 8 heartbeat periods in a row is taken off it, and goes back on with its next heartbeat", async function () {
          if ((await registryAccount.fetch(registry)).genesisStartedAt.toNumber() === 0) return this.skip();
          const s = seasoning(prog);
          const PERIOD = 8; // HEARTBEAT_PERIOD_SECS on the test build
          const now = async () => (await conn.getBlockTime(await conn.getSlot("confirmed")))!;
          // c joins, heartbeats every period and is seasoned onto the duty list.
          const c = Keypair.generate();
          await fund(c, 2);
          await register(c, 1.0);
          // A keeper that isn't on the duty list can't be stood down.
          await expectAnchorError(() => s.standDown(c.publicKey), "NotOnDutyList");
          const stop = s.keepBeating([c]);
          await s.seasonAll([c]);
          stop();
          await new Promise((r) => setTimeout(r, 3_000)); // let a heartbeat in flight land
          const on = await operatorAccount.fetch(operatorOf(c), "processed");
          const countOn = (await s.listed()).length;
          const active0 = await activeCount();
          assert.isTrue(countOn > 3 && on.listIndex < 0xfffffffe);
          const lastBeat = on.lastHeartbeatPeriod.toNumber();

          // Its machine goes dark. While fewer than 8 whole periods have been missed, nobody
          // can stand it down; once the 8th has ended, anybody can.
          await expectAnchorError(() => s.standDown(c.publicKey), "NotAbsent");
          let stoodAt = 0;
          for (let i = 0; i < 80 && !stoodAt; i++) {
            const before = Math.floor((await now()) / PERIOD);
            // The program review (2026-10-12): c is the list's last keeper, so its own
            // record could also be passed as the "moved" one - and the second, unchanged
            // copy undid the stand-down. Refused now, absent or not.
            const dup = await s.standDown(c.publicKey, c.publicKey).then(() => "accepted", (e: any) => String(e?.error?.errorCode?.code ?? e));
            if (dup === "accepted") assert.fail("stand_down took the keeper's own record as the moved one");
            if (!/NotAbsent/.test(dup)) assert.include(dup, "MovedOperatorMismatch");
            const done = await s.standDown(c.publicKey).then(() => true, (e: any) => { if (!/NotAbsent/.test(String(e))) throw e; return false; });
            if (done) {
              stoodAt = Math.floor((await now()) / PERIOD);
              assert.isTrue(stoodAt - lastBeat > 8, `stood down in period ${stoodAt}, last heartbeat in ${lastBeat}`);
            } else {
              assert.isTrue(before - lastBeat <= 9, `still refused in period ${before}, last heartbeat in ${lastBeat}`);
              await new Promise((r) => setTimeout(r, 2_000));
            }
          }
          assert.isTrue(stoodAt > 0, "never stood down");
          let off = await operatorAccount.fetch(operatorOf(c), "processed");
          assert.property(off.status, "active", "still an active keeper");
          assert.equal(off.stakeLamports.toNumber(), 1.0 * LAMPORTS_PER_SOL, "its stake untouched");
          assert.equal(off.listIndex, 0xfffffffe, "marked as stood down, not as still seasoning");
          assert.isFalse((await s.listed()).some((k) => k.equals(c.publicKey)));
          assert.equal((await s.listed()).length, countOn - 1);
          const reg = await registryAccount.fetch(registry);
          assert.equal(reg.seasonedCount, countOn - 1, "no longer counted toward a pause");
          assert.equal(reg.activeCount, active0);
          // The keeper that was last on the list moved into its place, and knows it.
          for (const [i, k] of (await s.listed()).entries()) assert.equal((await operatorAccount.fetch(operatorOf(k), "processed")).listIndex, i);

          // Not twice; not seasoned again; and not back without a heartbeat in the period under way.
          await expectAnchorError(() => s.standDown(c.publicKey), "NotOnDutyList");
          await expectAnchorError(() => s.season(c.publicKey), "AlreadySeasoned");
          await expectAnchorError(() => s.returnToDuty(c.publicKey), "NoHeartbeatThisPeriod");

          // Its machine comes back: one heartbeat, and it is on the list again at once.
          let back = false;
          for (let i = 0; i < 5 && !back; i++) {
            await s.beat(c);
            // (If the period turns over between the two, the heartbeat is the last period's: again.)
            back = await s.returnToDuty(c.publicKey).then(() => true, (e: any) => { if (!/NoHeartbeatThisPeriod/.test(String(e))) throw e; return false; });
          }
          assert.isTrue(back, "never returned to duty");
          off = await operatorAccount.fetch(operatorOf(c), "processed");
          assert.equal(off.listIndex, countOn - 1, "back on the list, in its last place");
          assert.isTrue((await s.listed())[countOn - 1].equals(c.publicKey));
          assert.equal((await registryAccount.fetch(registry)).seasonedCount, countOn);
          assert.isTrue(off.registeredAt.toNumber() === on.registeredAt.toNumber(), "the same registration: nothing served again");
          await expectAnchorError(() => s.returnToDuty(c.publicKey), "NotStoodDown");
          // Last on the list again: its own record passed as the moved one too is refused
          // (it used to leave a "ghost" - unstaking, yet still counted as on the duty list).
          await expectAnchorError(() => unstake(c, c.publicKey), "MovedOperatorMismatch");
          assert.property((await operatorAccount.fetch(operatorOf(c), "processed")).status, "active");
          assert.isTrue((await s.listed())[countOn - 1].equals(c.publicKey), "still on the list, as it was");
        });
      }
    });
  }
});