//! tao-keeper - the keeper registry (ARCHITECTURE.md §1.9, build order step 3).
//!
//! Keepers are the consensus layer: they open/close mining windows, vote on mining
//! facts, finalize windows and crank payouts in tao-mining. To do any of that, a
//! keeper must be registered here with at least the stake floor (0.5 SOL) and be
//! Active. tao-mining reads these accounts directly to check.
//!
//! Stake is held in the keeper's own KeeperOperator account, which this program owns,
//! so no person (including the protocol's author) can move it. Unstaking takes the
//! keeper off duty immediately; the stake can only be withdrawn 7 days later (dev,
//! 2026-09-22), so an operator can't pull its stake right after misbehaving.
//!
//! The KeeperList (step 3b) is the on-chain list of every active keeper that
//! tao-mining draws each window's rotation from - up to 1,000 keepers (dev,
//! 2026-09-22), raisable later with a one-constant upgrade.
//!
//! Heartbeats (step 3b): an operator is "present" for a 3-hour period of on-chain
//! time if it sent a heartbeat in it (dev, 2026-09-22, decisions M/N). Uptime is
//! the share of the last 56 periods (7 days) with a heartbeat, counting only periods
//! since registration. Below 90% a keeper isn't eligible for fee rewards (step 4);
//! stake is never slashed for downtime.
//!
//! The variable part of the stake formula (share of protocol assets) needs a SOL
//! price from tao-amm (step 4); until then the floor applies.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("GHA68Ubpe1gryhdkD4NGGDR8zrVQVhp1zqTBUBpKG4Rk");

/// Minimum keeper stake: 0.5 SOL (ARCHITECTURE.md §1.9).
pub const KEEPER_STAKE_FLOOR_LAMPORTS: u64 = 500_000_000;

/// Stake cap: the variable requirement never exceeds 2.5 SOL (ARCHITECTURE.md
/// §1.9; the requirement itself is pushed by tao-treasury, step 4c-ii-b).
pub const KEEPER_STAKE_CAP_LAMPORTS: u64 = 2_500_000_000;

/// Grace period for an operator whose stake falls below the requirement: 14 days,
/// then no fee pay until topped up (never slashed - decision LLL/PPP).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const STAKE_GRACE_SECS: i64 = 14 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const STAKE_GRACE_SECS: i64 = 10;
#[cfg(feature = "sim-timing")]
pub const STAKE_GRACE_SECS: i64 = 14 * 24 * 60 * 60 / 10;
pub const TREASURY_AUTHORITY_SEED: &[u8] = b"authority";

/// Most keepers the list can hold (dev, 2026-09-22).
pub const MAX_LISTED_KEEPERS: u32 = 1_000;

/// Uptime needed for fee-reward eligibility at launch: 90%. Governable 85-99%: the
/// live value is tao-treasury's `keeper_uptime_bps`, which its roll call uses
/// (step 4d-i-b).
pub const KEEPER_UPTIME_THRESHOLD_BPS: u32 = 9_000;

/// Unstake cooldown: 7 days (56 windows).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 5;
#[cfg(feature = "sim-timing")]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60 / 10;

/// Heartbeat period: 3 hours of on-chain time (one window's length).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const HEARTBEAT_PERIOD_SECS: i64 = 3 * 60 * 60;
// Test builds: 8 s, so a payout day (8 periods, step 4c-ii-a) is ~1 minute.
#[cfg(feature = "test-timing")]
pub const HEARTBEAT_PERIOD_SECS: i64 = 8;
#[cfg(feature = "sim-timing")]
pub const HEARTBEAT_PERIOD_SECS: i64 = 3 * 60 * 60 / 10;

/// Uptime is measured over the last 56 periods (7 days).
pub const UPTIME_PERIODS: u32 = 56;

/// tao-mining's program ID. Only tao-mining, signing as its `slasher` PDA after
/// verifying on-chain evidence, may slash a keeper. Held as a constant rather than a
/// crate dependency, since tao-mining depends on this crate.
pub const TAO_MINING_ID: Pubkey = pubkey!("6pj1z6JmSLa4zFujiv532MgEAd9vc8KWRCoDviA3BQWK");
pub const SLASHER_SEED: &[u8] = b"slasher";
/// Slashed SOL can only go to tao-treasury's pending SOL (protocol-owned liquidity,
/// paired into the pools - step 4c-i-a). Also a constant, for the same reason.
pub const TAO_TREASURY_ID: Pubkey = pubkey!("C5iYBAyKZpgoMdVpnkFV7cRZK28EoAeHBf4zH4VS6cYD");
pub const PENDING_SOL_SEED: &[u8] = b"pending_sol";

pub const REGISTRY_SEED: &[u8] = b"registry";
pub const OPERATOR_SEED: &[u8] = b"operator";
pub const KEEPER_LIST_SEED: &[u8] = b"keeper_list";

// ---------------------------------------------------------------------------------
// KeeperList raw layout. The Anchor header (discriminator + count + bump) is followed
// by `count` 32-byte keeper pubkeys starting at LIST_ENTRIES_OFFSET. Entries are read
// and written as raw bytes, never deserialized as a Vec - 1,000 keys would blow the
// 32KB program heap.
// ---------------------------------------------------------------------------------
pub const LIST_ENTRIES_OFFSET: usize = 16;

pub fn keeper_list_len_for(count: u32) -> usize {
    LIST_ENTRIES_OFFSET + 32 * count as usize
}

/// The keeper pubkey at `index` in a KeeperList account's data.
pub fn keeper_list_entry(data: &[u8], index: u32) -> Option<Pubkey> {
    let start = LIST_ENTRIES_OFFSET + 32 * index as usize;
    let bytes: [u8; 32] = data.get(start..start + 32)?.try_into().ok()?;
    Some(Pubkey::new_from_array(bytes))
}

fn write_list_entry(data: &mut [u8], index: u32, key: &Pubkey) -> Result<()> {
    let start = LIST_ENTRIES_OFFSET + 32 * index as usize;
    data.get_mut(start..start + 32)
        .ok_or(KeeperError::Overflow)?
        .copy_from_slice(key.as_ref());
    Ok(())
}

// ---------------------------------------------------------------------------------
// Heartbeats & uptime (pure functions, unit-tested below).
// ---------------------------------------------------------------------------------

/// The 3-hour period `unix_timestamp` falls in.
pub fn period_of(unix_timestamp: i64) -> i64 {
    unix_timestamp.div_euclid(HEARTBEAT_PERIOD_SECS)
}

/// Records a heartbeat in `period` into a presence bitmap (bit 0 = the most recent
/// recorded period, bit k = k periods before it). Idempotent within a period.
pub fn record_presence(bits: u64, last_period: i64, period: i64) -> (u64, i64) {
    if period <= last_period {
        return (bits | 1, last_period); // same period again (or clock oddity): no change
    }
    let shift = period - last_period;
    let shifted = if shift >= 64 { 0 } else { bits << shift };
    (shifted | 1, period)
}

/// Uptime in basis points (10,000 = 100%) at `now_period`: heartbeats in the last
/// 56 periods, over the number of those periods since registration.
pub fn uptime_bps(bits: u64, last_period: i64, registered_period: i64, now_period: i64) -> u32 {
    let window = i64::from(UPTIME_PERIODS)
        .min(now_period - registered_period + 1)
        .max(1);
    // Bitmap as of now: shift out periods that passed without a heartbeat.
    let age = now_period - last_period;
    let current = if (0..64).contains(&age) { bits << age } else { 0 };
    let mask = if window >= 64 { u64::MAX } else { (1u64 << window) - 1 };
    let present = (current & mask).count_ones();
    (u64::from(present) * 10_000 / window as u64) as u32
}

#[program]
pub mod tao_keeper {
    use super::*;

    /// Creates the keeper registry and the (empty) keeper list. Once, by anyone.
    pub fn initialize_registry(ctx: Context<InitializeRegistry>) -> Result<()> {
        let registry = &mut ctx.accounts.registry;
        registry.active_count = 0;
        registry.total_staked_lamports = 0;
        registry.required_stake_lamports = KEEPER_STAKE_FLOOR_LAMPORTS;
        registry.bump = ctx.bumps.registry;
        let list = &mut ctx.accounts.keeper_list;
        list.count = 0;
        list.bump = ctx.bumps.keeper_list;
        Ok(())
    }

    /// Registers the signer as a keeper, staking `stake_lamports` (>= 0.5 SOL), and
    /// adds it to the keeper list (the signer pays the list's extra 32 bytes of rent).
    /// `withdraw_authority` is the operator's cold key (decision JJJJJ): only it can
    /// start an unstake, withdraw the stake, receive daily pay, or name a new cold key.
    /// It must differ from the signing key.
    pub fn register(ctx: Context<Register>, stake_lamports: u64, withdraw_authority: Pubkey) -> Result<()> {
        require!(
            withdraw_authority != Pubkey::default() && withdraw_authority != ctx.accounts.authority.key(),
            KeeperError::WithdrawAuthorityMustDiffer
        );
        require!(
            stake_lamports >= KEEPER_STAKE_FLOOR_LAMPORTS,
            KeeperError::StakeBelowFloor
        );
        // The current requirement (floor, or more as protocol assets grow - 4c-ii-b).
        require!(
            stake_lamports >= ctx.accounts.registry.required_stake_lamports,
            KeeperError::StakeBelowRequirement
        );
        let count = ctx.accounts.keeper_list.count;
        require!(count < MAX_LISTED_KEEPERS, KeeperError::KeeperListFull);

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

        // Grow the list by one entry and append this keeper.
        let list_info = ctx.accounts.keeper_list.to_account_info();
        let new_len = keeper_list_len_for(count + 1);
        if new_len > list_info.data_len() {
            let needed = Rent::get()?
                .minimum_balance(new_len)
                .saturating_sub(list_info.lamports());
            if needed > 0 {
                system_program::transfer(
                    CpiContext::new(
                        ctx.accounts.system_program.to_account_info(),
                        system_program::Transfer {
                            from: ctx.accounts.authority.to_account_info(),
                            to: list_info.clone(),
                        },
                    ),
                    needed,
                )?;
            }
            list_info.resize(new_len)?;
        }
        write_list_entry(&mut list_info.try_borrow_mut_data()?, count, &ctx.accounts.authority.key())?;
        ctx.accounts.keeper_list.count = count + 1;

        let now = Clock::get()?.unix_timestamp;
        let operator = &mut ctx.accounts.operator;
        operator.authority = ctx.accounts.authority.key();
        operator.withdraw_authority = withdraw_authority;
        operator.stake_lamports = stake_lamports;
        operator.status = KeeperStatus::Active;
        operator.registered_at = now;
        operator.unstake_unlocks_at = 0;
        operator.list_index = count;
        operator.registered_period = period_of(now);
        operator.presence_bits = 0;
        operator.underfunded_since = 0;
        operator.last_heartbeat_period = period_of(now);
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

    /// Adds more stake to an active keeper. Anyone may fund it (J3).
    pub fn add_stake(ctx: Context<AddStake>, lamports: u64) -> Result<()> {
        require!(
            ctx.accounts.operator.status == KeeperStatus::Active,
            KeeperError::NotActive
        );
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.funder.to_account_info(),
                    to: ctx.accounts.operator.to_account_info(),
                },
            ),
            lamports,
        )?;
        let required = ctx.accounts.registry.required_stake_lamports;
        let operator = &mut ctx.accounts.operator;
        operator.stake_lamports = operator.stake_lamports.checked_add(lamports).ok_or(KeeperError::Overflow)?;
        if operator.stake_lamports >= required {
            operator.underfunded_since = 0; // topped up: grace mark cleared
        }
        let registry = &mut ctx.accounts.registry;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_add(lamports)
            .ok_or(KeeperError::Overflow)?;
        Ok(())
    }

    /// Step 4c-ii-b: sets the stake requirement, between the floor and the cap. Only
    /// tao-treasury's authority PDA can sign this (its permissionless crank computes
    /// the requirement from protocol assets and Pyth's averaged SOL price).
    pub fn set_required_stake(ctx: Context<SetRequiredStake>, lamports: u64) -> Result<()> {
        let r = lamports.clamp(KEEPER_STAKE_FLOOR_LAMPORTS, KEEPER_STAKE_CAP_LAMPORTS);
        ctx.accounts.registry.required_stake_lamports = r;
        msg!("Keeper stake requirement: {} lamports", r);
        Ok(())
    }

    /// Permissionless crank (decision PPP): marks an active keeper whose stake is
    /// below the requirement - its 14-day grace starts now - or clears the mark once
    /// it's back above. After the grace it earns no fee pay until topped up; it is
    /// never slashed for this.
    pub fn check_stake(ctx: Context<CheckStake>) -> Result<()> {
        let required = ctx.accounts.registry.required_stake_lamports;
        let now = Clock::get()?.unix_timestamp;
        let operator = &mut ctx.accounts.operator;
        if operator.stake_lamports >= required {
            operator.underfunded_since = 0;
        } else if operator.underfunded_since == 0 {
            operator.underfunded_since = now;
            msg!("Keeper {} below the stake requirement; grace until {}", operator.authority, now + STAKE_GRACE_SECS);
        }
        Ok(())
    }

    /// Records the keeper's presence for the current 3-hour period.
    pub fn heartbeat(ctx: Context<Heartbeat>) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        require!(operator.status == KeeperStatus::Active, KeeperError::NotActive);
        let period = period_of(Clock::get()?.unix_timestamp);
        let (bits, last) =
            record_presence(operator.presence_bits, operator.last_heartbeat_period, period);
        operator.presence_bits = bits;
        operator.last_heartbeat_period = last;
        Ok(())
    }

    /// Names a new cold key (decision JJJJJ, J1). Only the current cold key can do
    /// this; the new one must differ from the signing key.
    pub fn set_withdraw_authority(ctx: Context<SetWithdrawAuthority>, new_withdraw_authority: Pubkey) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        require!(
            new_withdraw_authority != Pubkey::default() && new_withdraw_authority != operator.authority,
            KeeperError::WithdrawAuthorityMustDiffer
        );
        operator.withdraw_authority = new_withdraw_authority;
        msg!("Keeper {} cold key is now {}", operator.authority, new_withdraw_authority);
        Ok(())
    }

    /// Takes the keeper off duty immediately, removes it from the keeper list, and
    /// starts the 7-day cooldown. Signed by the cold key (J2), so a stolen signing
    /// key can't knock the keeper off duty. If it isn't the list's last entry, the last entry
    /// moves into its slot: pass that keeper's KeeperOperator as `moved_operator`.
    pub fn begin_unstake(ctx: Context<BeginUnstake>) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        require!(operator.status == KeeperStatus::Active, KeeperError::NotActive);

        let list = &mut ctx.accounts.keeper_list;
        let last = list.count.checked_sub(1).ok_or(KeeperError::Overflow)?;
        let removed = operator.list_index;
        if removed != last {
            let moved = ctx
                .accounts
                .moved_operator
                .as_mut()
                .ok_or(KeeperError::MovedOperatorRequired)?;
            let list_info = list.to_account_info();
            let mut data = list_info.try_borrow_mut_data()?;
            let last_key = keeper_list_entry(&data, last).ok_or(KeeperError::Overflow)?;
            require_keys_eq!(moved.authority, last_key, KeeperError::MovedOperatorMismatch);
            require_eq!(moved.list_index, last, KeeperError::MovedOperatorMismatch);
            write_list_entry(&mut data, removed, &last_key)?;
            moved.list_index = removed;
        }
        list.count = last;

        operator.status = KeeperStatus::Unstaking;
        operator.list_index = u32::MAX;
        operator.unstake_unlocks_at = Clock::get()?
            .unix_timestamp
            .checked_add(UNSTAKE_COOLDOWN_SECS)
            .ok_or(KeeperError::Overflow)?;
        let registry = &mut ctx.accounts.registry;
        registry.active_count = registry.active_count.checked_sub(1).ok_or(KeeperError::Overflow)?;
        msg!("Keeper {} unstaking; withdrawable at {}", operator.authority, operator.unstake_unlocks_at);
        Ok(())
    }

    /// Slashes a keeper's entire stake (ARCHITECTURE.md §1.9 decision G) - callable only
    /// by tao-mining, after it has verified on-chain proof of double-reporting. The
    /// stake goes to tao-treasury's pending SOL; the keeper is removed from duty
    /// for good (status Slashed: it can never act or withdraw again).
    pub fn slash(ctx: Context<Slash>) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        require!(operator.status != KeeperStatus::Slashed, KeeperError::AlreadySlashed);

        if operator.status == KeeperStatus::Active {
            // Remove from the keeper list, exactly as begin_unstake does.
            let list = &mut ctx.accounts.keeper_list;
            let last = list.count.checked_sub(1).ok_or(KeeperError::Overflow)?;
            let removed = operator.list_index;
            if removed != last {
                let moved = ctx
                    .accounts
                    .moved_operator
                    .as_mut()
                    .ok_or(KeeperError::MovedOperatorRequired)?;
                let list_info = list.to_account_info();
                let mut data = list_info.try_borrow_mut_data()?;
                let last_key = keeper_list_entry(&data, last).ok_or(KeeperError::Overflow)?;
                require_keys_eq!(moved.authority, last_key, KeeperError::MovedOperatorMismatch);
                require_eq!(moved.list_index, last, KeeperError::MovedOperatorMismatch);
                write_list_entry(&mut data, removed, &last_key)?;
                moved.list_index = removed;
            }
            list.count = last;
            let registry = &mut ctx.accounts.registry;
            registry.active_count = registry.active_count.checked_sub(1).ok_or(KeeperError::Overflow)?;
        }

        let stake = operator.stake_lamports;
        operator.sub_lamports(stake)?;
        ctx.accounts.pending_sol.add_lamports(stake)?;
        let registry = &mut ctx.accounts.registry;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_sub(stake)
            .ok_or(KeeperError::Overflow)?;

        operator.stake_lamports = 0;
        operator.status = KeeperStatus::Slashed;
        operator.list_index = u32::MAX;
        msg!("Keeper {} slashed: {} lamports to the treasury's pending SOL", operator.authority, stake);
        Ok(())
    }

    /// After the cooldown: closes the KeeperOperator account, returning the stake (and
    /// its rent) to the keeper's cold key (J3).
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
    /// Current stake requirement: the floor, or more as protocol assets grow (set by
    /// tao-treasury, step 4c-ii-b), never above the cap.
    pub required_stake_lamports: u64,
    pub bump: u8,
}

/// Header of the keeper list; the entries follow as raw bytes (see LIST_ENTRIES_OFFSET).
/// PDA at seeds = [b"keeper_list"]. Holds exactly the Active keepers.
#[account]
#[derive(InitSpace)]
pub struct KeeperList {
    pub count: u32,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum KeeperStatus {
    Active,
    Unstaking,
    /// Proven to have double-reported; stake taken, permanently barred.
    Slashed,
}

/// One keeper. PDA at seeds = [b"operator", authority]. Holds the keeper's stake as
/// lamports on top of its rent.
#[account]
#[derive(InitSpace)]
pub struct KeeperOperator {
    /// The keeper's signing key (the "hot" key its daemon holds).
    pub authority: Pubkey,
    /// The keeper's cold key (decision JJJJJ): unstakes, withdraws, receives pay.
    pub withdraw_authority: Pubkey,
    pub stake_lamports: u64,
    pub status: KeeperStatus,
    pub registered_at: i64,
    /// When the stake can be withdrawn (0 unless unstaking).
    pub unstake_unlocks_at: i64,
    /// Position in the KeeperList (u32::MAX once unstaking).
    pub list_index: u32,
    /// Heartbeat period of registration, and presence bitmap (bit 0 = the period
    /// `last_heartbeat_period`, bit k = k periods earlier).
    pub registered_period: i64,
    pub presence_bits: u64,
    pub last_heartbeat_period: i64,
    /// When the stake was first found below the requirement (0 = it isn't). After
    /// STAKE_GRACE_SECS, no fee pay until topped up (step 4c-ii-b).
    pub underfunded_since: i64,
    pub bump: u8,
}

impl KeeperOperator {
    /// Whether the stake grace period has run out as of `at` (decision PPP).
    pub fn grace_expired(&self, at: i64) -> bool {
        self.underfunded_since > 0 && at >= self.underfunded_since.saturating_add(STAKE_GRACE_SECS)
    }

    /// Whether this operator may act as a keeper right now.
    pub fn is_active(&self) -> bool {
        self.status == KeeperStatus::Active && self.stake_lamports >= KEEPER_STAKE_FLOOR_LAMPORTS
    }

    /// Uptime (basis points) over the last 7 days of heartbeat periods.
    pub fn uptime_bps(&self, now: i64) -> u32 {
        uptime_bps(
            self.presence_bits,
            self.last_heartbeat_period,
            self.registered_period,
            period_of(now),
        )
    }
}

#[derive(Accounts)]
pub struct InitializeRegistry<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + KeeperRegistry::INIT_SPACE, seeds = [REGISTRY_SEED], bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(init, payer = payer, space = LIST_ENTRIES_OFFSET, seeds = [KEEPER_LIST_SEED], bump)]
    pub keeper_list: Account<'info, KeeperList>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Register<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(mut, seeds = [KEEPER_LIST_SEED], bump = keeper_list.bump)]
    pub keeper_list: Account<'info, KeeperList>,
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
pub struct AddStake<'info> {
    /// Whoever funds the extra stake - anyone (J3).
    #[account(mut)]
    pub funder: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(mut, seeds = [OPERATOR_SEED, operator.authority.as_ref()], bump = operator.bump)]
    pub operator: Account<'info, KeeperOperator>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetWithdrawAuthority<'info> {
    pub withdraw_authority: Signer<'info>,
    #[account(
        mut,
        seeds = [OPERATOR_SEED, operator.authority.as_ref()],
        bump = operator.bump,
        has_one = withdraw_authority,
    )]
    pub operator: Account<'info, KeeperOperator>,
}

#[derive(Accounts)]
pub struct Heartbeat<'info> {
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [OPERATOR_SEED, authority.key().as_ref()],
        bump = operator.bump,
        has_one = authority,
    )]
    pub operator: Account<'info, KeeperOperator>,
}

#[derive(Accounts)]
pub struct BeginUnstake<'info> {
    /// The keeper's cold key (J2).
    pub withdraw_authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(mut, seeds = [KEEPER_LIST_SEED], bump = keeper_list.bump)]
    pub keeper_list: Account<'info, KeeperList>,
    #[account(
        mut,
        seeds = [OPERATOR_SEED, operator.authority.as_ref()],
        bump = operator.bump,
        has_one = withdraw_authority,
    )]
    pub operator: Account<'info, KeeperOperator>,
    /// The keeper currently last in the list, which moves into the unstaking keeper's
    /// slot. Not needed if the unstaking keeper is itself last.
    #[account(mut)]
    pub moved_operator: Option<Account<'info, KeeperOperator>>,
}

#[derive(Accounts)]
pub struct Slash<'info> {
    /// tao-mining's slasher PDA: proves the call comes from tao-mining's evidence check.
    #[account(seeds = [SLASHER_SEED], bump, seeds::program = TAO_MINING_ID)]
    pub slasher: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(mut, seeds = [KEEPER_LIST_SEED], bump = keeper_list.bump)]
    pub keeper_list: Account<'info, KeeperList>,
    /// The keeper being slashed.
    #[account(mut)]
    pub operator: Account<'info, KeeperOperator>,
    /// The keeper currently last in the list (see begin_unstake). Not needed if the
    /// slashed keeper is last, or already unstaking.
    #[account(mut)]
    pub moved_operator: Option<Account<'info, KeeperOperator>>,
    /// CHECK: tao-treasury's pending SOL (a plain system account PDA); receives the stake.
    #[account(mut, seeds = [PENDING_SOL_SEED], bump, seeds::program = TAO_TREASURY_ID)]
    pub pending_sol: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    /// The keeper's cold key (J3): signs, and receives the stake and rent.
    #[account(mut)]
    pub withdraw_authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(
        mut,
        close = withdraw_authority,
        seeds = [OPERATOR_SEED, operator.authority.as_ref()],
        bump = operator.bump,
        has_one = withdraw_authority,
    )]
    pub operator: Account<'info, KeeperOperator>,
}

#[derive(Accounts)]
pub struct SetRequiredStake<'info> {
    /// tao-treasury's authority PDA - nobody else can produce this signature.
    #[account(seeds = [TREASURY_AUTHORITY_SEED], bump, seeds::program = TAO_TREASURY_ID)]
    pub treasury_authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
}

#[derive(Accounts)]
pub struct CheckStake<'info> {
    #[account(seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, KeeperRegistry>,
    #[account(mut, seeds = [OPERATOR_SEED, operator.authority.as_ref()], bump = operator.bump)]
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
    #[msg("Stake is below the current requirement.")]
    StakeBelowRequirement,
    #[msg("The keeper list is full (1,000 keepers).")]
    KeeperListFull,
    #[msg("Pass the KeeperOperator of the keeper currently last in the list.")]
    MovedOperatorRequired,
    #[msg("moved_operator is not the keeper currently last in the list.")]
    MovedOperatorMismatch,
    #[msg("This keeper has already been slashed.")]
    AlreadySlashed,
    #[msg("The cold (withdraw) key must be set and must differ from the signing key.")]
    WithdrawAuthorityMustDiffer,
}

#[cfg(all(test, not(any(feature = "test-timing", feature = "sim-timing"))))]
mod tests {
    use super::*;

    const P: i64 = 1_000; // an arbitrary period number

    #[test]
    fn stake_grace_lasts_14_days() {
        let mut op = KeeperOperator {
            authority: Pubkey::default(),
            withdraw_authority: Pubkey::default(),
            stake_lamports: KEEPER_STAKE_FLOOR_LAMPORTS,
            status: KeeperStatus::Active,
            registered_at: 0,
            unstake_unlocks_at: 0,
            list_index: 0,
            registered_period: 0,
            presence_bits: 0,
            last_heartbeat_period: 0,
            underfunded_since: 0,
            bump: 0,
        };
        assert!(!op.grace_expired(i64::MAX / 2), "never marked: no grace to expire");
        op.underfunded_since = 1_000_000;
        assert_eq!(STAKE_GRACE_SECS, 14 * 24 * 60 * 60);
        assert!(!op.grace_expired(1_000_000 + STAKE_GRACE_SECS - 1));
        assert!(op.grace_expired(1_000_000 + STAKE_GRACE_SECS));
        assert!(KEEPER_STAKE_CAP_LAMPORTS == 2_500_000_000 && KEEPER_STAKE_FLOOR_LAMPORTS == 500_000_000);
    }

    #[test]
    fn heartbeat_bitmap_shifts_by_elapsed_periods() {
        let (b, l) = record_presence(0, P, P);
        assert_eq!((b, l), (1, P));
        let (b, l) = record_presence(b, l, P); // same period again: idempotent
        assert_eq!((b, l), (1, P));
        let (b, l) = record_presence(b, l, P + 2); // skipped P+1
        assert_eq!((b, l), (0b101, P + 2));
        let (b, _) = record_presence(b, l, P + 100); // long gap clears history
        assert_eq!(b, 1);
    }

    #[test]
    fn uptime_counts_only_periods_since_registration() {
        // Registered at P, heartbeat every period through P+9: 10/10 = 100%.
        let mut bits = 0;
        let mut last = P;
        for p in P..P + 10 {
            (bits, last) = record_presence(bits, last, p);
        }
        assert_eq!(uptime_bps(bits, last, P, P + 9), 10_000);
        // Registered at P, heartbeats only at P and P+1, now P+3: 2 of 4 = 50%.
        let (b, l) = record_presence(0, P, P);
        let (b, l) = record_presence(b, l, P + 1);
        assert_eq!(uptime_bps(b, l, P, P + 3), 5_000);
    }

    #[test]
    fn uptime_window_is_the_last_56_periods() {
        // Present every period for 100 periods, then silent for 6: 50 of 56.
        let mut bits = 0;
        let mut last = P;
        for p in P..P + 100 {
            (bits, last) = record_presence(bits, last, p);
        }
        let now = P + 105;
        assert_eq!(uptime_bps(bits, last, P, now), 50 * 10_000 / 56);
        // Silent for 60+ periods: 0%.
        assert_eq!(uptime_bps(bits, last, P, P + 200), 0);
    }

    #[test]
    fn ninety_percent_threshold() {
        // 51 of 56 periods present = 91.07% (eligible); 50 of 56 = 89.28% (not).
        let mut bits = 0;
        let mut last = P;
        for p in P..P + 56 {
            if p < P + 51 {
                (bits, last) = record_presence(bits, last, p);
            }
        }
        assert!(uptime_bps(bits, last, P - 100, P + 55) >= KEEPER_UPTIME_THRESHOLD_BPS);
        let mut bits = 0;
        let mut last = P;
        for p in P..P + 50 {
            (bits, last) = record_presence(bits, last, p);
        }
        assert!(uptime_bps(bits, last, P - 100, P + 55) < KEEPER_UPTIME_THRESHOLD_BPS);
    }

    #[test]
    fn list_layout() {
        let mut data = vec![0u8; keeper_list_len_for(3)];
        let k = Pubkey::new_unique();
        write_list_entry(&mut data, 2, &k).unwrap();
        assert_eq!(keeper_list_entry(&data, 2), Some(k));
        assert_eq!(keeper_list_entry(&data, 3), None);
    }
}

#[cfg(all(test, feature = "sim-timing"))]
mod sim_timing_values {
    use super::*;
    #[test]
    fn durations_are_production_over_ten() {
        assert_eq!(HEARTBEAT_PERIOD_SECS, 3 * 3600 / 10);
        assert_eq!(UNSTAKE_COOLDOWN_SECS, 7 * 86_400 / 10);
        assert_eq!(STAKE_GRACE_SECS, 14 * 86_400 / 10);
        assert_eq!(UPTIME_PERIODS, 56); // periods, not time
    }
}
