//! tao-mining
//!
//! Blessing, window/chapter state, and the passive mining record/finalize flow.
//! This is the core security-critical program in TAO Protocol - see
//! ARCHITECTURE.md §1.2 and §1.3 before touching anything in `instructions/`.
//!
//! Build order (ARCHITECTURE.md §6): this program is step 2, built and reviewed in
//! isolation before tao-keeper/tao-indexer exist. Its embedded keeper allowlist
//! (see `constants::MAX_KEEPERS`, `instructions::register_keeper`) is a deliberate,
//! temporary stand-in for that dependency - do not mistake it for the real design.

use anchor_lang::prelude::*;

pub mod character_hex_table;
pub mod constants;
pub mod errors;
pub mod instructions;
pub mod maturation;
pub mod state;
pub mod timing;

use instructions::*;

declare_id!("6pj1z6JmSLa4zFujiv532MgEAd9vc8KWRCoDviA3BQWK");

#[program]
pub mod tao_mining {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        instructions::initialize_handler(ctx)
    }

    /// TEMPORARY - see instructions::register_keeper doc comment.
    pub fn register_keeper(ctx: Context<RegisterKeeper>) -> Result<()> {
        instructions::register_keeper_handler(ctx)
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

    /// Keeper-triggered once the window's 3 hours are up; reveals its character.
    pub fn close_window(ctx: Context<CloseWindow>) -> Result<()> {
        instructions::close_window_handler(ctx)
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

    /// Permissionless: computes the outcome on-chain from SlotHashes once consensus
    /// and the resolution delay have both been satisfied. See ARCHITECTURE.md §1.3.
    pub fn resolve_outcome(ctx: Context<ResolveOutcome>) -> Result<()> {
        instructions::resolve_outcome_handler(ctx)
    }
}
