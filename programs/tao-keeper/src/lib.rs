//! tao-keeper - the keeper registry (ARCHITECTURE.md §1.9, build order step 3).
//!
//! Keepers are the consensus layer: they open/close mining windows, vote on mining
//! facts, finalize windows and crank payouts in tao-mining. To do any of that, a
//! keeper must be registered here with at least the stake floor (0.5 SOL) and be
//! Active. tao-mining reads these accounts directly to check.
//!
//! Stake is held in the keeper's own KeeperOperator account, which this program owns - no
//! person (including the protocol's author) can move it. Unstaking takes the keeper
//! off duty immediately; the stake can only be withdrawn 7 days later (the dev,
//! 2026-09-22), so an operator can't pull its stake right after misbehaving.
//!
//! Step 3a scope: registry, staking, unstake cooldown. Rotation/uptime (3b) and
//! slashing/emergency pause (3c) come next. The variable part of the stake formula
//! (share of protocol assets) needs a SOL price from tao-amm (step 4); until then
//! the floor applies.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("GHA68Ubpe1gryhdkD4NGGDR8zrVQVhp1zqTBUBpKG4Rk");

/// Minimum keeper stake: 0.5 SOL (ARCHITECTURE.md §1.9).
pub const KEEPER_STAKE_FLOOR_LAMPORTS: u64 = 500_000_000;

/// Unstake cooldown: 7 days (56 windows).
#[cfg(not(feature = "test-timing"))]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 5;

pub const REGISTRY_SEED: &[u8] = b"registry";
pub const OPERATOR_SEED: &[u8] = b"operator";

#[program]
pub mod tao_keeper {
    use super::*;

    /// Creates the keeper registry. Once, by anyone.
    pub fn initialize_registry(ctx: Context<InitializeRegistry>) -> Result<()> {
        let registry = &mut ctx.accounts.registry;
        registry.active_count = 0;
        registry.total_staked_lamports = 0;
        registry.bump = ctx.bumps.registry;
        Ok(())
    }

    /// Registers the signer as a keeper, staking `stake_lamports` (>= 0.5 SOL).
    pub fn register(ctx: Context<Register>, stake_lamports: u64) -> Result<()> {
        require!(
            stake_lamports >= KEEPER_STAKE_FLOOR_LAMPORTS,
            KeeperError::StakeBelowFloor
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
        operator.status = KeeperStatus::Active;
        operator.registered_at = Clock::get()?.unix_timestamp;
        operator.unstake_unlocks_at = 0;
        operator.bump = ctx.bumps.operator;

        let registry = &mut ctx.accounts.registry;
        registry.active_count = registry.active_count.checked_add(1).ok_or(KeeperError::Overflow)?;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_add(stake_lamports)
            .ok_or(KeeperError::Overflow)?;
        msg!("Keeper {} registered with {} lamports", operator.authority, stake_lamports);
        Ok(())
    }

    /// Adds more stake to an active keeper.
    pub fn add_stake(ctx: Context<ModifyOperator>, lamports: u64) -> Result<()> {
        require!(
            ctx.accounts.operator.status == KeeperStatus::Active,
            KeeperError::NotActive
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
        operator.stake_lamports = operator.stake_lamports.checked_add(lamports).ok_or(KeeperError::Overflow)?;
        let registry = &mut ctx.accounts.registry;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_add(lamports)
            .ok_or(KeeperError::Overflow)?;
        Ok(())
    }

    /// Takes the keeper off duty immediately and starts the 7-day cooldown.
    pub fn begin_unstake(ctx: Context<ModifyOperator>) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        require!(operator.status == KeeperStatus::Active, KeeperError::NotActive);
        operator.status = KeeperStatus::Unstaking;
        operator.unstake_unlocks_at = Clock::get()?
            .unix_timestamp
            .checked_add(UNSTAKE_COOLDOWN_SECS)
            .ok_or(KeeperError::Overflow)?;
        let registry = &mut ctx.accounts.registry;
        registry.active_count = registry.active_count.checked_sub(1).ok_or(KeeperError::Overflow)?;
        msg!("Keeper {} unstaking; withdrawable at {}", operator.authority, operator.unstake_unlocks_at);
        Ok(())
    }

    /// After the cooldown: closes the KeeperOperator account, returning the stake (and its
    /// rent) to the keeper.
    pub fn withdraw(ctx: Context<Withdraw>) -> Result<()> {
        let operator = &ctx.accounts.operator;
        require!(operator.status == KeeperStatus::Unstaking, KeeperError::NotUnstaking);
        require!(
            Clock::get()?.unix_timestamp >= operator.unstake_unlocks_at,
            KeeperError::CooldownActive
        );
        let registry = &mut ctx.accounts.registry;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_sub(operator.stake_lamports)
            .ok_or(KeeperError::Overflow)?;
        msg!("Keeper {} withdrew {} lamports", operator.authority, operator.stake_lamports);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct KeeperRegistry {
    /// Keepers currently Active (eligible for duty).
    pub active_count: u32,
    /// Total SOL staked by all keepers not yet withdrawn (lamports).
    pub total_staked_lamports: u64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum KeeperStatus {
    Active,
    Unstaking,
}

/// One keeper. PDA at seeds = [b"operator", authority]. Holds the keeper's stake as
/// lamports on top of its rent.
#[account]
#[derive(InitSpace)]
pub struct KeeperOperator {
    /// The keeper's signing key.
    pub authority: Pubkey,
    pub stake_lamports: u64,
    pub status: KeeperStatus,
    pub registered_at: i64,
    /// When the stake can be withdrawn (0 unless unstaking).
    pub unstake_unlocks_at: i64,
    pub bump: u8,
}

impl KeeperOperator {
    /// Whether this operator may act as a keeper right now.
    pub fn is_active(&self) -> bool {
        self.status == KeeperStatus::Active && self.stake_lamports >= KEEPER_STAKE_FLOOR_LAMPORTS
    }
}

#[derive(Accounts)]
pub struct InitializeRegistry<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + KeeperRegistry::INIT_SPACE, seeds = [REGISTRY_SEED], bump)]
    pub registry: Account<'info, KeeperRegistry>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Register<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(
        init,
        payer = authority,
        space = 8 + KeeperOperator::INIT_SPACE,
        seeds = [OPERATOR_SEED, authority.key().as_ref()],
        bump,
    )]
    pub operator: Account<'info, KeeperOperator>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ModifyOperator<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(
        mut,
        seeds = [OPERATOR_SEED, authority.key().as_ref()],
        bump = operator.bump,
        has_one = authority,
    )]
    pub operator: Account<'info, KeeperOperator>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(
        mut,
        close = authority,
        seeds = [OPERATOR_SEED, authority.key().as_ref()],
        bump = operator.bump,
        has_one = authority,
    )]
    pub operator: Account<'info, KeeperOperator>,
}

#[error_code]
pub enum KeeperError {
    #[msg("Stake is below the keeper floor (0.5 SOL).")]
    StakeBelowFloor,
    #[msg("This keeper is not active.")]
    NotActive,
    #[msg("This keeper is not unstaking.")]
    NotUnstaking,
    #[msg("The 7-day unstake cooldown hasn't passed yet.")]
    CooldownActive,
    #[msg("Arithmetic overflow.")]
    Overflow,
}
