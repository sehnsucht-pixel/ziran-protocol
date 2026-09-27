// Integration tests for tao-governance (ARCHITECTURE.md §1.18, step 4d-i).
// Run with the rest:  anchor test -- --features test-timing
//
// Runs last (file order), so the settings it changes (swap fee, stake rate, uptime
// thresholds, rotation size) don't disturb the other files' tests. It reuses the
// wallets tao-mining.ts blessed (handed over through `globalThis.taoMining`: every
// test file runs in the same process).
//
// Under test-timing, voting lasts 40 s instead of 7 days and the timelock 10 s
// instead of 2 days; vote weights, quorum and the bond rule are unit-tested at
// production values in programs/tao-governance/src/rules.rs.
//
// 4d-i-a: propose with a 2 SOL bond (one open proposal per wallet and per setting),
// vote once with time-weighted power (only wallets blessed before the proposal),
// finalize: a pass waits for its timelock, an honest loss refunds the bond, no quorum
// sends it to the treasury's pending SOL.
// 4d-i-b: after the timelock anyone applies a passed change through the owning
// program (tao-amm fee, tao-treasury stake rates and uptime thresholds, tao-mining
// rotation size) - also while keepers have the protocol paused - and the proposer
// gets the bond and rent back.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { assert } from "chai";

const u64Le = (n: number | BN): Buffer => new BN(n.toString()).toArrayLike(Buffer, "le", 8);

async function chainTime(conn: Connection): Promise<number> {
  const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
  if (t === null) throw new Error("no block time");
  return t;
}
async function waitForChainTime(conn: Connection, ts: number): Promise<void> {
  while ((await chainTime(conn)) < ts) await new Promise((r) => setTimeout(r, 500));
}
async function waitForSlotAbove(conn: Connection, slot: number): Promise<void> {
  while ((await conn.getSlot("confirmed")) <= slot) await new Promise((r) => setTimeout(r, 200));
}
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
/** Expect a failure whose message or program logs mention `text` (for errors raised
 *  inside a called program). */
async function expectFailure(fn: () => Promise<unknown>, text: string) {
  try {
    await fn();
  } catch (err: any) {
    const all = String(err) + "\n" + (err?.logs ?? err?.transactionLogs ?? []).join("\n");
    assert.include(all, text, `expected ${text}, got: ${all}`);
    return;
  }
  assert.fail(`expected ${text}, but the transaction succeeded`);
}

describe("tao-governance: proposals, time-weighted votes, bonds, applying changes (step 4d-i)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;

  // Handed over by tao-mining.ts (see its `after` hook).
  let m: any;
  let program: any, configPda: PublicKey, pendingSol: PublicKey, ammConfig: PublicKey;
  let wallet: Keypair, keepers: Keypair[], extraKeepers: Keypair[], freshlyBlessed: Keypair[];
  const bless = (kp: Keypair, index: number) => m.bless(kp, index);
  const fundAll = (kps: Keypair[], l: number) => m.fundAll(kps, l);
  const blessingPdaFor = (w: PublicKey) => m.blessingPdaFor(w);
  const lamports = (a: PublicKey): Promise<bigint> => m.lamports(a);
  const fetchConfig = () => m.fetchConfig();
  before(() => {
    m = (globalThis as any).taoMining;
    assert.ok(m, "tao-mining.ts must run first (it blesses the wallets used here)");
    ({ program, configPda, pendingSol, ammConfig, wallet, keepers, extraKeepers, freshlyBlessed } = m);
  });

  const amm: any = anchor.workspace.TaoAmm;
  const treasuryProgram: any = anchor.workspace.TaoTreasury;
  const treasuryState = PublicKey.findProgramAddressSync([Buffer.from("treasury")], treasuryProgram.programId)[0];
  const gov: any = anchor.workspace.TaoGovernance;
  const gpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, gov.programId)[0];
  const govConfig = gpda(Buffer.from("governance"));
  const proposalPda = (id: number) => gpda(Buffer.from("proposal"), u64Le(id));
  const proposerPda = (w: PublicKey) => gpda(Buffer.from("proposer"), w.toBuffer());
  const votePda = (id: number, w: PublicKey) => gpda(Buffer.from("vote"), u64Le(id), w.toBuffer());
  const PARAM = { ammFee: 0, keeperStakeRate: 1, indexerStakeRate: 2, keeperUptime: 3, indexerUptime: 4, rotationSize: 5 };
  const BOND = BigInt(2 * LAMPORTS_PER_SOL);
  const DAY = 24 * 60 * 60;

  const propose = (kp: Keypair, id: number, param: number, value: number) =>
    gov.methods.createProposal(new BN(id), param, new BN(value)).accounts({
      proposer: kp.publicKey, blessingRecord: blessingPdaFor(kp.publicKey), miningConfig: configPda,
      config: govConfig, proposal: proposalPda(id), proposerState: proposerPda(kp.publicKey),
      systemProgram: SystemProgram.programId,
    }).signers([kp]).rpc();
  const castVote = (kp: Keypair, id: number, support: boolean) =>
    gov.methods.castVote(new BN(id), support).accounts({
      voter: kp.publicKey, blessingRecord: blessingPdaFor(kp.publicKey), proposal: proposalPda(id),
      voteRecord: votePda(id, kp.publicKey), systemProgram: SystemProgram.programId,
    }).signers([kp]).rpc();
  const finalizeProposal = (id: number, proposer: PublicKey) =>
    gov.methods.finalizeProposal(new BN(id)).accounts({
      config: govConfig, proposal: proposalPda(id), proposerState: proposerPda(proposer), proposer, pendingSol,
    }).rpc();
  const closeVote = (kp: Keypair, id: number) =>
    gov.methods.closeVote(new BN(id)).accounts({ voter: kp.publicKey, voteRecord: votePda(id, kp.publicKey) })
      .signers([kp]).rpc();
  const fetchProposal = (id: number) => gov.account.proposal.fetch(proposalPda(id), "processed");
  /** Decision RRR, as the program should compute it for a wallet blessed minutes ago. */
  async function expectedWeight(w: PublicKey): Promise<number> {
    const r = await program.account.blessingRecord.fetch(blessingPdaFor(w), "processed");
    const now = await chainTime(conn);
    return 1 + (r.lastMinedAt.toNumber() > 0 && now - r.lastMinedAt.toNumber() <= 30 * DAY ? 1 : 0);
  }
  /** Minimum voters for quorum: 5% of the wallets eligible when it opened (decision SSS). */
  const quorumOf = (eligible: number) => Math.max(1, Math.ceil((eligible * 5) / 100));

  // Proposers: the wallet that mined in window 0, and two freshly blessed wallets.
  let proposerA: Keypair, proposerB: Keypair, proposerC: Keypair;
  // Wallets that have never mined (weight exactly 1), used as voters.
  let voters: Keypair[] = [];
  let lateComer: Keypair;

  it("governance: a blessed wallet proposes one bounded change with a 2 SOL bond; one open proposal per wallet and per setting", async () => {
    if (!(await conn.getAccountInfo(govConfig, "processed"))) {
      await gov.methods.initialize().accounts({
        payer: provider.wallet.publicKey, config: govConfig, systemProgram: SystemProgram.programId,
      }).rpc();
    }
    assert.equal((await gov.account.governanceConfig.fetch(govConfig)).nextProposalId.toNumber(), 1);

    // Decision RRR's input: reaching consensus stamped the mining wallet's record;
    // a wallet that has never mined has none.
    assert.isAbove((await program.account.blessingRecord.fetch(blessingPdaFor(wallet.publicKey))).lastMinedAt.toNumber(), 0);
    const neverMined: Keypair[] = [];
    for (const kp of freshlyBlessed.slice(8)) {
      const r = await program.account.blessingRecord.fetch(blessingPdaFor(kp.publicKey), "processed");
      if (r.lastMinedAt.toNumber() === 0) neverMined.push(kp);
    }
    assert.isAtLeast(neverMined.length, 40);
    [proposerB, proposerC] = neverMined.slice(0, 2);
    voters = neverMined.slice(2);
    proposerA = wallet;
    const stranger = Keypair.generate();
    await fundAll([proposerA, proposerB, proposerC, stranger], 3 * LAMPORTS_PER_SOL);
    await fundAll(voters, 0.05 * LAMPORTS_PER_SOL);

    // Only blessed wallets; only known settings; only values inside the bounds.
    await expectAnchorError(() => propose(stranger, 1, PARAM.ammFee, 25), "AccountNotInitialized");
    await expectAnchorError(() => propose(proposerA, 1, 9, 25), "UnknownParameter");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.ammFee, 60), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.ammFee, 9), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.rotationSize, 12), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.keeperStakeRate, 11), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 2, PARAM.ammFee, 25), "ProposalIdMismatch");

    // #1: lower the swap fee to 0.25%. The 2 SOL bond moves into the proposal.
    const before = await lamports(proposerA.publicKey);
    await propose(proposerA, 1, PARAM.ammFee, 25);
    const rentOf = async (a: PublicKey) =>
      BigInt(await conn.getMinimumBalanceForRentExemption((await conn.getAccountInfo(a, "processed"))!.data.length));
    const [pRent, sRent] = [await rentOf(proposalPda(1)), await rentOf(proposerPda(proposerA.publicKey))];
    assert.equal(await lamports(proposalPda(1)), pRent + BOND);
    // (The test provider pays transaction fees.)
    assert.equal(before - (await lamports(proposerA.publicKey)), BOND + pRent + sRent);
    const p1 = await fetchProposal(1);
    assert.equal(p1.value.toNumber(), 25);
    assert.property(p1.status, "voting");
    assert.equal(p1.eligibleWallets, (await fetchConfig()).blessedWalletCount);
    assert.equal(p1.votingEndsAt.toNumber() - p1.createdAt.toNumber(), 40); // test-timing (7 days in production)

    // One open proposal per setting (XXX) and per wallet (WWW).
    await expectAnchorError(() => propose(proposerB, 2, PARAM.ammFee, 20), "ParameterBusy");
    await expectAnchorError(() => propose(proposerA, 2, PARAM.rotationSize, 5), "ProposerBusy");

    // #2: keeper uptime 95% (will lose honestly); #3: rotation size 5 (nobody votes).
    await propose(proposerB, 2, PARAM.keeperUptime, 9500);
    await propose(proposerC, 3, PARAM.rotationSize, 5);
    const g = await gov.account.governanceConfig.fetch(govConfig);
    assert.deepEqual(g.openByParam.map((x: BN) => x.toNumber()), [1, 0, 0, 2, 0, 3]);
    assert.equal(g.nextProposalId.toNumber(), 4);
  });

  it("votes: 1 + 1 if mined in the last 30 days (blessed minutes ago); one final vote per wallet; only wallets blessed before the proposal", async () => {
    const p1 = await fetchProposal(1);
    const q = quorumOf(p1.eligibleWallets);
    assert.isAtMost(2 * q + 3, voters.length, "enough voters for the scenarios below");

    // #1 passes: the mining wallet (weight 2) and q-1 others FOR, one AGAINST.
    const wA = await expectedWeight(proposerA.publicKey);
    assert.equal(wA, 2, "blessed recently and mined recently");
    await castVote(proposerA, 1, true);
    assert.equal((await gov.account.voteRecord.fetch(votePda(1, proposerA.publicKey))).weight.toNumber(), 2);
    const forOne = voters.slice(0, q - 1);
    await Promise.all(forOne.map((kp) => castVote(kp, 1, true)));
    await castVote(voters[q - 1], 1, false);
    let p = await fetchProposal(1);
    assert.equal(p.votesFor.toNumber(), 2 + forOne.length);
    assert.equal(p.votesAgainst.toNumber(), 1);
    assert.equal(p.voters, q + 1);

    // Final: no second vote, either way (UUU).
    for (const support of [true, false]) {
      try {
        await castVote(proposerA, 1, support);
        assert.fail("a second vote went through");
      } catch (e: any) {
        assert.include(String(e), "already in use");
      }
    }

    // YYY: a wallet blessed after the proposal opened can't vote on it.
    lateComer = Keypair.generate();
    await fundAll([lateComer], LAMPORTS_PER_SOL);
    await bless(lateComer, 2);
    await expectAnchorError(() => castVote(lateComer, 1, true), "BlessedAfterProposal");

    // #2 reaches quorum and loses honestly: a quarter FOR, the rest AGAINST.
    const q2 = quorumOf((await fetchProposal(2)).eligibleWallets);
    const pool2 = voters.slice(q, q + Math.max(q2, 5));
    const forTwo = Math.ceil(pool2.length / 4);
    await Promise.all(pool2.map((kp, i) => castVote(kp, 2, i < forTwo)));
    p = await fetchProposal(2);
    assert.equal(p.votesFor.toNumber(), forTwo);
    assert.equal(p.votesAgainst.toNumber(), pool2.length - forTwo);
    assert.isTrue(p.votesFor.toNumber() < p.votesAgainst.toNumber(), "it loses");
    assert.isTrue(p.votesFor.toNumber() * 4 >= p.votesFor.toNumber() + p.votesAgainst.toNumber());

    // #3: a single vote - short of quorum.
    await castVote(voters[q + pool2.length], 3, true);

    // Nothing settles or closes while voting is open.
    await expectAnchorError(() => finalizeProposal(1, proposerA.publicKey), "VotingStillOpen");
    await expectAnchorError(() => closeVote(proposerA, 1), "VotingStillOpen");
  });

  it("finalize: a pass waits out the timelock; an honest loss refunds the bond; no quorum sends it to pending SOL; rent always comes back", async () => {
    const last = await fetchProposal(3);
    await waitForChainTime(conn, last.votingEndsAt.toNumber() + 1);
    await expectAnchorError(() => castVote(voters[voters.length - 1], 1, true), "VotingClosed");

    // #1 passed: executable 10 s after voting ends (2 days in production); the bond
    // and the setting's lock stay until it's applied (step 4d-i-b).
    await finalizeProposal(1, proposerA.publicKey);
    const p1 = await fetchProposal(1);
    assert.property(p1.status, "passed");
    assert.equal(p1.executableAt.toNumber() - p1.votingEndsAt.toNumber(), 10);
    assert.equal(p1.bondLamports.toString(), BOND.toString());
    await expectAnchorError(() => finalizeProposal(1, proposerA.publicKey), "NotVoting");
    // Step 4d-i-b: not before the timelock is over.
    await expectAnchorError(() => execute(1, proposerA.publicKey, PARAM.ammFee), "TimelockNotOver");

    // #2 rejected with quorum and >= 25% FOR: bond and all rent back to the proposer.
    const [bBefore, p2Held, s2Held] = [await lamports(proposerB.publicKey), await lamports(proposalPda(2)), await lamports(proposerPda(proposerB.publicKey))];
    await finalizeProposal(2, proposerB.publicKey);
    assert.equal((await lamports(proposerB.publicKey)) - bBefore, p2Held + s2Held);
    assert.isTrue(p2Held > BOND, "the refund included the 2 SOL bond");
    assert.isNull(await conn.getAccountInfo(proposalPda(2), "processed"));
    assert.isNull(await conn.getAccountInfo(proposerPda(proposerB.publicKey), "processed"));

    // #3 missed quorum: the bond goes to the treasury's pending SOL; rent still comes back.
    const [cBefore, pendBefore, p3Held, s3Held] = [await lamports(proposerC.publicKey), await lamports(pendingSol), await lamports(proposalPda(3)), await lamports(proposerPda(proposerC.publicKey))];
    await finalizeProposal(3, proposerC.publicKey);
    assert.equal((await lamports(pendingSol)) - pendBefore, BOND);
    assert.equal((await lamports(proposerC.publicKey)) - cBefore, p3Held - BOND + s3Held);
    const g = await gov.account.governanceConfig.fetch(govConfig);
    assert.equal(g.bondsForfeitedLamports.toString(), BOND.toString());
    // Rejected settings are free again; the passed one stays locked until applied.
    assert.deepEqual(g.openByParam.map((x: BN) => x.toNumber()), [1, 0, 0, 0, 0, 0]);

    // Freed: the losing proposer can propose again.
    await propose(proposerB, 4, PARAM.keeperUptime, 9200);

    // Vote receipts: rent back to the voter once voting has ended.
    const vBefore = await lamports(proposerA.publicKey);
    const vHeld = await lamports(votePda(1, proposerA.publicKey));
    await closeVote(proposerA, 1);
    assert.equal((await lamports(proposerA.publicKey)) - vBefore, vHeld);
    assert.isNull(await conn.getAccountInfo(votePda(1, proposerA.publicKey), "processed"));
  });

  // --- Step 4d-i-b: applying passed changes -------------------------------------------

  /** Where each setting lives: the owning program and the account its setter changes. */
  const targetFor = (param: number) =>
    param === PARAM.ammFee ? { target: ammConfig, targetProgram: amm.programId }
      : param === PARAM.rotationSize ? { target: configPda, targetProgram: program.programId }
      : { target: treasuryState, targetProgram: treasuryProgram.programId };
  const execute = (id: number, proposer: PublicKey, param: number, override: any = {}) =>
    gov.methods.executeProposal(new BN(id)).accounts({
      config: govConfig, proposal: proposalPda(id), proposerState: proposerPda(proposer), proposer,
      governanceAuthority: gpda(Buffer.from("governance_authority")),
      ...targetFor(param), ...override,
    }).rpc();

  it("apply: after the timelock anyone applies the passed fee change through tao-amm; bond and rent go back; the setting is free again", async () => {
    const p1 = await fetchProposal(1);
    await waitForChainTime(conn, p1.executableAt.toNumber());

    // It must go to the program that owns the setting, and to that program's account.
    await expectAnchorError(
      () => execute(1, proposerA.publicKey, PARAM.ammFee, { target: treasuryState, targetProgram: treasuryProgram.programId }),
      "WrongTargetProgram"
    );
    await expectFailure(() => execute(1, proposerA.publicKey, PARAM.ammFee, { target: treasuryState }), "AccountOwnedByWrongProgram");

    assert.equal((await amm.account.ammConfig.fetch(ammConfig, "processed")).feeBps, 30);
    const [aBefore, pHeld, sHeld] = [await lamports(proposerA.publicKey), await lamports(proposalPda(1)), await lamports(proposerPda(proposerA.publicKey))];
    await execute(1, proposerA.publicKey, PARAM.ammFee);
    assert.equal((await amm.account.ammConfig.fetch(ammConfig, "processed")).feeBps, 25, "the swap fee is now 0.25%");
    assert.equal((await lamports(proposerA.publicKey)) - aBefore, pHeld + sHeld, "bond + rent back to the proposer");
    assert.isTrue(pHeld > BOND);
    assert.isNull(await conn.getAccountInfo(proposalPda(1), "processed"));
    assert.isNull(await conn.getAccountInfo(proposerPda(proposerA.publicKey), "processed"));
    assert.deepEqual((await gov.account.governanceConfig.fetch(govConfig)).openByParam.map((x: BN) => x.toNumber()), [0, 0, 0, 4, 0, 0]);
  });

  it("apply: stake rate, uptime thresholds and rotation size change through tao-treasury and tao-mining - even while keepers have mining paused", async () => {
    // #4 (keeper uptime 92%) is already voting. Three more: rotation 5, keeper stake
    // rate 0.08%, indexer uptime 91%.
    const [proposerD, proposerE] = [voters[voters.length - 2], voters[voters.length - 3]];
    // (C's bond from #3 was forfeited, so it needs SOL for a new one.)
    await fundAll([proposerC, proposerD, proposerE], 3 * LAMPORTS_PER_SOL);
    await propose(proposerC, 5, PARAM.rotationSize, 5);
    await propose(proposerD, 6, PARAM.keeperStakeRate, 8);
    await propose(proposerE, 7, PARAM.indexerUptime, 9100);
    const plan: [number, Keypair, number, number][] = [
      [4, proposerB, PARAM.keeperUptime, 9200],
      [5, proposerC, PARAM.rotationSize, 5],
      [6, proposerD, PARAM.keeperStakeRate, 8],
      [7, proposerE, PARAM.indexerUptime, 9100],
    ];
    for (const [id] of plan) {
      const q = quorumOf((await fetchProposal(id)).eligibleWallets);
      await Promise.all(voters.slice(0, q).map((kp) => castVote(kp, id, true)));
    }
    const lastEnd = Math.max(...(await Promise.all(plan.map(async ([id]) => (await fetchProposal(id)).votingEndsAt.toNumber()))));
    await waitForChainTime(conn, lastEnd + 1);
    for (const [id, kp] of plan) await finalizeProposal(id, kp.publicKey);
    for (const [id] of plan) assert.property((await fetchProposal(id)).status, "passed");
    await waitForChainTime(conn, lastEnd + 11);

    // Decision BBBB: keepers pause mining; governance still applies. The six mining
    // keepers signal; other test files left more keepers active, so enough new ones
    // join (at the current stake requirement) to make 2/3.
    const signallers = [keepers[1], keepers[2], ...extraKeepers.slice(0, 4)];
    const keeperProgram: any = anchor.workspace.TaoKeeper;
    const kpda = (...s: Buffer[]) => PublicKey.findProgramAddressSync(s, keeperProgram.programId)[0];
    const registry = kpda(Buffer.from("registry"));
    const reg = await keeperProgram.account.keeperRegistry.fetch(registry, "processed");
    const joiners = Array.from({ length: Math.max(0, 2 * reg.activeCount - 3 * signallers.length) }, () => Keypair.generate());
    await fundAll(joiners, reg.requiredStakeLamports.toNumber() + LAMPORTS_PER_SOL / 10);
    for (const kp of joiners) {
      await keeperProgram.methods.register(reg.requiredStakeLamports).accounts({
        authority: kp.publicKey, registry, keeperList: kpda(Buffer.from("keeper_list")),
        operator: kpda(Buffer.from("operator"), kp.publicKey.toBuffer()), systemProgram: SystemProgram.programId,
      }).signers([kp]).rpc();
      signallers.push(kp);
    }
    for (const k of signallers) await m.signal("signalPause", k);
    assert.isTrue((await fetchConfig()).paused);
    for (const [id, kp, param] of plan) await execute(id, kp.publicKey, param);
    for (const k of signallers) await m.signal("signalResume", k);
    assert.isFalse((await fetchConfig()).paused);

    const t = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(t.keeperUptimeBps, 9200);
    assert.equal(t.indexerUptimeBps, 9100);
    assert.equal(t.keeperStakeRateBps, 8);
    assert.equal(t.indexerStakeRateBps, 10, "untouched");
    assert.equal((await fetchConfig()).rotationSize, 5);
    const g = await gov.account.governanceConfig.fetch(govConfig);
    assert.deepEqual(g.openByParam.map((x: BN) => x.toNumber()), [0, 0, 0, 0, 0, 0]);
    assert.equal(g.nextProposalId.toNumber(), 8);

    // Only governance can call the setters.
    const stranger = Keypair.generate();
    await expectAnchorError(
      () => treasuryProgram.methods.setGovernedParam(3, new BN(9900)).accounts({ treasury: treasuryState, governanceAuthority: stranger.publicKey }).signers([stranger]).rpc(),
      "ConstraintSeeds"
    );
    await expectAnchorError(
      () => program.methods.setRotationSize(9).accounts({ config: configPda, governanceAuthority: stranger.publicKey }).signers([stranger]).rpc(),
      "ConstraintSeeds"
    );
  });

  it("rotation size 5 takes effect at the next draw: window 3 gets 5 keepers", async () => {
    // Window 2 has been open since the mining tests; its on-duty keepers close it and
    // open window 3, whose rotation is then drawn with the new size.
    await m.closeWindow(keepers[1], 2);
    await m.openWindow(keepers[1], 3);
    const w3 = await program.account.miningWindow.fetch(m.windowPdaFor(3), "processed");
    await waitForSlotAbove(conn, w3.rotationTargetSlot.toNumber());
    await m.drawRotation(3);
    const drawn = await program.account.miningWindow.fetch(m.windowPdaFor(3), "processed");
    assert.isTrue(drawn.rotationDrawn);
    assert.equal(drawn.rotationLen, 5);
  });
});
