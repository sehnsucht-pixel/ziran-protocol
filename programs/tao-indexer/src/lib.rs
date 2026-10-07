//! tao-indexer - the indexer registry (ARCHITECTURE.md §1.9, build order step 3).
//!
//! Indexers are the data layer: they watch the chain continuously (not rotated),
//! feed keepers the mining facts they observe, and serve protocol history/APIs for
//! UIs. On-chain they only stake, send heartbeats (one per 3-hour period; uptime =
//! share of the last 56 periods, 95% needed for fee eligibility) and earn fee rewards
//! (step 4) - keepers remain the only ones who submit facts (dev, 2026-09-22).
//!
//! Stake (>= 1.0 SOL floor) is held in the indexer's own IndexerOperator account, owned by
//! this program. Unstaking takes it off duty immediately; the stake can be withdrawn
//! 7 days later. Genesis requires at least one Active indexer (tao-mining checks).

use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("EZoyP6pCsYt44YPXS9Hh5CG4wYk1gLqLTxsTQtQ1AM6a");

/// Minimum indexer stake: 1.0 SOL (ARCHITECTURE.md §1.9).
pub const INDEXER_STAKE_FLOOR_LAMPORTS: u64 = 1_000_000_000;

/// Stake cap: the variable requirement never exceeds 5.0 SOL (ARCHITECTURE.md
/// §1.9; the requirement itself is pushed by tao-treasury, step 4c-ii-b).
pub const INDEXER_STAKE_CAP_LAMPORTS: u64 = 5_000_000_000;

/// Grace period for an operator whose stake falls below the requirement: 14 days,
/// then no fee pay until topped up (never slashed - decision LLL/PPP).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const STAKE_GRACE_SECS: i64 = 14 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const STAKE_GRACE_SECS: i64 = 10;
#[cfg(feature = "sim-timing")]
pub const STAKE_GRACE_SECS: i64 = 14 * 24 * 60 * 60 / 10;

/// tao-treasury's program ID and authority seed: only its authority PDA may set the
/// stake requirement (step 4c-ii-b). A constant, since tao-treasury depends on this crate.
pub const TAO_TREASURY_ID: Pubkey = pubkey!("C5iYBAyKZpgoMdVpnkFV7cRZK28EoAeHBf4zH4VS6cYD");
pub const TREASURY_AUTHORITY_SEED: &[u8] = b"authority";

/// Unstake cooldown: 7 days (56 windows).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 5;
#[cfg(feature = "sim-timing")]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60 / 10;

/// Uptime needed for fee-reward eligibility at launch: 95%. Governable 90-99%: the
/// live value is tao-treasury's `indexer_uptime_bps`, which its roll call uses
/// (step 4d-i-b).
pub const INDEXER_UPTIME_THRESHOLD_BPS: u32 = 9_500;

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

pub const REGISTRY_SEED: &[u8] = b"registry";
pub const OPERATOR_SEED: &[u8] = b"operator";

// Heartbeats & uptime - identical to tao-keeper's (unit-tested there and below).
/// The 3-hour period `unix_timestamp` falls in.
/// The longest address an indexer can record (decision 14A).
pub const MAX_ENDPOINT_LEN: usize = 128;

/// Whether `endpoint` may be recorded: empty (none), or a plain http(s) web address
/// of at most MAX_ENDPOINT_LEN printable ASCII characters with something after the
/// scheme. The chain can't check that anything answers there - keepers find that out.
pub fn endpoint_is_valid(endpoint: &str) -> bool {
    if endpoint.is_empty() {
        return true;
    }
    let rest = endpoint.strip_prefix("https://").or_else(|| endpoint.strip_prefix("http://"));
    endpoint.len() <= MAX_ENDPOINT_LEN
        && endpoint.bytes().all(|b| b.is_ascii_graphic())
        && rest.is_some_and(|r| !r.is_empty() && !r.starts_with('/'))
}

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
pub mod tao_indexer {
    use super::*;

    /// Creates the indexer registry. Once, by anyone.
    pub fn initialize_registry(ctx: Context<InitializeRegistry>) -> Result<()> {
        let registry = &mut ctx.accounts.registry;
        registry.active_count = 0;
        registry.total_staked_lamports = 0;
        registry.required_stake_lamports = INDEXER_STAKE_FLOOR_LAMPORTS;
        registry.bump = ctx.bumps.registry;
        Ok(())
    }

    /// Registers the signer as an indexer, staking `stake_lamports` (>= 1.0 SOL).
    /// `withdraw_authority` is the operator's cold key (decision JJJJJ): only it can
    /// start an unstake, withdraw the stake, receive daily pay, or name a new cold key.
    /// It must differ from the signing key.
    pub fn register(ctx: Context<Register>, stake_lamports: u64, withdraw_authority: Pubkey) -> Result<()> {
        require!(
            withdraw_authority != Pubkey::default() && withdraw_authority != ctx.accounts.authority.key(),
            IndexerError::WithdrawAuthorityMustDiffer
        );
        require!(
            stake_lamports >= INDEXER_STAKE_FLOOR_LAMPORTS,
            IndexerError::StakeBelowFloor
        );
        // The current requirement (floor, or more as protocol assets grow - 4c-ii-b).
        require!(
            stake_lamports >= ctx.accounts.registry.required_stake_lamports,
            IndexerError::StakeBelowRequirement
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

        let now = Clock::get()?.unix_timestamp;
        let operator = &mut ctx.accounts.operator;
        operator.authority = ctx.accounts.authority.key();
        operator.withdraw_authority = withdraw_authority;
        operator.stake_lamports = stake_lamports;
        operator.status = IndexerStatus::Active;
        operator.registered_at = now;
        operator.unstake_unlocks_at = 0;
        operator.registered_period = period_of(now);
        operator.presence_bits = 0;
        operator.underfunded_since = 0;
        operator.last_heartbeat_period = period_of(now);
        operator.bump = ctx.bumps.operator;
        operator.endpoint = String::new();

        let registry = &mut ctx.accounts.registry;
        registry.active_count = registry.active_count.checked_add(1).ok_or(IndexerError::Overflow)?;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_add(stake_lamports)
            .ok_or(IndexerError::Overflow)?;
        msg!("Indexer {} registered with {} lamports", operator.authority, stake_lamports);
        Ok(())
    }

    /// Adds more stake to an active indexer. Anyone may fund it (J3).
    pub fn add_stake(ctx: Context<AddStake>, lamports: u64) -> Result<()> {
        require!(
            ctx.accounts.operator.status == IndexerStatus::Active,
            IndexerError::NotActive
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
        operator.stake_lamports = operator.stake_lamports.checked_add(lamports).ok_or(IndexerError::Overflow)?;
        if operator.stake_lamports >= required {
            operator.underfunded_since = 0; // topped up: grace mark cleared
        }
        let registry = &mut ctx.accounts.registry;
        registry.total_staked_lamports = registry
            .total_staked_lamports
            .checked_add(lamports)
            .ok_or(IndexerError::Overflow)?;
        Ok(())
    }

    /// Step 4c-ii-b: sets the stake requirement, between the floor and the cap. Only
    /// tao-treasury's authority PDA can sign this (its permissionless crank computes
    /// the requirement from protocol assets and Pyth's averaged SOL price).
    pub fn set_required_stake(ctx: Context<SetRequiredStake>, lamports: u64) -> Result<()> {
        let r = lamports.clamp(INDEXER_STAKE_FLOOR_LAMPORTS, INDEXER_STAKE_CAP_LAMPORTS);
        ctx.accounts.registry.required_stake_lamports = r;
        msg!("Indexer stake requirement: {} lamports", r);
        Ok(())
    }

    /// Permissionless crank (decision PPP): marks an active indexer whose stake is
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
            msg!("Indexer {} below the stake requirement; grace until {}", operator.authority, now + STAKE_GRACE_SECS);
        }
        Ok(())
    }

    /// Records the indexer's presence for the current 3-hour period.
    pub fn heartbeat(ctx: Context<Heartbeat>) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        require!(operator.status == IndexerStatus::Active, IndexerError::NotActive);
        let period = period_of(Clock::get()?.unix_timestamp);
        let (bits, last) =
            record_presence(operator.presence_bits, operator.last_heartbeat_period, period);
        operator.presence_bits = bits;
        operator.last_heartbeat_period = last;
        Ok(())
    }

    /// Records where keepers can read this indexer's reports (decisions 13A, 14A, 14B):
    /// one web address, at most MAX_ENDPOINT_LEN characters, kept in the indexer's own
    /// record so keepers find every indexer on the chain itself - no site keeps a list.
    /// Signed by the indexer's signing key, so its daemon keeps the address current.
    /// An empty address takes the indexer off the keepers' reading list.
    pub fn set_endpoint(ctx: Context<Heartbeat>, endpoint: String) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        require!(operator.status == IndexerStatus::Active, IndexerError::NotActive);
        require!(endpoint_is_valid(&endpoint), IndexerError::BadEndpoint);
        operator.endpoint = endpoint;
        msg!("Indexer {} is read at \"{}\"", operator.authority, operator.endpoint);
        Ok(())
    }

    /// Names a new cold key (decision JJJJJ, J1). Only the current cold key can do
    /// this; the new one must differ from the signing key.
    pub fn set_withdraw_authority(ctx: Context<SetWithdrawAuthority>, new_withdraw_authority: Pubkey) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        require!(
            new_withdraw_authority != Pubkey::default() && new_withdraw_authority != operator.authority,
            IndexerError::WithdrawAuthorityMustDiffer
        );
        operator.withdraw_authority = new_withdraw_authority;
        msg!("Indexer {} cold key is now {}", operator.authority, new_withdraw_authority);
        Ok(())
    }

    /// Takes the indexer off duty immediately and starts the 7-day cooldown. Signed
    /// by the cold key (J2).
    pub fn begin_unstake(ctx: Context<BeginUnstake>) -> Result<()> {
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
    /// rent) to the indexer's cold key (J3).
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
    /// Current stake requirement: the floor, or more as protocol assets grow (set by
    /// tao-treasury, step 4c-ii-b), never above the cap.
    pub required_stake_lamports: u64,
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
    /// The indexer's signing key (the "hot" key its daemon holds).
    pub authority: Pubkey,
    /// The indexer's cold key (decision JJJJJ): unstakes, withdraws, receives pay.
    pub withdraw_authority: Pubkey,
    pub stake_lamports: u64,
    pub status: IndexerStatus,
    pub registered_at: i64,
    /// When the stake can be withdrawn (0 unless unstaking).
    pub unstake_unlocks_at: i64,
    /// Heartbeat period of registration, and presence bitmap (bit 0 = the period
    /// `last_heartbeat_period`, bit k = k periods earlier).
    pub registered_period: i64,
    pub presence_bits: u64,
    pub last_heartbeat_period: i64,
    /// When the stake was first found below the requirement (0 = it isn't). After
    /// STAKE_GRACE_SECS, no fee pay until topped up (step 4c-ii-b).
    pub underfunded_since: i64,
    pub bump: u8,
    /// Where keepers read this indexer's reports (decision 14A): a web address, or
    /// empty if none has been recorded yet. Set by `set_endpoint`.
    #[max_len(MAX_ENDPOINT_LEN)]
    pub endpoint: String,
}

impl IndexerOperator {
    /// Whether the stake grace period has run out as of `at` (decision PPP).
    pub fn grace_expired(&self, at: i64) -> bool {
        self.underfunded_since > 0 && at >= self.underfunded_since.saturating_add(STAKE_GRACE_SECS)
    }

    /// Whether this operator may act as an indexer right now.
    pub fn is_active(&self) -> bool {
        self.status == IndexerStatus::Active && self.stake_lamports >= INDEXER_STAKE_FLOOR_LAMPORTS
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
pub struct AddStake<'info> {
    /// Whoever funds the extra stake - anyone (J3).
    #[account(mut)]
    pub funder: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, IndexerRegistry>,
    #[account(mut, seeds = [OPERATOR_SEED, operator.authority.as_ref()], bump = operator.bump)]
    pub operator: Account<'info, IndexerOperator>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct BeginUnstake<'info> {
    /// The indexer's cold key (J2).
    pub withdraw_authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, IndexerRegistry>,
    #[account(
        mut,
        seeds = [OPERATOR_SEED, operator.authority.as_ref()],
        bump = operator.bump,
        has_one = withdraw_authority,
    )]
    pub operator: Account<'info, IndexerOperator>,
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
    pub operator: Account<'info, IndexerOperator>,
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
    pub operator: Account<'info, IndexerOperator>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    /// The indexer's cold key (J3): signs, and receives the stake and rent.
    #[account(mut)]
    pub withdraw_authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, IndexerRegistry>,
    #[account(
        mut,
        close = withdraw_authority,
        seeds = [OPERATOR_SEED, operator.authority.as_ref()],
        bump = operator.bump,
        has_one = withdraw_authority,
    )]
    pub operator: Account<'info, IndexerOperator>,
}

#[derive(Accounts)]
pub struct SetRequiredStake<'info> {
    /// tao-treasury's authority PDA - nobody else can produce this signature.
    #[account(seeds = [TREASURY_AUTHORITY_SEED], bump, seeds::program = TAO_TREASURY_ID)]
    pub treasury_authority: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, IndexerRegistry>,
}

#[derive(Accounts)]
pub struct CheckStake<'info> {
    #[account(seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, IndexerRegistry>,
    #[account(mut, seeds = [OPERATOR_SEED, operator.authority.as_ref()], bump = operator.bump)]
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
    #[msg("Stake is below the current requirement.")]
    StakeBelowRequirement,
    #[msg("The cold (withdraw) key must be set and must differ from the signing key.")]
    WithdrawAuthorityMustDiffer,
    #[msg("An indexer's address must be empty or start with http:// or https://, hold no spaces or control characters, and be at most 128 characters.")]
    BadEndpoint,
}

#[cfg(all(test, not(any(feature = "test-timing", feature = "sim-timing"))))]
mod tests {
    use super::*;

    /// The record's size is what the operator kit quotes a deposit for
    /// (daemons/src/operator.ts INDEXER_RECORD_BYTES): keep the two the same.
    #[test]
    fn record_size() {
        assert_eq!(8 + IndexerOperator::INIT_SPACE, 262);
    }

    #[test]
    fn endpoint_rules() {
        for ok in ["", "http://192.168.0.60:8766", "https://indexer.example.org", "http://[2001:db8::1]:8766/x"] {
            assert!(endpoint_is_valid(ok), "{ok}");
        }
        let long = format!("http://{}", "a".repeat(MAX_ENDPOINT_LEN));
        for bad in ["ftp://x", "http://", "https:///x", "http://a b", "http://a\nb", "indexer.example.org", "http://\u{e9}", long.as_str()] {
            assert!(!endpoint_is_valid(bad), "{bad}");
        }
        assert!(endpoint_is_valid(&format!("http://{}", "a".repeat(MAX_ENDPOINT_LEN - 7))));
    }

    #[test]
    fn ninety_five_percent_threshold() {
        // 54 of 56 periods = 96.4% (eligible); 53 of 56 = 94.6% (not).
        let p = 1_000;
        for (present, eligible) in [(54, true), (53, false)] {
            let mut bits = 0;
            let mut last = p;
            for q in p..p + present {
                (bits, last) = record_presence(bits, last, q);
            }
            let up = uptime_bps(bits, last, p - 100, p + 55);
            assert_eq!(up >= INDEXER_UPTIME_THRESHOLD_BPS, eligible, "{present}/56 -> {up}");
        }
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
    }
}
