//! ziran-mining
//!
//! Blessing, window/chapter state, and the passive mining record/finalize flow.
//! This is the core security-critical program in Ziran Protocol - see
//! ARCHITECTURE.md §1.2 and §1.3 before touching anything in `instructions/`.
//!
//! Keepers and indexers are registered and staked in the ziran-keeper / ziran-indexer
//! programs (build order step 3); this program reads their accounts to check who
//! may act (see keepers.rs).

use anchor_lang::prelude::*;

pub mod character_hex_table;
pub mod constants;
pub mod errors;
pub mod instructions;
pub mod keepers;
pub mod maturation;
pub mod merkle;
pub mod rewards;
pub mod rotation;
pub mod state;
pub mod timing;
pub mod token;

use instructions::*;

declare_id!("Fve1ehBmJbPb3gYt14n7KwrFUPXv8q5oxwf5zr59ZZtE");

// 41B: a devnet build has production timing; a test timing on top of it would be a
// test build that looks deployable.
#[cfg(all(feature = "devnet", any(feature = "test-timing", feature = "sim-timing")))]
compile_error!("the `devnet` build has production timing: build it without `test-timing` or `sim-timing`");

#[program]
pub mod ziran_mining {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        instructions::initialize_handler(ctx)
    }

    /// Once, by anyone: writes ZIRAN's token metadata (name, ticker, the link to its logo
    /// and description) through Metaplex, signed by the mint's own authority, locked for
    /// good (43A-43C). Devnet and mainnet only: a local chain has no Metaplex.
    pub fn write_token_metadata(ctx: Context<WriteTokenMetadata>) -> Result<()> {
        instructions::write_token_metadata_handler(ctx)
    }

    /// Once, by anyone: writes the permanent genesis record of the fixed economics
    /// (step 4d-iii-a). Nothing can ever change it.
    pub fn record_genesis(ctx: Context<RecordGenesis>) -> Result<()> {
        instructions::record_genesis_handler(ctx)
    }

    pub fn bless_wallet(ctx: Context<BlessWallet>) -> Result<()> {
        instructions::bless_wallet_handler(ctx)
    }

    /// A registered keeper opens its work record, once (decision 17A): from then on its
    /// transactions of protocol work are counted, for the daily fee refund.
    pub fn open_keeper_work(ctx: Context<OpenKeeperWork>) -> Result<()> {
        instructions::open_keeper_work_handler(ctx)
    }

    /// A keeper that has left closes its work record; the deposit returns to its key.
    pub fn close_keeper_work(ctx: Context<CloseKeeperWork>) -> Result<()> {
        instructions::close_keeper_work_handler(ctx)
    }

    /// Pre-Genesis -> Genesis: starts the 24h countdown. Keeper-triggered.
    pub fn start_genesis(ctx: Context<StartGenesis>) -> Result<()> {
        instructions::start_genesis_handler(ctx)
    }

    /// A blessed wallet buys +5% maturation (ARCHITECTURE.md §1.7).
    pub fn accelerate(ctx: Context<Accelerate>) -> Result<()> {
        instructions::accelerate_handler(ctx)
    }

    /// Keeper-triggered; see ARCHITECTURE.md §1.8.
    pub fn open_window(ctx: Context<OpenWindow>) -> Result<()> {
        instructions::count_signed(&ctx.accounts.work)?;
        instructions::open_window_handler(ctx)
    }

    /// Permissionless: draws a window's keeper rotation (7 at launch, governable 3-11)
    /// from a future slot hash; the previous window's keepers hand over to it.
    pub fn draw_rotation(ctx: Context<DrawRotation>) -> Result<()> {
        {
            let a = &mut *ctx.accounts;
            instructions::count_worker(&a.worker, &mut a.work)?;
        }
        instructions::draw_rotation_handler(ctx)
    }

    /// Keeper-triggered once the window's 3 hours are up; reveals its character.
    pub fn close_window(ctx: Context<CloseWindow>) -> Result<()> {
        instructions::count_signed(&ctx.accounts.work)?;
        instructions::close_window_handler(ctx)
    }

    /// Keeper-triggered after the fact grace period: locks the window's reward split
    /// and mints the treasury's share (ARCHITECTURE.md §1.6).
    pub fn finalize_window(ctx: Context<FinalizeWindow>) -> Result<()> {
        instructions::count_signed(&ctx.accounts.work)?;
        instructions::finalize_window_handler(ctx)
    }

    /// Permissionless: draws a finalized window's lottery from a future slot hash.
    pub fn draw_lottery(ctx: Context<DrawLottery>) -> Result<()> {
        {
            let a = &mut *ctx.accounts;
            instructions::count_worker(&a.worker, &mut a.work)?;
        }
        instructions::draw_lottery_handler(ctx)
    }

    /// Permissionless (keepers crank it): pays one wallet its reward for one window.
    pub fn distribute_reward(ctx: Context<DistributeReward>) -> Result<()> {
        {
            let a = &mut *ctx.accounts;
            instructions::count_worker(&a.worker, &mut a.work)?;
        }
        instructions::distribute_reward_handler(ctx)
    }

    /// A keeper signals for an emergency pause; 2/3 of active keepers pauses mining,
    /// blessing, fact reports and accelerations (ARCHITECTURE.md §1.9 J).
    pub fn signal_pause(ctx: Context<SignalPause>) -> Result<()> {
        instructions::signal_pause_handler(ctx)
    }

    /// While paused: a keeper signals to resume; 2/3 of active keepers lifts it.
    pub fn signal_resume(ctx: Context<SignalPause>) -> Result<()> {
        instructions::signal_resume_handler(ctx)
    }

    /// Permissionless: slashes a keeper proven (from two of its own on-chain votes) to
    /// have double-reported a transaction (ARCHITECTURE.md §1.9 G).
    pub fn slash_double_report(ctx: Context<SlashDoubleReport>) -> Result<()> {
        instructions::slash_double_report_handler(ctx)
    }

    /// A keeper on duty marks the indexers it reached this period (decision 13M); the
    /// indexers' records are the remaining accounts.
    pub fn mark_indexers<'info>(ctx: Context<'_, '_, 'info, 'info, MarkIndexers<'info>>) -> Result<()> {
        instructions::mark_indexers_handler(ctx)
    }

    /// A keeper on duty puts a report an indexer signed on the chain as false (13K);
    /// the transaction must carry the indexer's signature over it.
    pub fn accuse_indexer(
        ctx: Context<AccuseIndexer>,
        wallet: Pubkey,
        tx_signature: [u8; 64],
        landing_slot: u64,
        report_hash: [u8; 32],
    ) -> Result<()> {
        // 68G: per-transaction reports exist only in a practice-chain build.
        #[cfg(any(feature = "test-timing", feature = "sim-timing"))]
        {
            instructions::count_signed(&ctx.accounts.work)?;
            instructions::accuse_indexer_handler(ctx, wallet, tx_signature, landing_slot, report_hash)
        }
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        {
            let _ = (ctx, wallet, tx_signature, landing_slot, report_hash);
            err!(errors::MiningError::PerTransactionRetired)
        }
    }

    /// 68F: a keeper on duty puts a per-wallet report an indexer signed (68D) on the chain
    /// as false; the transaction must carry the indexer's signature over it.
    pub fn accuse_indexer_tally(
        ctx: Context<AccuseIndexerTally>,
        wallet: Pubkey,
        report: TallyReport,
        report_hash: [u8; 32],
    ) -> Result<()> {
        instructions::count_signed(&ctx.accounts.work)?;
        instructions::accuse_indexer_tally_handler(ctx, wallet, report, report_hash)
    }

    /// Another keeper judging an accusation agrees; at 2/3 the indexer takes a strike.
    pub fn vote_accusation(ctx: Context<VoteAccusation>) -> Result<()> {
        instructions::count_signed(&ctx.accounts.work)?;
        instructions::vote_accusation_handler(ctx)
    }

    /// Anyone, with a bond: challenges a confirmed fact as false (28C, 36A, 36B).
    pub fn challenge_fact<'info>(ctx: Context<'_, '_, 'info, 'info, ChallengeFact<'info>>) -> Result<()> {
        // 68G: fact records exist only in a practice-chain build.
        #[cfg(any(feature = "test-timing", feature = "sim-timing"))]
        return instructions::challenge_fact_handler(ctx);
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        {
            let _ = ctx;
            err!(errors::MiningError::PerTransactionRetired)
        }
    }

    /// Anyone, with a bond: challenges a confirmed wallet tally as false - one entry,
    /// proven in it, or the whole tally (66E, 68A-68C). Judged and slashed as a fact's.
    pub fn challenge_tally<'info>(ctx: Context<'_, '_, 'info, 'info, ChallengeTally<'info>>, entry: Option<TallyEntry>) -> Result<()> {
        instructions::challenge_tally_handler(ctx, entry)
    }

    /// A seasoned keeper that didn't vouch for the fact finds it false; at 2/3 of
    /// those keepers the challenge is upheld and the bond returned (36D, 36E).
    pub fn vote_challenge(ctx: Context<VoteChallenge>) -> Result<()> {
        instructions::count_signed(&ctx.accounts.work)?;
        instructions::vote_challenge_handler(ctx)
    }

    /// Permissionless, once a challenge is upheld: one keeper that vouched for the
    /// false fact loses its stake and is barred (36F).
    pub fn slash_false_voucher(ctx: Context<SlashFalseVoucher>) -> Result<()> {
        instructions::slash_false_voucher_handler(ctx)
    }

    /// Permissionless: closes a finished challenge (a lapsed one's bond is forfeit).
    pub fn close_challenge(ctx: Context<CloseChallenge>) -> Result<()> {
        instructions::close_challenge_handler(ctx)
    }

    /// A juror takes back its vote receipt's deposit once the challenge is finished.
    pub fn close_jury_vote(ctx: Context<CloseJuryVote>) -> Result<()> {
        instructions::close_jury_vote_handler(ctx)
    }

    /// Permissionless: closes a decided or lapsed accusation, returning its deposit.
    pub fn close_accusation(ctx: Context<CloseAccusation>) -> Result<()> {
        instructions::close_accusation_handler(ctx)
    }

    /// Permissionless: once a window is settled, closes its facts - many in one
    /// transaction - and refunds each one's rent to whoever paid it.
    pub fn close_facts<'info>(ctx: Context<'_, '_, 'info, 'info, CloseFacts<'info>>, window_index: u64) -> Result<()> {
        {
            let a = &mut *ctx.accounts;
            instructions::count_worker(&a.worker, &mut a.work)?;
        }
        // 67F: per-transaction records exist only in a practice-chain build.
        #[cfg(any(feature = "test-timing", feature = "sim-timing"))]
        return instructions::close_facts_handler(ctx, window_index);
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        {
            let _ = (ctx, window_index);
            err!(errors::MiningError::PerTransactionRetired)
        }
    }

    /// Permissionless: once a window is settled, closes its wallet tallies - many in one
    /// transaction - and refunds each one's rent to whoever paid it (67E).
    pub fn close_tallies<'info>(ctx: Context<'_, '_, 'info, 'info, CloseTallies<'info>>, window_index: u64) -> Result<()> {
        {
            let a = &mut *ctx.accounts;
            instructions::count_worker(&a.worker, &mut a.work)?;
        }
        instructions::close_tallies_handler(ctx, window_index)
    }

    /// Keepers report facts `(wallet, signature, landing_slot)` only - never a win/loss
    /// result - many in one transaction (batch voting, XXXXXXXX). See ARCHITECTURE.md
    /// §1.3 and instructions::submit_facts.
    pub fn submit_facts<'info>(
        ctx: Context<'_, '_, 'info, 'info, SubmitFacts<'info>>,
        window_index: u64,
        reports: Vec<FactReport>,
    ) -> Result<()> {
        // 67F: per-transaction voting exists only in a practice-chain build.
        #[cfg(any(feature = "test-timing", feature = "sim-timing"))]
        {
            instructions::count_signed(&ctx.accounts.work)?;
            instructions::submit_facts_handler(ctx, window_index, reports)
        }
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        {
            let _ = (ctx, window_index, reports);
            err!(errors::MiningError::PerTransactionRetired)
        }
    }

    /// Keepers vote on each wallet's window once - its attempt count and the fingerprint
    /// of its transactions, never a win/loss result - many wallets in one transaction,
    /// after the window closes (66A-66C, 67A-67C). See instructions::submit_tallies.
    pub fn submit_tallies<'info>(
        ctx: Context<'_, '_, 'info, 'info, SubmitTallies<'info>>,
        window_index: u64,
        reports: Vec<TallyReport>,
    ) -> Result<()> {
        instructions::count_signed(&ctx.accounts.work)?;
        instructions::submit_tallies_handler(ctx, window_index, reports)
    }

    /// Permissionless: proves wallets' matching attempts against their confirmed tallies
    /// and the window's roll, many in one transaction (66D, 67D).
    pub fn prove_wins<'info>(
        ctx: Context<'_, '_, 'info, 'info, ProveWins<'info>>,
        window_index: u64,
        proofs: Vec<WinProof>,
    ) -> Result<()> {
        {
            let a = &mut *ctx.accounts;
            instructions::count_worker(&a.worker, &mut a.work)?;
        }
        instructions::prove_wins_handler(ctx, window_index, proofs)
    }

    /// Practice-chain builds only, signed by the upgrade key, once: the first window
    /// confirmed one wallet at a time (67F).
    pub fn start_tallies(ctx: Context<StartTallies>, from_window: u64) -> Result<()> {
        instructions::start_tallies_handler(ctx, from_window)
    }

    /// Only ziran-governance (applying a passed proposal): keepers drawn per window,
    /// 3-11 (step 4d-i-b).
    pub fn set_rotation_size(ctx: Context<SetRotationSize>, size: u8) -> Result<()> {
        instructions::set_rotation_size_handler(ctx, size)
    }

    /// TEST BUILDS ONLY: jump the window counter forward (step 4e-i). Always fails
    /// in a production build.
    pub fn test_fast_forward(ctx: Context<TestFastForward>, previous_index: u64, stub_index: u64) -> Result<()> {
        instructions::test_fast_forward_handler(ctx, previous_index, stub_index)
    }

    /// TEST BUILDS ONLY (39U): moves Genesis' start back a year. Always fails in a
    /// production build.
    pub fn test_end_first_year(ctx: Context<TestEndFirstYear>) -> Result<()> {
        instructions::test_end_first_year_handler(ctx)
    }

    /// Only ziran-governance: a passed wind-down vote begins the wind-down (step 4d-ii-a).
    pub fn wind_down_by_governance(ctx: Context<WindDownByGovernance>) -> Result<()> {
        instructions::wind_down_by_governance_handler(ctx)
    }

    /// During a pause, a keeper signals for the emergency wind-down; 2/3 of active
    /// keepers begins it (step 4d-ii-a).
    pub fn signal_wind_down(ctx: Context<SignalWindDown>) -> Result<()> {
        instructions::signal_wind_down_handler(ctx)
    }

    /// Permissionless: a pause still in force after 14 days begins the wind-down.
    pub fn wind_down_expired_pause(ctx: Context<WindDownExpiredPause>) -> Result<()> {
        instructions::wind_down_expired_pause_handler(ctx)
    }

    /// Permissionless, once winding down and every opened window has settled: ends ZIRAN
    /// minting for good.
    pub fn retire_mint_authority(ctx: Context<RetireMintAuthority>) -> Result<()> {
        instructions::retire_mint_authority_handler(ctx)
    }

    /// Permissionless: closes a long-settled window's record and returns its deposit to
    /// whoever paid it (decision 33B).
    pub fn retire_window(ctx: Context<RetireWindow>, window_index: u64) -> Result<()> {
        {
            let a = &mut *ctx.accounts;
            instructions::count_worker(&a.worker, &mut a.work)?;
        }
        instructions::retire_window_handler(ctx, window_index)
    }

    pub fn capture_outcome_roll(ctx: Context<CaptureOutcomeRoll>) -> Result<()> {
        {
            let a = &mut *ctx.accounts;
            instructions::count_worker(&a.worker, &mut a.work)?;
        }
        instructions::capture_outcome_roll_handler(ctx)
    }

    /// Permissionless: computes confirmed facts' outcomes on-chain from their
    /// signatures and the window's roll, many in one transaction. See ARCHITECTURE.md §1.3.
    pub fn resolve_outcomes<'info>(ctx: Context<'_, '_, 'info, 'info, ResolveOutcomes<'info>>, window_index: u64) -> Result<()> {
        {
            let a = &mut *ctx.accounts;
            instructions::count_worker(&a.worker, &mut a.work)?;
        }
        // 67F: per-transaction records exist only in a practice-chain build.
        #[cfg(any(feature = "test-timing", feature = "sim-timing"))]
        return instructions::resolve_outcomes_handler(ctx, window_index);
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        {
            let _ = (ctx, window_index);
            err!(errors::MiningError::PerTransactionRetired)
        }
    }
}
