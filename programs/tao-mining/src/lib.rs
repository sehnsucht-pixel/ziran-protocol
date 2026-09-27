//! tao-mining
//!
//! Blessing, window/chapter state, and the passive mining record/finalize flow.
//! This is the core security-critical program in TAO Protocol - see
//! ARCHITECTURE.md §1.2 and §1.3 before touching anything in `instructions/`.
//!
//! Keepers and indexers are registered and staked in the tao-keeper / tao-indexer
//! programs (build order step 3); this program reads their accounts to check who
//! may act (see keepers.rs).

use anchor_lang::prelude::*;

pub mod character_hex_table;
pub mod constants;
pub mod errors;
pub mod instructions;
pub mod keepers;
pub mod maturation;
pub mod rewards;
pub mod rotation;
pub mod state;
pub mod timing;
pub mod token;

use instructions::*;

declare_id!("6pj1z6JmSLa4zFujiv532MgEAd9vc8KWRCoDviA3BQWK");

#[program]
pub mod tao_mining {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        instructions::initialize_handler(ctx)
    }

    /// Once, by anyone: writes the permanent genesis record of the fixed economics
    /// (step 4d-iii-a). Nothing can ever change it.
    pub fn record_genesis(ctx: Context<RecordGenesis>) -> Result<()> {
        instructions::record_genesis_handler(ctx)
    }

    pub fn bless_wallet(ctx: Context<BlessWallet>) -> Result<()> {
        instructions::bless_wallet_handler(ctx)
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
        instructions::open_window_handler(ctx)
    }

    /// Permissionless: draws a window's keeper rotation (7 at launch, governable 3-11)
    /// from a future slot hash; the previous window's keepers hand over to it.
    pub fn draw_rotation(ctx: Context<DrawRotation>) -> Result<()> {
        instructions::draw_rotation_handler(ctx)
    }

    /// Keeper-triggered once the window's 3 hours are up; reveals its character.
    pub fn close_window(ctx: Context<CloseWindow>) -> Result<()> {
        instructions::close_window_handler(ctx)
    }

    /// Keeper-triggered after the fact grace period: locks the window's reward split
    /// and mints the treasury's share (ARCHITECTURE.md §1.6).
    pub fn finalize_window(ctx: Context<FinalizeWindow>) -> Result<()> {
        instructions::finalize_window_handler(ctx)
    }

    /// Permissionless: draws a finalized window's lottery from a future slot hash.
    pub fn draw_lottery(ctx: Context<DrawLottery>) -> Result<()> {
        instructions::draw_lottery_handler(ctx)
    }

    /// Permissionless (keepers crank it): pays one wallet its reward for one window.
    pub fn distribute_reward(ctx: Context<DistributeReward>) -> Result<()> {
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

    /// Permissionless: once a window is settled, closes one of its facts and refunds
    /// the rent to whoever paid it.
    pub fn close_fact(ctx: Context<CloseFact>) -> Result<()> {
        instructions::close_fact_handler(ctx)
    }

    /// Keepers report the fact `(wallet, signature, landing_slot)` only - never a
    /// win/loss result. See ARCHITECTURE.md §1.3 and instructions::submit_fact.
    pub fn submit_fact(
        ctx: Context<SubmitFact>,
        window_index: u64,
        wallet: Pubkey,
        tx_signature: [u8; 64],
        landing_slot: u64,
        fact_seed: [u8; 32],
    ) -> Result<()> {
        instructions::submit_fact_handler(
            ctx,
            window_index,
            wallet,
            tx_signature,
            landing_slot,
            fact_seed,
        )
    }

    /// Only tao-governance (applying a passed proposal): keepers drawn per window,
    /// 3-11 (step 4d-i-b).
    pub fn set_rotation_size(ctx: Context<SetRotationSize>, size: u8) -> Result<()> {
        instructions::set_rotation_size_handler(ctx, size)
    }

    /// TEST BUILDS ONLY: jump the window counter forward (step 4e-i). Always fails
    /// in a production build.
    pub fn test_fast_forward(ctx: Context<TestFastForward>, previous_index: u64, stub_index: u64) -> Result<()> {
        instructions::test_fast_forward_handler(ctx, previous_index, stub_index)
    }

    /// Only tao-governance: a passed wind-down vote begins the wind-down (step 4d-ii-a).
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

    /// Permissionless, once winding down and every opened window has settled: ends TAO
    /// minting for good.
    pub fn retire_mint_authority(ctx: Context<RetireMintAuthority>) -> Result<()> {
        instructions::retire_mint_authority_handler(ctx)
    }

    /// Permissionless: captures a closed window's outcome roll from the blocks after
    /// its reporting deadline (decisions KKKKK-MMMMM). See ARCHITECTURE.md §1.3.
    pub fn capture_outcome_roll(ctx: Context<CaptureOutcomeRoll>) -> Result<()> {
        instructions::capture_outcome_roll_handler(ctx)
    }

    /// Permissionless: computes a confirmed fact's outcome on-chain from its
    /// signature and the window's roll. See ARCHITECTURE.md §1.3.
    pub fn resolve_outcome(ctx: Context<ResolveOutcome>) -> Result<()> {
        instructions::resolve_outcome_handler(ctx)
    }
}
