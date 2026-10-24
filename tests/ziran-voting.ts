// Integration tests for ziran-governance (ARCHITECTURE.md §1.18, step 4d-i).
// Run with the rest:  anchor test -- --features test-timing
//
// Runs last (file order), so the settings it changes (swap fee, stake rate, uptime
// thresholds, rotation size) don't disturb the other files' tests. It reuses the
// wallets ziran-mining.ts blessed (handed over through `globalThis.ziranMining`: every
// test file runs in the same process).
//
// Under test-timing, voting lasts 40 s instead of 7 days and the timelock 10 s
// instead of 2 days; vote weights, quorum and the bond rule are unit-tested at
// production values in programs/ziran-governance/src/rules.rs.
//
// 4d-i-a: propose with a 2 SOL bond (one open proposal per wallet and per setting),
// vote once with time-weighted power (only wallets blessed before the proposal),
// finalize: a pass waits for its timelock, an honest loss refunds the bond, no quorum
// sends it to the treasury's pending SOL.
// 4d-i-b: after the timelock anyone applies a passed change through the owning
// program (ziran-amm fee, ziran-treasury stake rates and uptime thresholds, ziran-mining
// rotation size) - also while keepers have the protocol paused - and the proposer
// gets the bond and rent back.
// 4d-ii-a: keepers' wind-down signals count only within a pause; a voluntary
// wind-down vote (one wallet, one vote, 60% of all eligible wallets, no timelock)
// stops blessing, windows, pauses and trading for good.
// 4e-i: fast-forwarded to the last character, Genesis ends (meditation, mint
// authority destroyed once settled) and the Eternal Journey's ceremonial windows
// cycle the text, reporting each chapter's end to the treasury.
// 4e-ii: the treasury's ZIRAN is routed half to the burn vault, half to the pools, and
// each chapter end burns the vault (10M floor unit-tested).
// 4d-ii-b: after the 7-day LP withdrawal period (30 s in test builds) the protocol's
// LP comes out of both pools, every treasury account is swept (SOL/USDC into the
// claim vaults, protocol ZIRAN burned), claims open, and holders burn ZIRAN for the same
// per-ZIRAN share of both vaults.

import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { assert } from "chai";
import { coldOf } from "./cold-keys";
import { seasoning } from "./shared";
import { execSync } from "child_process";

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

describe("ziran-governance: proposals, time-weighted votes, bonds, applying changes (step 4d-i)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const conn = provider.connection;

  // Handed over by ziran-mining.ts (see its `after` hook).
  let m: any;
  let program: any, configPda: PublicKey, pendingSol: PublicKey, ammConfig: PublicKey;
  let wallet: Keypair, keepers: Keypair[], extraKeepers: Keypair[], freshlyBlessed: Keypair[];
  const bless = (kp: Keypair, index: number) => m.bless(kp, index);
  const fundAll = (kps: Keypair[], l: number) => m.fundAll(kps, l);
  const blessingPdaFor = (w: PublicKey) => m.blessingPdaFor(w);
  const lamports = (a: PublicKey): Promise<bigint> => m.lamports(a);
  const fetchConfig = () => m.fetchConfig();
  before(() => {
    m = (globalThis as any).ziranMining;
    assert.ok(m, "ziran-mining.ts must run first (it blesses the wallets used here)");
    ({ program, configPda, pendingSol, ammConfig, wallet, keepers, extraKeepers, freshlyBlessed } = m);
  });

  const amm: any = anchor.workspace.ZiranAmm;
  const treasuryProgram: any = anchor.workspace.ZiranTreasury;
  const treasuryState = PublicKey.findProgramAddressSync([Buffer.from("treasury")], treasuryProgram.programId)[0];

  // --- Terminal-state helpers (step 4d-ii-b) ---
  const NATIVE_MINT = new PublicKey("So11111111111111111111111111111111111111112");
  const TOKEN_PROGRAM = anchor.utils.token.TOKEN_PROGRAM_ID;
  const tpda = (...s: Buffer[]) => PublicKey.findProgramAddressSync(s, treasuryProgram.programId)[0];
  const treasuryAuthority = tpda(Buffer.from("authority"));
  const opPool = (role: string, mint: PublicKey) => tpda(Buffer.from(role), mint.toBuffer());
  const poolPda = (quote: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("pool"), quote.toBuffer()], amm.programId)[0];
  const fetchTreasury = () => treasuryProgram.account.treasury.fetch(treasuryState, "processed");
  const tokenAmount = async (a: PublicKey) => BigInt((await conn.getTokenAccountBalance(a, "processed")).value.amount);
  const ziranSupply = async () => BigInt((await conn.getTokenSupply(m.ziranMint, "processed")).value.amount);
  const ziranAta = (owner: PublicKey) => anchor.utils.token.associatedAddress({ mint: m.ziranMint, owner });
  const usdcAta = (owner: PublicKey, mint: PublicKey) => anchor.utils.token.associatedAddress({ mint, owner });
  async function withdrawLp(quote: PublicKey) {
    const t = await fetchTreasury();
    const pool = await amm.account.pool.fetch(poolPda(quote), "processed");
    return treasuryProgram.methods.withdrawProtocolLp().accounts({
      treasury: treasuryState, authority: treasuryAuthority, pool: poolPda(quote),
      ziranVault: pool.ziranVault, quoteVault: pool.quoteVault, lpMint: pool.lpMint, protocolLp: pool.protocolLp,
      waitingRoom: t.ziranAccount, quoteReserve: quote.equals(NATIVE_MINT) ? t.solReserve : t.usdcReserve,
      ammProgram: amm.programId, tokenProgram: TOKEN_PROGRAM,
    }).rpc();
  }
  async function sweep(source: PublicKey) {
    const t = await fetchTreasury();
    return treasuryProgram.methods.sweep().accounts({
      treasury: treasuryState, authority: treasuryAuthority, source, pendingSol: t.pendingSol,
      usdcReserve: t.usdcReserve, ziranMint: t.ziranMint, tokenProgram: TOKEN_PROGRAM,
    }).rpc();
  }
  /** Every treasury account the terminal state must empty, by what it holds. */
  const accountsToSweep = (t: any) => ({
    ziran: [t.ziranAccount, t.usdcQueueZiran, opPool("keeper_pool", t.ziranMint), opPool("indexer_pool", t.ziranMint),
      ...(t.burnVault.equals(PublicKey.default) ? [] : [t.burnVault])],
    sol: [t.solReserve, t.pairingSol, t.usdcQueueSol, opPool("keeper_pool", NATIVE_MINT), opPool("indexer_pool", NATIVE_MINT)],
    usdc: [t.usdcQueueUsdc, opPool("keeper_pool", t.usdcMint), opPool("indexer_pool", t.usdcMint)],
  });
  async function openClaims() {
    const t = await fetchTreasury();
    const [ziran, sol, usdc] = [t.ziranMint, NATIVE_MINT, t.usdcMint];
    return treasuryProgram.methods.openClaims().accounts({
      treasury: treasuryState, ziranMint: ziran, pendingSol: t.pendingSol, usdcReserve: t.usdcReserve,
      waitingRoom: t.ziranAccount, usdcQueueZiran: t.usdcQueueZiran,
      keeperPoolZiran: opPool("keeper_pool", ziran), indexerPoolZiran: opPool("indexer_pool", ziran),
      solReserve: t.solReserve, pairingSol: t.pairingSol, usdcQueueSol: t.usdcQueueSol,
      keeperPoolSol: opPool("keeper_pool", sol), indexerPoolSol: opPool("indexer_pool", sol),
      usdcQueueUsdc: t.usdcQueueUsdc, keeperPoolUsdc: opPool("keeper_pool", usdc), indexerPoolUsdc: opPool("indexer_pool", usdc),
      burnVault: t.burnVault,
    }).rpc();
  }
  async function claim(kp: Keypair, amount: bigint) {
    const t = await fetchTreasury();
    return treasuryProgram.methods.burnToClaim(new BN(amount.toString())).accounts({
      user: kp.publicKey, treasury: treasuryState, authority: treasuryAuthority,
      userZiran: ziranAta(kp.publicKey), userUsdc: usdcAta(kp.publicKey, t.usdcMint), usdcMint: t.usdcMint, ziranMint: t.ziranMint,
      pendingSol: t.pendingSol, usdcReserve: t.usdcReserve, tokenProgram: TOKEN_PROGRAM,
      associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).signers([kp]).rpc();
  }
  const gov: any = anchor.workspace.ZiranGovernance;
  const gpda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, gov.programId)[0];
  const govConfig = gpda(Buffer.from("governance"));
  const proposalPda = (id: number) => gpda(Buffer.from("proposal"), u64Le(id));
  const proposerPda = (w: PublicKey) => gpda(Buffer.from("proposer"), w.toBuffer());
  const votePda = (id: number, w: PublicKey) => gpda(Buffer.from("vote"), u64Le(id), w.toBuffer());
  const PARAM = { ammFee: 0, keeperStakeRate: 1, indexerStakeRate: 2, keeperUptime: 3, indexerUptime: 4, rotationSize: 5, windDown: 6, upgrade: 7, emergencyUpgrade: 8, freeze: 9, keeperRefund: 10 };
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
      governanceAuthority: gpda(Buffer.from("governance_authority")),
    }).rpc();
  // Anyone may close a finished vote receipt (LLLLLL); here the test provider pays the
  // fee and the voter doesn't sign. The rent always goes to the receipt's own voter.
  const closeVote = (kp: Keypair, id: number, refundTo: PublicKey = kp.publicKey) =>
    gov.methods.closeVote(new BN(id)).accounts({ voter: refundTo, voteRecord: votePda(id, kp.publicKey) }).rpc();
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
    await expectAnchorError(() => propose(proposerA, 1, 11, 25), "UnknownParameter");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.keeperRefund, 999), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.keeperRefund, 50_001), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.ammFee, 60), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.ammFee, 9), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.rotationSize, 12), "ValueOutOfBounds");
    await expectAnchorError(() => propose(proposerA, 1, PARAM.keeperStakeRate, 21), "ValueOutOfBounds");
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
    assert.deepEqual(g.openByParam.map((x: BN) => x.toNumber()), [1, 0, 0, 2, 0, 3, 0, 0, 0, 0, 0]);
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
    assert.deepEqual(g.openByParam.map((x: BN) => x.toNumber()), [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

    // Freed: the losing proposer can propose again.
    await propose(proposerB, 4, PARAM.keeperUptime, 9200);

    // Vote receipts: once voting has ended anyone may close one (LLLLLL), and the rent
    // goes back to the voter - never to whoever closes it.
    const vBefore = await lamports(proposerA.publicKey);
    const vHeld = await lamports(votePda(1, proposerA.publicKey));
    await expectAnchorError(() => closeVote(proposerA, 1, provider.wallet.publicKey), "ConstraintAddress");
    await closeVote(proposerA, 1);
    assert.equal((await lamports(proposerA.publicKey)) - vBefore, vHeld);
    assert.isNull(await conn.getAccountInfo(votePda(1, proposerA.publicKey), "processed"));
  });

  // --- Step 4d-i-b: applying passed changes -------------------------------------------

  // Keepers able to reach 2/3 together (set by the pause test below).
  let pauseSquad: Keypair[] = [];

  /** Where each setting lives: the owning program and the account its setter changes. */
  const targetFor = (param: number) =>
    param === PARAM.ammFee ? { target: ammConfig, targetProgram: amm.programId }
      : param === PARAM.rotationSize ? { target: configPda, targetProgram: program.programId }
      : { target: treasuryState, targetProgram: treasuryProgram.programId };
  const execute = (id: number, proposer: PublicKey, param: number, override: any = {}) =>
    gov.methods.executeProposal(new BN(id)).accounts({
      config: govConfig, proposal: proposalPda(id), proposerState: proposerPda(proposer), proposer,
      governanceAuthority: gpda(Buffer.from("governance_authority")), miningConfig: configPda,
      ...targetFor(param), ...override,
    }).rpc();

  it("apply: after the timelock anyone applies the passed fee change through ziran-amm; bond and rent go back; the setting is free again", async () => {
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
    assert.deepEqual((await gov.account.governanceConfig.fetch(govConfig)).openByParam.map((x: BN) => x.toNumber()), [0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("apply: stake rate, uptime thresholds, the keepers' fee refund and rotation size change through ziran-treasury and ziran-mining - even while keepers have mining paused", async () => {
    // #4 (keeper uptime 92%) is already voting. Three more: rotation 5, keeper stake
    // rate 0.08%, indexer uptime 91%.
    const [proposerD, proposerE] = [voters[voters.length - 2], voters[voters.length - 3]];
    // (C's bond from #3 was forfeited, so it needs SOL for a new one.)
    await fundAll([proposerC, proposerD, proposerE], 3 * LAMPORTS_PER_SOL);
    await propose(proposerC, 5, PARAM.rotationSize, 5);
    await propose(proposerD, 6, PARAM.keeperStakeRate, 8);
    await propose(proposerE, 7, PARAM.indexerUptime, 9100);
    // And the keepers' fee refund (decision 17C): 8,000 lamports a counted transaction.
    const proposerF = voters[voters.length - 8];
    await fundAll([proposerF], 3 * LAMPORTS_PER_SOL);
    await propose(proposerF, 8, PARAM.keeperRefund, 8000);
    const plan: [number, Keypair, number, number][] = [
      [4, proposerB, PARAM.keeperUptime, 9200],
      [5, proposerC, PARAM.rotationSize, 5],
      [6, proposerD, PARAM.keeperStakeRate, 8],
      [7, proposerE, PARAM.indexerUptime, 9100],
      [8, proposerF, PARAM.keeperRefund, 8000],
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
    pauseSquad = signallers;
    const keeperProgram: any = anchor.workspace.ZiranKeeper;
    const kpda = (...s: Buffer[]) => PublicKey.findProgramAddressSync(s, keeperProgram.programId)[0];
    const registry = kpda(Buffer.from("registry"));
    const reg = await keeperProgram.account.keeperRegistry.fetch(registry, "processed");
    // (2/3 of the seasoned keepers - 28E - and a keeper that joins now has to season
    // before its signal counts: 24 seconds on this build.)
    const joiners = Array.from({ length: Math.max(0, 2 * reg.seasonedCount - 3 * signallers.length) }, () => Keypair.generate());
    await fundAll(joiners, reg.requiredStakeLamports.toNumber() + LAMPORTS_PER_SOL / 10);
    for (const kp of joiners) {
      await keeperProgram.methods.register(reg.requiredStakeLamports, coldOf(kp).publicKey).accounts({
        authority: kp.publicKey, registry, keeperList: kpda(Buffer.from("keeper_list")),
        operator: kpda(Buffer.from("operator"), kp.publicKey.toBuffer()), systemProgram: SystemProgram.programId,
      }).signers([kp]).rpc();
      signallers.push(kp);
    }
    if (joiners.length) {
      await expectAnchorError(() => m.signal("signalPause", joiners[0]), "KeeperNotSeasoned");
      await seasoning(keeperProgram).seasonAll(joiners);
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
    assert.equal(t.indexerStakeRateBps, 5, "untouched");
    assert.equal(t.keeperRefundLamports.toString(), "8000", "the keepers' fee refund, for payout days opened from now on");
    assert.equal((await fetchConfig()).rotationSize, 5);
    const g = await gov.account.governanceConfig.fetch(govConfig);
    assert.deepEqual(g.openByParam.map((x: BN) => x.toNumber()), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(g.nextProposalId.toNumber(), 9);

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

  it("rotation size 5 takes effect at the next draw: window 3 gets 5 keepers (and 39N: a report about window 0 is now too old to accuse)", async () => {
    // Window 2 has been open since the mining tests; its on-duty keepers close it and
    // open window 3, whose rotation is then drawn with the new size.
    await m.closeWindow(keepers[1], 2);
    await m.openWindow(keepers[1], 3);
    // 39N: with window 3 the newest, a report about window 0 is too old to accuse (only
    // the current window or the two before) - a report judged once can't come back
    // after its strike has aged out.
    const k = m.liarKit;
    await expectAnchorError(async () => k.accuse(keepers[1], await k.invent(0), { duty: 3 }), "ReportTooOld");
    const w3 = await program.account.miningWindow.fetch(m.windowPdaFor(3), "processed");
    await waitForSlotAbove(conn, w3.rotationTargetSlot.toNumber());
    await m.drawRotation(3);
    const drawn = await program.account.miningWindow.fetch(m.windowPdaFor(3), "processed");
    assert.isTrue(drawn.rotationDrawn);
    assert.equal(drawn.rotationLen, 5);
  });

  // --- Step 4e-i: the end of Genesis and the Eternal Journey ---------------------------
  // Reaching character 5,288 for real would take 5,288 test windows, so the test-only
  // `test_fast_forward` (which always fails in a production build) skips ahead, as if
  // the skipped windows had settled with nobody mining.

  const windowOf = (i: number) => program.account.miningWindow.fetch(m.windowPdaFor(i), "processed");
  const fastForward = (previous: number, stub: number) =>
    program.methods.testFastForward(new BN(previous), new BN(stub)).accounts({
      payer: provider.wallet.publicKey, config: configPda, previous: m.windowPdaFor(previous), stub: m.windowPdaFor(stub),
      systemProgram: SystemProgram.programId,
    }).rpc();
  /** A keeper we hold that's on duty for window `i`, if any. */
  async function onDutyKeeper(i: number): Promise<Keypair | undefined> {
    const w = await windowOf(i);
    const duty = (w.rotationDrawn ? w.rotation.slice(0, w.rotationLen) : w.inheritedRotation.slice(0, w.inheritedLen)) as PublicKey[];
    return pauseSquad.find((k) => duty.some((p) => p.equals(k.publicKey)));
  }
  /** Opens window `i`: by a keeper on duty from the previous window, else via the 8-second fallback. */
  async function openNext(i: number) {
    const k = await onDutyKeeper(i - 1);
    if (!k) await waitForChainTime(conn, (await fetchConfig()).nextWindowEarliestAt.toNumber() + 9);
    await m.openWindow(k ?? keepers[1], i);
  }
  /** Closes window `i` once its time is up: by a keeper on duty, else via the fallback. */
  async function closeWhenDue(i: number) {
    const w = await windowOf(i);
    const k = await onDutyKeeper(i);
    await waitForChainTime(conn, w.closesAt.toNumber() + (k ? 1 : 9));
    await m.closeWindow(k ?? keepers[1], i);
  }
  const mintAuthorityGone = async () => (await conn.getAccountInfo(m.ziranMint, "processed"))!.data.readUInt32LE(0) === 0;

  it("the end of Genesis: the 5,288th window closes into a meditation, the Eternal Journey begins, and once it settles ZIRAN minting ends for good", async () => {
    // Window 3 (open since the rotation test) closes; it had no confirmed attempts, so
    // it settles at finalize.
    await closeWhenDue(3);
    // (Window 2 has one participant: the wallet the mining tests' false facts were made
    // up for. A challenge undoes nothing - 36E - so it settles like any window with
    // attempts.)
    assert.equal((await windowOf(3)).participants, 0);
    await waitForChainTime(conn, (await windowOf(3)).closedAt.toNumber() + 23);
    await m.settleChallengedWindow(keepers[1]);
    await m.finalizeWindow(keepers[1], 3);
    let c = await fetchConfig();
    assert.equal(c.windowsSettled, c.nextWindowIndex.toNumber());

    // 28C, 39L: the mining tests' second challenge was never voted on. It was opened in
    // window 2 and window 3 is the newest - by windows it is still open - but more than
    // JUDGING_MAX_SECS (15 minutes in test builds) have passed since: it has lapsed, and
    // anyone closes it; its bond is forfeit.
    await m.closeLapsedChallenge(true);

    // Skip to the very last character (index 5,287), leaving that window to run for real.
    await fastForward(3, 5286);
    c = await fetchConfig();
    assert.equal(c.nextWindowIndex.toNumber(), 5287);
    assert.equal(c.charactersRevealed, 5287);
    await openNext(5287);
    const last = await windowOf(5287);
    assert.equal(last.targetCharacterIndex, 5287);
    assert.equal(last.chapter, 81);
    assert.isFalse(last.ceremonial);
    assert.equal(last.blessingSlots, 1, "chapter 81: one blessing slot per window");

    await closeWhenDue(5287);
    c = await fetchConfig();
    assert.property(c.phase, "eternalJourney");
    assert.equal(c.charactersRevealed, 5288);
    const closed = await windowOf(5287);
    assert.equal(c.nextWindowEarliestAt.toNumber(), closed.closedAt.toNumber() + 30, "the last chapter ends with a meditation too (30 s in test builds)");
    const t = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.isAbove(t.eternalJourneyAt.toNumber(), 0, "the treasury was told");
    // Meditating: the first ceremonial window can't open yet.
    await expectAnchorError(() => m.openWindow(keepers[1], 5288), "NextWindowNotYetDue");

    // Settling the last Genesis window mints its reward (nobody mined: all to the
    // treasury) - then the mint authority is destroyed.
    assert.isFalse(await mintAuthorityGone());
    const supply0 = BigInt((await conn.getTokenSupply(m.ziranMint, "processed")).value.amount);
    await waitForChainTime(conn, closed.closedAt.toNumber() + 23);
    await m.finalizeWindow(keepers[1], 5287);
    const base = BigInt(100_000_000) * BigInt(1_000_000_000) / BigInt(5288);
    const remainder = BigInt(100_000_000) * BigInt(1_000_000_000) % BigInt(5288);
    assert.equal(BigInt((await conn.getTokenSupply(m.ziranMint, "processed")).value.amount) - supply0, base + remainder, "the final character's reward, remainder included");
    assert.isTrue(await mintAuthorityGone(), "no ZIRAN can ever be minted again");
    assert.equal((await fetchConfig()).genesisWindowsSettled, 5288);

    // Blessing and acceleration ended with Genesis (YYYY).
    const late = Keypair.generate();
    await fundAll([late], LAMPORTS_PER_SOL);
    await expectAnchorError(() => bless(late, 5287), "BlessingEnded");
    await expectAnchorError(() => program.methods.accelerate().accounts({
      wallet: wallet.publicKey, config: configPda, blessingRecord: blessingPdaFor(wallet.publicKey),
      pendingSol: m.vaultPda, systemProgram: SystemProgram.programId,
    }).signers([wallet]).rpc(), "AccelerationEnded");
  });

  it("retiring (33B): once 56 newer windows have opened, a settled window with no open facts is closed and its deposit goes back to whoever paid it", async () => {
    // The chain is now past window 5,287: windows 0-3 are thousands of windows old.
    const writable = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
    const windowAt = (i: number) => program.account.miningWindow.fetchNullable(m.windowPdaFor(i), "processed");
    const c = await fetchConfig();
    const newest = c.nextWindowIndex.toNumber() - 1;

    // Not the recent ones, however settled: the newest, and the stub 56 windows back from it.
    await expectAnchorError(() => m.retireWindow(newest), "WindowTooRecent");
    assert.isNotNull(await windowAt(newest));

    // A window with fact records still open can't go: closing a fact needs its window.
    const facts: any[] = await program.account.miningFact.all();
    const byWindow = new Map<number, any[]>();
    for (const f of facts) byWindow.set(f.account.windowIndex.toNumber(), [...(byWindow.get(f.account.windowIndex.toNumber()) ?? []), f]);
    const withFacts = [0, 1, 2, 3].find((i) => (byWindow.get(i) ?? []).length > 0);
    assert.isDefined(withFacts, "the mining tests leave facts open in an early window");
    const stuck = (await windowAt(withFacts!))!;
    assert.equal(stuck.factsOpen, byWindow.get(withFacts!)!.length, "the window's count is the number of its fact records on the chain");
    await expectAnchorError(() => m.retireWindow(withFacts!), "FactsStillOpen");
    // Close them (their own deposits go back to whoever paid those), and it can.
    for (const f of byWindow.get(withFacts!)!) {
      await program.methods.closeFacts(new BN(withFacts!)).accounts({ worker: null, work: null, window: m.windowPdaFor(withFacts!) })
        .remainingAccounts([writable(f.publicKey), writable(f.account.rentPayer)]).rpc();
    }
    assert.equal((await windowAt(withFacts!))!.factsOpen, 0);

    // Every early window, each to its own payer and nobody else: the deposit float for
    // those it paid for (33A), the opener for those it couldn't.
    let toFloat = 0;
    for (const i of [0, 1, 2, 3]) {
      const w = await windowAt(i);
      if (!w) continue;
      for (const f of byWindow.get(i) ?? []) {
        if (i === withFacts) break;
        await program.methods.closeFacts(new BN(i)).accounts({ worker: null, work: null, window: m.windowPdaFor(i) })
          .remainingAccounts([writable(f.publicKey), writable(f.account.rentPayer)]).rpc();
      }
      // Payout records that never reached consensus are closed first (the review, item
      // 16): until they are, the window can't be retired.
      const uncounted = (await program.account.participation.all()).filter((r: any) => r.account.windowIndex.toNumber() === i);
      if (uncounted.length) {
        assert.equal(w.participationsOpen, uncounted.length, "the window counts its open payout records");
        // Its facts are all closed by now: only the payout records hold it back.
        assert.equal((await windowAt(i))!.factsOpen, 0);
        await expectAnchorError(() => m.retireWindow(i), "FactsStillOpen");
        for (const r of uncounted) await m.distribute(i, r.account.wallet);
      }
      assert.equal((await windowAt(i))!.participationsOpen, 0);
      const payer: PublicKey = w.rentPayer;
      const stranger = Keypair.generate().publicKey;
      await expectAnchorError(() => m.retireWindow(i, stranger), "ConstraintAddress");
      const held = await lamports(m.windowPdaFor(i));
      const before = await lamports(payer);
      await m.retireWindow(i);
      assert.isNull(await conn.getAccountInfo(m.windowPdaFor(i), "processed"), `window ${i}'s record is gone`);
      const got = (await lamports(payer)) - before;
      if (payer.equals(m.depositFloat)) {
        toFloat++;
        assert.equal(got, held, `window ${i}: the whole deposit is back in the float`);
      } else {
        // The opener here is the test's own wallet, which also paid this transaction's fee.
        assert.isTrue(got > held - BigInt(20_000) && got <= held, `window ${i}: the deposit is back with whoever opened it (${got} of ${held})`);
      }
      // Gone for good: not twice.
      await expectAnchorError(() => m.retireWindow(i, payer), "AccountNotInitialized");
    }
    assert.isAbove(toFloat, 0, "at least one early window's record was paid for by the float");
    // The protocol goes on without them: the next test opens and settles windows as before.
  });

  it("the Eternal Journey: windows cycle the text from character 1 again, ceremonially - nothing minted, nobody blessed - and each chapter's end is reported to the treasury", async () => {
    // Skip to the last character of chapter 1, second time round (index 58).
    await fastForward(5287, 5345);
    await openNext(5346);
    const w = await windowOf(5346);
    assert.equal(w.targetCharacterIndex, 58, "the text cycles: window 5,346 mines character 59 again");
    assert.equal(w.chapter, 1);
    assert.isTrue(w.ceremonial);
    assert.equal(w.blessingSlots, 0);
    const late = Keypair.generate();
    await fundAll([late], LAMPORTS_PER_SOL);
    await expectAnchorError(() => bless(late, 5346), "BlessingEnded");

    await closeWhenDue(5346);
    const c = await fetchConfig();
    assert.equal(c.charactersRevealed, 5288, "already fully revealed; not counted again");
    assert.equal((await treasuryProgram.account.treasury.fetch(treasuryState, "processed")).chaptersEnded, 1, "chapter 1's end reported (a burn is due - step 4e-ii)");
    const closed = await windowOf(5346);
    assert.equal(c.nextWindowEarliestAt.toNumber(), closed.closedAt.toNumber() + 30, "meditation between chapters, as in Genesis");

    const supply = (await conn.getTokenSupply(m.ziranMint, "processed")).value.amount;
    await waitForChainTime(conn, closed.closedAt.toNumber() + 23);
    await m.finalizeWindow(keepers[1], 5346);
    const settled = await windowOf(5346);
    assert.property(settled.status, "settled");
    assert.equal(settled.rewardTotal.toString(), "0", "ceremonial: no reward");
    assert.equal((await conn.getTokenSupply(m.ziranMint, "processed")).value.amount, supply);
  });

  it("chapter burns (4e-ii; 25B, 26A-26C): 40% of the ZIRAN fees on protocol-owned liquidity goes to the burn vault; each chapter end burns it", async () => {
    const burnVault = PublicKey.findProgramAddressSync([Buffer.from("burn_vault")], treasuryProgram.programId)[0];
    await treasuryProgram.methods.initializeBurnVault().accounts({
      payer: provider.wallet.publicKey, treasury: treasuryState, authority: treasuryAuthority, ziranMint: m.ziranMint,
      burnVault, tokenProgram: TOKEN_PROGRAM, systemProgram: SystemProgram.programId,
    }).rpc();
    const t0 = await fetchTreasury();
    const route = () => treasuryProgram.methods.routeEternalZiran().accounts({
      treasury: treasuryState, authority: treasuryAuthority, waitingRoom: t0.ziranAccount, burnVault, ziranMint: m.ziranMint, tokenProgram: TOKEN_PROGRAM,
    }).rpc();
    const burnChapter = () => treasuryProgram.methods.burnChapter().accounts({
      treasury: treasuryState, authority: treasuryAuthority, burnVault, waitingRoom: t0.ziranAccount, ziranMint: m.ziranMint, tokenProgram: TOKEN_PROGRAM,
    }).rpc();

    // ZIRAN the treasury received (the last Genesis window's reward went there) goes back
    // to the pools - none of it to the burn vault (26C).
    const w = await tokenAmount(t0.ziranAccount);
    assert.isTrue(w > BigInt(0));
    await route();
    assert.equal(await tokenAmount(burnVault), BigInt(0), "the waiting room's ZIRAN isn't burned");
    assert.equal(BigInt((await fetchTreasury()).ejZiranForPools.toString()), w, "all of it earmarked for the pools");
    await expectAnchorError(route, "NothingToRoute");
    // 39C: a dust donation to the waiting room can't make routing a counted chore - it
    // needs a whole ZIRAN.
    {
      const data = Buffer.alloc(9);
      data.writeUInt8(3, 0); // SPL Token Transfer
      data.writeBigUInt64LE(BigInt(1), 1);
      const src = ziranAta(wallet.publicKey);
      assert.isTrue((await tokenAmount(src)) > BigInt(0), "the test wallet holds ZIRAN to donate");
      await anchor.web3.sendAndConfirmTransaction(conn, new anchor.web3.Transaction().add(new anchor.web3.TransactionInstruction({
        programId: TOKEN_PROGRAM,
        keys: [{ pubkey: src, isSigner: false, isWritable: true }, { pubkey: t0.ziranAccount, isSigner: false, isWritable: true }, { pubkey: wallet.publicKey, isSigner: true, isWritable: false }],
        data,
      })), [wallet], { commitment: "processed" });
      await expectAnchorError(route, "NothingToRoute");
    }

    // The pools learn the Eternal Journey has begun - from the treasury only (26B).
    const tell = () => treasuryProgram.methods.tellAmmEternal().accounts({ treasury: treasuryState, authority: treasuryAuthority, ammConfig, ammProgram: amm.programId }).rpc();
    assert.isFalse((await amm.account.ammConfig.fetch(ammConfig, "processed")).eternalJourney);
    await expectFailure(
      () => amm.methods.setEternalJourney().accounts({ depositor: wallet.publicKey, config: ammConfig }).signers([wallet]).rpc(),
      "NotProtocolDepositor"
    );
    await tell();
    assert.isTrue((await amm.account.ammConfig.fetch(ammConfig, "processed")).eternalJourney);
    await tell(); // once is enough; again changes nothing

    // A sell on ZIRAN/SOL now owes 40% of the protocol-owned part of its ZIRAN fee to the burn vault.
    const solPool = poolPda(NATIVE_MINT);
    const pool0 = await amm.account.pool.fetch(solPool, "processed");
    const holders = [wallet, ...keepers, ...extraKeepers, ...freshlyBlessed];
    let seller = holders[0], held = BigInt(0);
    for (const kp of holders) {
      const info = await conn.getAccountInfo(ziranAta(kp.publicKey), "processed");
      const bal = info ? await tokenAmount(ziranAta(kp.publicKey)) : BigInt(0);
      if (bal > held) [seller, held] = [kp, bal];
    }
    assert.isTrue(held > BigInt(0), "someone holds ZIRAN to sell");
    const sell = held / BigInt(2);
    const cfg = await amm.account.ammConfig.fetch(ammConfig, "processed");
    const protocolLp0 = await tokenAmount(pool0.protocolLp);
    const fee = (sell * BigInt(cfg.feeBps) + BigInt(9_999)) / BigInt(10_000);
    const owedExpected = (fee * BigInt(4) * protocolLp0) / (BigInt(10) * BigInt(pool0.lpSupply.toString()));
    // (Its SOL goes to an account of the treasury's: the seller has no wrapped-SOL account here.)
    await amm.methods.swap(new BN(sell.toString()), new BN(1), true).accounts({
      user: seller.publicKey, config: ammConfig, pool: solPool, ziranVault: pool0.ziranVault, quoteVault: pool0.quoteVault,
      protocolLp: pool0.protocolLp, userSource: ziranAta(seller.publicKey), userDestination: t0.pairingSol, tokenProgram: TOKEN_PROGRAM,
    }).signers([seller]).rpc();
    const pool1 = await amm.account.pool.fetch(solPool, "processed");
    assert.equal(BigInt(pool1.burnOwedZiran.toString()) - BigInt(pool0.burnOwedZiran.toString()), owedExpected, "40% of the protocol-owned part of the fee");
    assert.isTrue(owedExpected > BigInt(0));

    // Collecting takes it out of the pool as ZIRAN, into the burn vault, paid for by protocol LP only.
    const L = BigInt(pool1.lpSupply.toString()), rt = BigInt(pool1.ziranReserve.toString()), rq = BigInt(pool1.quoteReserve.toString());
    const owedQ = BigInt(pool1.opsOwedQuote.toString());
    await amm.methods.collectProtocolFees().accounts({
      pool: solPool, ziranVault: pool1.ziranVault, quoteVault: pool1.quoteVault, lpMint: pool1.lpMint, protocolLp: pool1.protocolLp,
      treasuryQuoteReserve: t0.solReserve, indexerPoolQuote: opPool("indexer_pool", NATIVE_MINT), keeperPoolQuote: opPool("keeper_pool", NATIVE_MINT),
      treasuryBurnVault: burnVault, tokenProgram: TOKEN_PROGRAM,
    }).rpc();
    const pool2 = await amm.account.pool.fetch(solPool, "processed");
    const burned = BigInt(pool2.burnSettledZiran.toString()) - BigInt(pool1.burnSettledZiran.toString());
    assert.equal(burned, BigInt(pool1.burnOwedZiran.toString()), "all that was owed");
    assert.equal(await tokenAmount(burnVault), burned);
    assert.equal(BigInt(pool2.ziranReserve.toString()), rt - burned);
    assert.equal(BigInt(pool2.quoteReserve.toString()), rq - owedQ);
    // Every other LP unit is at least as well off: sqrt(ZIRAN x SOL) per unit didn't go down.
    const L2 = BigInt(pool2.lpSupply.toString());
    assert.isTrue((rt - burned) * (rq - owedQ) * L * L >= rt * rq * L2 * L2, "no other LP unit lost");

    // Chapter 1's end (reported in the previous test) allows one burn: the whole vault.
    const supply = await ziranSupply();
    await burnChapter();
    assert.equal(await ziranSupply(), supply - burned, "burned for good");
    assert.equal(await tokenAmount(burnVault), BigInt(0));
    const t = await fetchTreasury();
    assert.equal(t.chaptersBurned, 1);
    assert.equal(BigInt(t.ziranBurnedChapters.toString()), burned);
    await expectAnchorError(burnChapter, "NoChapterToBurn");
    // 39X: one more sale, whose carve-out nobody collects before the wind-down - the
    // protocol's final withdrawal from this pool clears it (terminal-state test).
    const pool3 = await amm.account.pool.fetch(solPool, "processed");
    await amm.methods.swap(new BN((sell / BigInt(4)).toString()), new BN(1), true).accounts({
      user: seller.publicKey, config: ammConfig, pool: solPool, ziranVault: pool3.ziranVault, quoteVault: pool3.quoteVault,
      protocolLp: pool3.protocolLp, userSource: ziranAta(seller.publicKey), userDestination: t0.pairingSol, tokenProgram: TOKEN_PROGRAM,
    }).signers([seller]).rpc();
    assert.isTrue(BigInt((await amm.account.pool.fetch(solPool, "processed")).burnOwedZiran.toString()) > BigInt(0), "owed, not collected");
    console.log(`      a sell of ${Number(sell) / 1e9} ZIRAN owed ${Number(burned) / 1e9} ZIRAN to the burn vault; burned at the chapter's end`);
  });

  // --- Step 4d-iii-b: code changes - upgrades, the emergency lane, the freeze ----------

  const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
  const PROGRAMS = [anchor.workspace.ZiranMining, anchor.workspace.ZiranKeeper, anchor.workspace.ZiranIndexer, treasuryProgram, amm, gov].map((p: any) => p.programId as PublicKey);
  const programData = (id: PublicKey) => PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0];
  const govAuthority = () => gpda(Buffer.from("governance_authority"));
  const upgradeAuthorityOf = async (id: PublicKey) => {
    const d = (await conn.getAccountInfo(programData(id), "processed"))!.data;
    return d[12] === 1 ? new PublicKey(d.subarray(13, 45)) : null;
  };
  const lastDeploySlot = async (id: PublicKey) => Number((await conn.getAccountInfo(programData(id), "processed"))!.data.readBigUInt64LE(4));
  const cli = (args: string) => execSync(`solana ${args} -u ${conn.rpcEndpoint} --commitment confirmed`, { encoding: "utf8" });
  /** Uploads a program as a buffer (anyone can); optionally makes `owner` its write
   *  authority - the proposer, who hands it to governance by proposing (39Q). */
  function writeBuffer(so: string, owner?: PublicKey): PublicKey {
    const out = JSON.parse(cli(`program write-buffer target/deploy/${so} --output json-compact`));
    const buf = new PublicKey(out.buffer);
    if (owner) cli(`program set-buffer-authority ${buf.toBase58()} --new-buffer-authority ${owner.toBase58()}`);
    return buf;
  }
  /** #11's upload (39R/39S), kept for the freeze test. */
  let ammBufHeld: PublicKey | undefined;
  const ammBuf11 = () => ammBufHeld!;
  const bufferAuthorityOf = async (buf: PublicKey) => {
    const d = (await conn.getAccountInfo(buf, "processed"))!.data;
    return d[4] === 1 ? new PublicKey(d.subarray(5, 37)) : null;
  };
  const proposeCode = (kp: Keypair, id: number, param: number, value: number, buffer?: PublicKey, index?: number) =>
    gov.methods.createProposal(new BN(id), param, new BN(value)).accounts({
      proposer: kp.publicKey, blessingRecord: blessingPdaFor(kp.publicKey), miningConfig: configPda,
      config: govConfig, proposal: proposalPda(id), proposerState: proposerPda(kp.publicKey),
      systemProgram: SystemProgram.programId,
    }).remainingAccounts(buffer ? [
      { pubkey: buffer, isWritable: true, isSigner: false },
      { pubkey: programData(PROGRAMS[index ?? value]), isWritable: false, isSigner: false },
      { pubkey: LOADER, isWritable: false, isSigner: false },
      { pubkey: govAuthority(), isWritable: false, isSigner: false },
    ] : []).signers([kp]).rpc();
  const executeUpgrade = (id: number, proposer: PublicKey, index: number, buffer: PublicKey) =>
    gov.methods.executeProposal(new BN(id)).accounts({
      config: govConfig, proposal: proposalPda(id), proposerState: proposerPda(proposer), proposer,
      governanceAuthority: govAuthority(), target: programData(PROGRAMS[index]), targetProgram: LOADER, miningConfig: configPda,
    }).remainingAccounts([
      { pubkey: PROGRAMS[index], isWritable: true, isSigner: false },
      { pubkey: buffer, isWritable: true, isSigner: false },
      { pubkey: anchor.web3.SYSVAR_RENT_PUBKEY, isWritable: false, isSigner: false },
      { pubkey: anchor.web3.SYSVAR_CLOCK_PUBKEY, isWritable: false, isSigner: false },
    ]).rpc();

  it("code changes: at launch governance takes every upgrade key; an upgrade pins its exact buffer, needs 2/3 and 10%, and installs after the timelock; the emergency lane (only while paused) takes 3 days, not 9 - governance can even upgrade itself", async () => {
    // Launch handover (NNNN): whoever deployed hands each program's upgrade key to
    // governance's signer PDA - after this no person can upgrade anything.
    const deployer = (provider.wallet as any).payer as Keypair;
    for (const id of PROGRAMS) {
      if ((await upgradeAuthorityOf(id))?.equals(govAuthority())) continue;
      await anchor.web3.sendAndConfirmTransaction(conn, new anchor.web3.Transaction().add(new anchor.web3.TransactionInstruction({
        programId: LOADER,
        keys: [
          { pubkey: programData(id), isWritable: true, isSigner: false },
          { pubkey: deployer.publicKey, isWritable: false, isSigner: true },
          { pubkey: govAuthority(), isWritable: false, isSigner: false },
        ],
        data: Buffer.from([4, 0, 0, 0]),
      })), [deployer], { commitment: "confirmed" });
      assert.isTrue((await upgradeAuthorityOf(id))!.equals(govAuthority()));
    }

    // Anyone uploads the patch; only its uploader can propose it, and proposing hands
    // it to governance (39Q): from then on nobody can change or close it, and the vote
    // is on exactly those bytes.
    const [pU, pE, pF, pX] = [voters[voters.length - 5], voters[voters.length - 6], voters[voters.length - 7], voters[voters.length - 8]];
    await fundAll([pU, pE, pF, pX], 3 * LAMPORTS_PER_SOL);
    const someoneElses = writeBuffer("ziran_indexer.so"); // still the uploader's (the test wallet's)
    await expectAnchorError(() => proposeCode(pU, 9, PARAM.upgrade, 2, someoneElses), "NotYourUpload");
    cli(`program close ${someoneElses.toBase58()}`); // its uploader can still close it (and could have changed it)
    const indexerBuf = writeBuffer("ziran_indexer.so", pU.publicKey);
    await expectAnchorError(() => proposeCode(pU, 9, PARAM.upgrade, 2, indexerBuf, 0), "NotUpgradeable");
    await expectAnchorError(() => proposeCode(pE, 9, PARAM.emergencyUpgrade, 5, indexerBuf), "NotPausedForEmergency");
    await proposeCode(pU, 9, PARAM.upgrade, 2, indexerBuf); // #9: upgrade ziran-indexer (normal lane)
    assert.isTrue((await bufferAuthorityOf(indexerBuf))!.equals(govAuthority()), "governance took the upload");
    // 39Q: an upload is pinned once - nobody, not even its uploader, can put it to a
    // second proposal (whose rejection would free its address while #9 still names it).
    await expectAnchorError(() => proposeCode(pX, 10, PARAM.upgrade, 2, indexerBuf), "NotYourUpload");

    // The emergency lane: only during a keeper pause. #10 upgrades governance itself.
    for (const k of pauseSquad) await m.signal("signalPause", k);
    const govBuf = writeBuffer("ziran_governance.so", pE.publicKey);
    await expectAnchorError(() => proposeCode(pE, 10, PARAM.emergencyUpgrade, 2, indexerBuf), "NotYourUpload");
    await proposeCode(pE, 10, PARAM.emergencyUpgrade, 5, govBuf);
    for (const k of pauseSquad) await m.signal("signalResume", k);
    // 39S: upgrades aren't one at a time - #11, a second normal upgrade (ziran-amm), is
    // open beside #9, so a junk one can't hold the way for a real fix. It will pass but
    // never be installed: the freeze comes first, and it expires (39R).
    const ammBuf = writeBuffer("ziran_amm.so", pX.publicKey);
    ammBufHeld = ammBuf;
    await proposeCode(pX, 11, PARAM.upgrade, 4, ammBuf);
    await proposeCode(pF, 12, PARAM.freeze, 1); // #12: freeze everything (after the upgrades land)
    await expectAnchorError(() => proposeCode(pF, 13, PARAM.freeze, 1), "ParameterBusy");
    const [p9, p10] = [await fetchProposal(9), await fetchProposal(10)];
    assert.equal(p9.votingEndsAt.toNumber() - p9.createdAt.toNumber(), 40, "normal: 7 days (40 s in test builds)");
    assert.equal(p10.votingEndsAt.toNumber() - p10.createdAt.toNumber(), 15, "emergency: 2 days (15 s in test builds)");
    assert.isTrue(new PublicKey(p9.buffer).equals(indexerBuf));

    // 10% quorum and 2/3 FOR: q FOR and one AGAINST on each.
    for (const id of [9, 10, 11, 12]) {
      const q = Math.ceil(((await fetchProposal(id)).eligibleWallets * 10) / 100);
      await Promise.all(voters.slice(0, q).map((kp) => castVote(kp, id, true)));
      await castVote(voters[q], id, false);
    }

    // Emergency: 1-day timelock (5 s here). Governance upgrades its own program.
    await waitForChainTime(conn, p10.votingEndsAt.toNumber() + 1);
    await finalizeProposal(10, pE.publicKey);
    const e = await fetchProposal(10);
    assert.property(e.status, "passed");
    assert.equal(e.executableAt.toNumber() - e.votingEndsAt.toNumber(), 5);
    await waitForChainTime(conn, e.executableAt.toNumber());
    // 39T: the keepers have resumed since it was proposed - it installs only while the
    // protocol is stopped, so it waits for a pause.
    await expectAnchorError(() => executeUpgrade(10, pE.publicKey, 5, govBuf), "NotPausedForEmergency");
    for (const k of pauseSquad) await m.signal("signalPause", k);
    const govSlot = await lastDeploySlot(PROGRAMS[5]);
    await executeUpgrade(10, pE.publicKey, 5, govBuf);
    for (const k of pauseSquad) await m.signal("signalResume", k);
    assert.isAbove(await lastDeploySlot(PROGRAMS[5]), govSlot, "ziran-governance was upgraded by its own vote");
    assert.isNull(await conn.getAccountInfo(govBuf, "processed"), "the buffer was consumed");

    // Normal lane: 2-day timelock (10 s here), then ziran-indexer is upgraded.
    await waitForChainTime(conn, p9.votingEndsAt.toNumber() + 1);
    await finalizeProposal(9, pU.publicKey);
    const n = await fetchProposal(9);
    assert.equal(n.executableAt.toNumber() - n.votingEndsAt.toNumber(), 10);
    await expectAnchorError(() => executeUpgrade(9, pU.publicKey, 2, indexerBuf), "TimelockNotOver");
    await waitForChainTime(conn, n.executableAt.toNumber());
    const idxSlot = await lastDeploySlot(PROGRAMS[2]);
    const before = await lamports(pU.publicKey);
    await executeUpgrade(9, pU.publicKey, 2, indexerBuf);
    assert.isAbove(await lastDeploySlot(PROGRAMS[2]), idxSlot, "ziran-indexer upgraded");
    assert.isTrue((await lamports(pU.publicKey)) - before > BOND, "bond, rent and the buffer's leftover SOL back to the proposer");
    // The upgraded program still works: an indexer registry read goes through.
    assert.ok(await anchor.workspace.ZiranIndexer.account.indexerRegistry.fetch(
      PublicKey.findProgramAddressSync([Buffer.from("registry")], PROGRAMS[2])[0], "processed"));
  });

  it("the freeze: with the same high bar, all six upgrade keys are gone for good, and no code change can be proposed again", async () => {
    const p12 = await fetchProposal(12);
    await waitForChainTime(conn, p12.votingEndsAt.toNumber() + 1);
    await finalizeProposal(12, voters[voters.length - 7].publicKey);
    await finalizeProposal(11, voters[voters.length - 8].publicKey); // the second upgrade passes too
    assert.property((await fetchProposal(11)).status, "passed");
    await waitForChainTime(conn, (await fetchProposal(12)).executableAt.toNumber());
    await gov.methods.executeProposal(new BN(12)).accounts({
      config: govConfig, proposal: proposalPda(12), proposerState: proposerPda(voters[voters.length - 7].publicKey),
      proposer: voters[voters.length - 7].publicKey, governanceAuthority: govAuthority(),
      target: programData(PROGRAMS[0]), targetProgram: LOADER, miningConfig: configPda,
    }).remainingAccounts(PROGRAMS.map((id) => ({ pubkey: programData(id), isWritable: true, isSigner: false }))).rpc();
    for (const id of PROGRAMS) assert.isNull(await upgradeAuthorityOf(id), `${id.toBase58()} is immutable`);
    assert.isTrue((await gov.account.governanceConfig.fetch(govConfig)).frozen);
    const late = writeBuffer("ziran_amm.so");
    await expectAnchorError(() => proposeCode(voters[voters.length - 5], 13, PARAM.upgrade, 4, late), "Frozen");
    await expectAnchorError(() => proposeCode(voters[voters.length - 5], 13, PARAM.freeze, 1), "Frozen");
    cli(`program close ${late.toBase58()}`); // tidy up the unused buffer

    // 39R: #11 passed but can't be installed now - its program is frozen. It doesn't
    // hold anything for good: 30 days after its timelock (20 s in test builds) anyone
    // closes it; the bond and rent go back to its proposer, and so does its upload.
    const pX = voters[voters.length - 8];
    const p11 = await fetchProposal(11);
    const installed = await executeUpgrade(11, pX.publicKey, 4, ammBuf11()).then(() => true, () => false);
    assert.isFalse(installed, "a frozen program can't be upgraded");
    const expire = () => gov.methods.expireProposal(new BN(11)).accounts({
      config: govConfig, proposal: proposalPda(11), proposerState: proposerPda(pX.publicKey), proposer: pX.publicKey,
      governanceAuthority: govAuthority(),
    }).remainingAccounts([
      { pubkey: ammBuf11(), isWritable: true, isSigner: false }, { pubkey: LOADER, isWritable: false, isSigner: false },
    ]).rpc();
    await expectAnchorError(expire, "NotExpired");
    await waitForChainTime(conn, p11.executableAt.toNumber() + 20);
    const before = await lamports(pX.publicKey);
    const held = BigInt((await conn.getAccountInfo(ammBuf11(), "processed"))!.lamports);
    await expire();
    assert.isNull(await conn.getAccountInfo(proposalPda(11), "processed"), "closed");
    assert.isNull(await conn.getAccountInfo(ammBuf11(), "processed"), "the upload returned");
    assert.isTrue((await lamports(pX.publicKey)) - before >= BOND + held, "bond, rent and the upload's SOL back to the proposer");
  });

  // --- Step 4d-ii-a: wind-down ----------------------------------------------------------

  // Every way into the wind-down keeps the AMM paused and notifies the treasury.
  const ammPauseAccounts = () => ({
    ammConfig, ammPauser: m.ammPauser, ammProgram: m.ammProgramId,
    treasury: treasuryState, treasuryNotifier: m.treasuryNotifier, treasuryProgram: treasuryProgram.programId,
  });
  const signalWindDown = (k: Keypair) =>
    program.methods.signalWindDown().accounts({
      keeper: k.publicKey, keeperOperator: m.keeperOperator(k), keeperRegistry: m.keeperRegistry, config: configPda,
      signal: PublicKey.findProgramAddressSync([Buffer.from("wind_down_signal"), k.publicKey.toBuffer()], program.programId)[0],
      ...ammPauseAccounts(), systemProgram: SystemProgram.programId,
    }).signers([k]).rpc();
  const windDownExpiredPause = () =>
    program.methods.windDownExpiredPause().accounts({ config: configPda, ...ammPauseAccounts() }).rpc();
  const TOKEN_PROGRAM_ID = anchor.utils.token.TOKEN_PROGRAM_ID;
  const retireMint = () =>
    program.methods.retireMintAuthority().accounts({
      config: configPda, ziranMint: m.ziranMint,
      mintAuthority: PublicKey.findProgramAddressSync([Buffer.from("mint_authority")], program.programId)[0],
      tokenProgram: TOKEN_PROGRAM_ID,
    }).rpc();

  it("D1 (39U): no wind-down in the first 12 months after Genesis - the vote can't be proposed, the keepers' signals are refused, and an expired pause just continues until they resume", async () => {
    const proposer = voters[voters.length - 4];
    await fundAll([proposer], 3 * LAMPORTS_PER_SOL);
    await expectAnchorError(() => propose(proposer, 13, PARAM.windDown, 1), "FirstYear");
    for (const k of pauseSquad) await m.signal("signalPause", k);
    await expectAnchorError(() => signalWindDown(pauseSquad[0]), "FirstYear");
    // Past its 14-day limit (20 s in test builds), the pause doesn't start a wind-down.
    await waitForChainTime(conn, (await fetchConfig()).pausedAt.toNumber() + 21);
    await expectAnchorError(windDownExpiredPause, "FirstYear");
    const c = await fetchConfig();
    assert.isTrue(c.paused, "still paused");
    assert.equal(c.woundDownAt.toNumber(), 0);
    for (const k of pauseSquad) await m.signal("signalResume", k);
    assert.isFalse((await fetchConfig()).paused, "the keepers can always resume");

    // TEST BUILDS ONLY: a year passes (Genesis' start moves back a year), so the tests
    // after this one can wind down. Refused in a production build.
    await program.methods.testEndFirstYear().accounts({ payer: provider.wallet.publicKey, config: configPda }).rpc();
  });

  it("emergency wind-down: keepers' signals count only during a pause and reset when it lifts; an expired pause can't be used early", async () => {
    await expectAnchorError(() => signalWindDown(pauseSquad[0]), "NotPaused");
    for (const k of pauseSquad) await m.signal("signalPause", k);
    assert.isTrue((await fetchConfig()).paused);

    // One signal - short of 2/3 - and no signalling twice in the same pause.
    await signalWindDown(pauseSquad[0]);
    assert.equal((await fetchConfig()).windDownSignals, 1);
    await expectAnchorError(() => signalWindDown(pauseSquad[0]), "AlreadySignalled");
    // The pause is far from its 14-day limit (20 s in test builds).
    await expectAnchorError(windDownExpiredPause, "PauseNotExpired");

    // Lifting the pause wipes the signals: they never carry over to a later pause.
    for (const k of pauseSquad) await m.signal("signalResume", k);
    const c = await fetchConfig();
    assert.isFalse(c.paused);
    assert.equal(c.windDownSignals, 0);
    assert.equal(c.woundDownAt.toNumber(), 0);
  });

  it("voluntary wind-down: one wallet, one vote; passes at 60% of ALL eligible wallets, with no timelock; then blessing, windows, pauses and proposals stop and the AMM stays paused", async () => {
    const proposer = voters[voters.length - 4];
    await fundAll([proposer], 3 * LAMPORTS_PER_SOL);
    await expectAnchorError(() => propose(proposer, 13, PARAM.windDown, 2), "ValueOutOfBounds");
    await propose(proposer, 13, PARAM.windDown, 1);
    const p8 = await fetchProposal(13);
    const need = Math.ceil((p8.eligibleWallets * 60) / 100);
    const crowd = [wallet, ...freshlyBlessed];
    assert.isAtLeast(crowd.length, need, "enough blessed wallets to reach 60%");

    // The mining wallet would weigh 2 on a setting; on a wind-down every wallet is 1.
    await castVote(wallet, 13, true);
    assert.equal((await gov.account.voteRecord.fetch(votePda(13, wallet.publicKey))).weight.toNumber(), 1);
    const yes = crowd.slice(1, need);
    await fundAll(yes, 0.01 * LAMPORTS_PER_SOL); // the vote receipts' rent
    for (let i = 0; i < yes.length; i += 20) await Promise.all(yes.slice(i, i + 20).map((kp) => castVote(kp, 13, true)));
    const tally = await fetchProposal(13);
    assert.equal(tally.votesFor.toNumber(), need, "FOR counts wallets");

    await waitForChainTime(conn, tally.votingEndsAt.toNumber() + 1);
    await finalizeProposal(13, proposer.publicKey);
    const passed = await fetchProposal(13);
    assert.property(passed.status, "passed");
    assert.equal(passed.executableAt.toNumber(), passed.votingEndsAt.toNumber(), "no timelock: the 7-day LP withdrawal period is the time to react");

    // Applied through ziran-mining, which also keeps the AMM paused.
    const execWindDown = (remaining: boolean) =>
      gov.methods.executeProposal(new BN(13)).accounts({
        config: govConfig, proposal: proposalPda(13), proposerState: proposerPda(proposer.publicKey), proposer: proposer.publicKey,
        governanceAuthority: gpda(Buffer.from("governance_authority")), target: configPda, targetProgram: program.programId, miningConfig: configPda,
      }).remainingAccounts(remaining ? [
        { pubkey: ammConfig, isWritable: true, isSigner: false },
        { pubkey: m.ammPauser, isWritable: false, isSigner: false },
        { pubkey: m.ammProgramId, isWritable: false, isSigner: false },
        { pubkey: treasuryState, isWritable: true, isSigner: false },
        { pubkey: m.treasuryNotifier, isWritable: false, isSigner: false },
        { pubkey: treasuryProgram.programId, isWritable: false, isSigner: false },
      ] : []).rpc();
    await expectAnchorError(() => execWindDown(false), "MissingAccounts");
    const before = await lamports(proposer.publicKey);
    await execWindDown(true);
    const c = await fetchConfig();
    assert.isAbove(c.woundDownAt.toNumber(), 0);
    assert.equal(c.windDownReason, 1, "by vote");
    assert.isTrue((await amm.account.ammConfig.fetch(ammConfig, "processed")).paused, "trading and new liquidity stop");
    assert.isTrue((await lamports(proposer.publicKey)) - before > BOND, "bond and rent back");
    assert.isNull(await conn.getAccountInfo(proposalPda(13), "processed"));

    // Final: nothing new starts, and the pause machinery can't lift the AMM's pause.
    const late = Keypair.generate();
    await fundAll([late], LAMPORTS_PER_SOL);
    // (Any window that still has a record: the early ones were retired above, 33B.)
    await expectAnchorError(async () => bless(late, (await fetchConfig()).nextWindowIndex.toNumber() - 1), "WoundDown");
    await expectAnchorError(() => propose(proposerB, 14, PARAM.ammFee, 30), "WoundDown");
    // Decision TTTT: code changes are still allowed while winding down - here they
    // get past the wind-down check and stop only because the programs were frozen.
    await expectAnchorError(() => proposeCode(proposerB, 14, PARAM.upgrade, 4), "Frozen");
    await expectAnchorError(() => proposeCode(proposerB, 14, PARAM.freeze, 1), "Frozen");
    await expectAnchorError(() => m.signal("signalPause", pauseSquad[0]), "WoundDown");
    await expectAnchorError(() => signalWindDown(pauseSquad[0]), "WoundDown");
    await expectAnchorError(windDownExpiredPause, "WoundDown");
  });

  it("after the wind-down: no new window opens, and minting has already ended (with Genesis)", async () => {
    // Minting ended when the last Genesis window settled (4e-i); a wind-down during
    // Genesis would end it here instead (retire_mint_authority - condition unit-tested).
    await expectAnchorError(retireMint, "MintAlreadyRetired");
    // The treasury heard about it: its 7-day LP withdrawal period is running (30 s in
    // test builds), so the terminal state can't start yet.
    const tr = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(tr.woundDownAt.toNumber(), (await fetchConfig()).woundDownAt.toNumber());
    await expectAnchorError(() => withdrawLp(NATIVE_MINT), "NotTerminal");
    const c = await fetchConfig();
    assert.equal(c.windowsSettled, c.nextWindowIndex.toNumber(), "every window settled");
    await waitForChainTime(conn, c.nextWindowEarliestAt.toNumber() + 9);
    await expectAnchorError(() => m.openWindow(keepers[1], c.nextWindowIndex.toNumber()), "WoundDown");
  });

  // --- Step 4d-ii-b: the terminal state and burn-to-claim -------------------------------

  it("terminal state: after the LP withdrawal period the protocol's LP comes out of both pools, all protocol ZIRAN is burned and all SOL/USDC pooled; then anyone burns ZIRAN for the same share of each", async () => {
    const t0 = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    await waitForChainTime(conn, t0.woundDownAt.toNumber() + 31);

    // The protocol's LP comes out first.
    await expectAnchorError(() => sweep(t0.solReserve), "LpNotWithdrawn");
    const pools = [NATIVE_MINT, t0.usdcMint].map((q: PublicKey) => poolPda(q));
    const owedBefore = BigInt((await amm.account.pool.fetch(pools[0], "processed")).burnOwedZiran.toString());
    assert.isTrue(owedBefore > BigInt(0), "a carve-out still owed going in (39X)");
    for (const q of [NATIVE_MINT, t0.usdcMint]) await withdrawLp(q);
    for (const p of pools) {
      const pool = await amm.account.pool.fetch(p, "processed");
      assert.equal(await tokenAmount(pool.protocolLp), BigInt(0), "no protocol LP left");
      // 39X: nothing left owed on the books - it went with the withdrawal.
      assert.equal(pool.opsOwedQuote.toString(), "0");
      assert.equal(pool.burnOwedZiran.toString(), "0");
    }
    assert.equal((await treasuryProgram.account.treasury.fetch(treasuryState, "processed")).lpWithdrawn, 3);

    // Every treasury account is swept: SOL into pending SOL (plain SOL), USDC into the
    // USDC reserve, ZIRAN burned. Claims can't open until that's all done.
    const acct = accountsToSweep(t0);
    await expectAnchorError(openClaims, "NotAllSwept");
    const [supply0, pending0, usdc0] = [await ziranSupply(), await lamports(t0.pendingSol), await tokenAmount(t0.usdcReserve)];
    let ziranBurned = BigInt(0), solIn = BigInt(0), usdcIn = BigInt(0);
    for (const a of acct.ziran) ziranBurned += await tokenAmount(a);
    for (const a of acct.sol) solIn += await lamports(a);
    for (const a of acct.usdc) usdcIn += await tokenAmount(a);
    for (const a of [...acct.ziran, ...acct.sol, ...acct.usdc]) await sweep(a);
    assert.isTrue(ziranBurned > BigInt(0), "the protocol held ZIRAN (waiting room, LP, fee pools)");
    assert.equal(await ziranSupply(), supply0 - ziranBurned, "all protocol ZIRAN burned");
    assert.equal(await lamports(t0.pendingSol), pending0 + solIn, "wrapped SOL closed into the SOL claim vault");
    assert.equal(await tokenAmount(t0.usdcReserve), usdc0 + usdcIn);
    for (const a of acct.sol) assert.isNull(await conn.getAccountInfo(a, "processed"));
    const t1 = await treasuryProgram.account.treasury.fetch(treasuryState, "processed");
    assert.equal(BigInt(t1.protocolZiranBurned.toString()), ziranBurned);

    await expectAnchorError(() => claim(wallet, BigInt(1)), "ClaimsNotOpen");
    await openClaims();
    assert.isTrue((await treasuryProgram.account.treasury.fetch(treasuryState, "processed")).claimsOpen);

    // Two holders claim, one after the other: each gets exactly amount / supply of
    // both vaults, so the per-ZIRAN share is the same for both (up to rounding).
    const holders: [Keypair, bigint][] = [];
    for (const kp of [wallet, m.ripe, ...freshlyBlessed]) {
      const info = await conn.getAccountInfo(ziranAta(kp.publicKey), "processed");
      if (info) {
        const bal = await tokenAmount(ziranAta(kp.publicKey));
        if (bal > BigInt(0)) holders.push([kp, bal]);
      }
      if (holders.length === 2) break;
    }
    assert.equal(holders.length, 2, "two ZIRAN holders from the mining tests");
    await expectAnchorError(() => claim(holders[0][0], BigInt(0)), "NothingToClaim");
    const floor = BigInt(t1.pendingSolRentFloor.toString());
    const perZiran: [bigint, bigint, bigint][] = [];
    for (const [kp, bal] of [[holders[0][0], holders[0][1] / BigInt(2)], [holders[1][0], holders[1][1]]] as [Keypair, bigint][]) {
      const [supply, solVault, usdcVault] = [await ziranSupply(), (await lamports(t0.pendingSol)) - floor, await tokenAmount(t0.usdcReserve)];
      const wantSol = (bal * solVault) / supply, wantUsdc = (bal * usdcVault) / supply;
      await claim(kp, bal);
      assert.equal((await lamports(t0.pendingSol)) - floor, solVault - wantSol, "SOL out = amount x vault / supply");
      assert.equal(await tokenAmount(t0.usdcReserve), usdcVault - wantUsdc);
      assert.equal(await tokenAmount(usdcAta(kp.publicKey, t0.usdcMint)), wantUsdc);
      assert.equal(await ziranSupply(), supply - bal, "the claimed ZIRAN is burned");
      perZiran.push([bal, wantSol, wantUsdc]);
    }
    // Same share per ZIRAN for both claimers: |sol1/bal1 - sol2/bal2| < 1 lamport per ZIRAN claimed.
    const [[b1, s1, u1], [b2, s2, u2]] = perZiran;
    const diffSol = s1 * b2 > s2 * b1 ? s1 * b2 - s2 * b1 : s2 * b1 - s1 * b2;
    const diffUsdc = u1 * b2 > u2 * b1 ? u1 * b2 - u2 * b1 : u2 * b1 - u1 * b2;
    assert.isTrue(diffSol <= b1 + b2 && diffUsdc <= b1 + b2, "equal per-ZIRAN share");
    console.log(`      claims: ${Number(b1) / 1e9} ZIRAN -> ${Number(s1) / 1e9} SOL + ${Number(u1) / 1e6} USDC; ${Number(b2) / 1e9} ZIRAN -> ${Number(s2) / 1e9} SOL + ${Number(u2) / 1e6} USDC`);
  });
});
