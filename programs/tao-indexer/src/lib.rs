//! tao-indexer - the indexer registry (ARCHITECTURE.md §1.9, build order step 3).
//!
//! Indexers are the data layer: they watch the chain continuously (not rotated),
//! feed keepers the mining facts they observe, and serve protocol history/APIs for
//! UIs. On-chain they only stake, send heartbeats (step 3b) and earn fee rewards
//! (step 4) - keepers remain the only ones who submit facts (the dev, 2026-09-22).
//!
//! Stake (>= 1.0 SOL floor) is held in the indexer's own IndexerOperator account, owned by
//! this program. Unstaking takes it off duty immediately; the stake can be withdrawn
//! 7 days later. Genesis requires at least one Active indexer (tao-mining checks).

use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("EZoyP6pCsYt44YPXS9Hh5CG4wYk1gLqLTxsTQtQ1AM6a");

/// Minimum indexer stake: 1.0 SOL (ARCHITECTURE.md §1.9).
pub const INDEXER_STAKE_FLOOR_LAMPORTS: u64 = 1_000_000_000;

/// Unstake cooldown: 7 days (56 windows).
#[cfg(not(feature = "test-timing"))]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 5;

pub const REGISTRY_SEED: &[u8] = b"registry";
pub const OPERATOR_SEED: &[u8] = b"operator";

#[program]
pub mod tao_indexer {
    use super::*;

    /// Creates the indexer registry. Once, by anyone.
    pub fn initialize_registry(ctx: Context<InitializeRegistry>) -> Result<()> {
        let registry = &mut ctx.accounts.registry;
        registry.active_count = 0;
        registry.total_staked_lamports = 0;
        registry.bump = ctx.bumps.registry;
        Ok(())
    }

    /// Registers the signer as an indexer, staking `stake_lamports` (>= 1.0 SOL).
    pub fn register(ctx: Context<Register>, stake_lamports: u64) -> Result<()> {
        require!(
            stake_lamports >= INDEXER_STAKE_FLOOR_LAMPORTS,
            IndexerError::StakeBelowFloor
        );
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.authority.to_account_info(),
                    to: ctx.accounts.operator.to_account_info(),
                },
            ),
            stake_lamports,
        )?;

        let operator = &mut ctx.accounts.operator;
        operator.authority = ctx.accounts.authority.key();
        operator.stake_lamports = stake_lamports;
        operator.status = IndexerStatus::Active;
        operator.registered_at = Clock::get()?.unix_timestamp;
        operator.unstake_unlocks_at = 0;
        operator.bump = ctx.bumps.operator;

        let registry = &mut ctx.accounts.registry;
        registry.active_count = registry.active_count.checked_add(1).ok_or(IndexerError::Overflow)?;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_add(stake_lamports)
            .ok_or(IndexerError::Overflow)?;
        msg!("Indexer {} registered with {} lamports", operator.authority, stake_lamports);
        Ok(())
    }

    /// Adds more stake to an active indexer.
    pub fn add_stake(ctx: Context<ModifyOperator>, lamports: u64) -> Result<()> {
        require!(
            ctx.accounts.operator.status == IndexerStatus::Active,
            IndexerError::NotActive
        );
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.authority.to_account_info(),
                    to: ctx.accounts.operator.to_account_info(),
                },
            ),
            lamports,
        )?;
        let operator = &mut ctx.accounts.operator;
        operator.stake_lamports = operator.stake_lamports.checked_add(lamports).ok_or(IndexerError::Overflow)?;
        let registry = &mut ctx.accounts.registry;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_add(lamports)
            .ok_or(IndexerError::Overflow)?;
        Ok(())
    }

    /// Takes the indexer off duty immediately and starts the 7-day cooldown.
    pub fn begin_unstake(ctx: Context<ModifyOperator>) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        require!(operator.status == IndexerStatus::Active, IndexerError::NotActive);
        operator.status = IndexerStatus::Unstaking;
        operator.unstake_unlocks_at = Clock::get()?
            .unix_timestamp
            .checked_add(UNSTAKE_COOLDOWN_SECS)
            .ok_or(IndexerError::Overflow)?;
        let registry = &mut ctx.accounts.registry;
        registry.active_count = registry.active_count.checked_sub(1).ok_or(IndexerError::Overflow)?;
        msg!("Indexer {} unstaking; withdrawable at {}", operator.authority, operator.unstake_unlocks_at);
        Ok(())
    }

    /// After the cooldown: closes the IndexerOperator account, returning the stake (and its
    /// rent) to the indexer.
    pub fn withdraw(ctx: Context<Withdraw>) -> Result<()> {
        let operator = &ctx.accounts.operator;
        require!(operator.status == IndexerStatus::Unstaking, IndexerError::NotUnstaking);
        require!(
            Clock::get()?.unix_timestamp >= operator.unstake_unlocks_at,
            IndexerError::CooldownActive
        );
        let registry = &mut ctx.accounts.registry;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_sub(operator.stake_lamports)
            .ok_or(IndexerError::Overflow)?;
        msg!("Indexer {} withdrew {} lamports", operator.authority, operator.stake_lamports);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct IndexerRegistry {
    /// Indexers currently Active (eligible for duty).
    pub active_count: u32,
    /// Total SOL staked by all indexers not yet withdrawn (lamports).
    pub total_staked_lamports: u64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum IndexerStatus {
    Active,
    Unstaking,
}

/// One indexer. PDA at seeds = [b"operator", authority]. Holds the indexer's stake as
/// lamports on top of its rent.
#[account]
#[derive(InitSpace)]
pub struct IndexerOperator {
    /// The indexer's signing key.
    pub authority: Pubkey,
    pub stake_lamports: u64,
    pub status: IndexerStatus,
    pub registered_at: i64,
    /// When the stake can be withdrawn (0 unless unstaking).
    pub unstake_unlocks_at: i64,
    pub bump: u8,
}

impl IndexerOperator {
    /// Whether this operator may act as an indexer right now.
    pub fn is_active(&self) -> bool {
        self.status == IndexerStatus::Active && self.stake_lamports >= INDEXER_STAKE_FLOOR_LAMPORTS
    }
}

#[derive(Accounts)]
pub struct InitializeRegistry<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + IndexerRegistry::INIT_SPACE, seeds = [REGISTRY_SEED], bump)]
    pub registry: Account<'info, IndexerRegistry>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Register<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, IndexerRegistry>,
    #[account(
        init,
        payer = authority,
        space = 8 + IndexerOperator::INIT_SPACE,
        seeds = [OPERATOR_SEED, authority.key().as_ref()],
        bump,
    )]
    pub operator: Account<'info, IndexerOperator>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ModifyOperator<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, IndexerRegistry>,
    #[account(
        mut,
        seeds = [OPERATOR_SEED, authority.key().as_ref()],
        bump = operator.bump,
        has_one = authority,
    )]
    pub operator: Account<'info, IndexerOperator>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, IndexerRegistry>,
    #[account(
        mut,
        close = authority,
        seeds = [OPERATOR_SEED, authority.key().as_ref()],
        bump = operator.bump,
        has_one = authority,
    )]
    pub operator: Account<'info, IndexerOperator>,
}

#[error_code]
pub enum IndexerError {
    #[msg("Stake is below the indexer floor (1.0 SOL).")]
    StakeBelowFloor,
    #[msg("This indexer is not active.")]
    NotActive,
    #[msg("This indexer is not unstaking.")]
    NotUnstaking,
    #[msg("The 7-day unstake cooldown hasn't passed yet.")]
    CooldownActive,
    #[msg("Arithmetic overflow.")]
    Overflow,
}
