//! ziran-indexer - the indexer registry (ARCHITECTURE.md §1.9, build order step 3).
//!
//! Indexers are the data layer: they watch the chain continuously (not rotated),
//! feed keepers the mining facts they observe, and serve protocol history/APIs for
//! UIs. On-chain they only stake, send heartbeats (one per 3-hour period; uptime =
//! share of the last 56 periods, 95% needed for fee eligibility) and earn fee rewards
//! (step 4) - keepers remain the only ones who submit facts (dev, 2026-09-22).
//!
//! Stake (>= 0.5 SOL floor) is held in the indexer's own IndexerOperator account, owned by
//! this program. Unstaking takes it off duty immediately; the stake can be withdrawn
//! 7 days later. Genesis requires at least one Active indexer (ziran-mining checks).

use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("BjkRYNzoRsG1sp6tiS9zSjHrQJzQTHcYBWzLDjX31xLE");

// 41B: a devnet build has production timing; a test timing on top of it would be a
// test build that looks deployable.
#[cfg(all(feature = "devnet", any(feature = "test-timing", feature = "sim-timing")))]
compile_error!("the `devnet` build has production timing: build it without `test-timing` or `sim-timing`");

/// Minimum indexer stake: 0.5 SOL. (1.0 SOL until decision 28D/31A, dev 2026-10-11: an
/// indexer can't forge a fact - keepers check every report against the chain - so its
/// stake is a bond for honest reports, and the smaller of the two.)
pub const INDEXER_STAKE_FLOOR_LAMPORTS: u64 = 500_000_000;

/// Stake cap: the variable requirement never exceeds 2.5 SOL (5.0 until 31A; ARCHITECTURE.md
/// §1.9; the requirement itself is pushed by ziran-treasury, step 4c-ii-b).
pub const INDEXER_STAKE_CAP_LAMPORTS: u64 = 2_500_000_000;

/// Grace period for an operator whose stake falls below the requirement: 14 days,
/// then no fee pay until topped up (never slashed - decision LLL/PPP).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const STAKE_GRACE_SECS: i64 = 14 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const STAKE_GRACE_SECS: i64 = 10;
#[cfg(feature = "sim-timing")]
pub const STAKE_GRACE_SECS: i64 = 14 * 24 * 60 * 60 / 10;

/// ziran-treasury's program ID and authority seed: only its authority PDA may set the
/// stake requirement (step 4c-ii-b). A constant, since ziran-treasury depends on this crate.
pub const ZIRAN_TREASURY_ID: Pubkey = pubkey!("6fSWMNx5js8J21BHLycRGEtTsazUAd7VvJn6YLXiVXWK");
pub const TREASURY_AUTHORITY_SEED: &[u8] = b"authority";
/// Where a slashed indexer's stake goes: ziran-treasury's pending SOL (protocol-owned
/// liquidity), as a slashed keeper's does (decision 15F).
pub const PENDING_SOL_SEED: &[u8] = b"pending_sol";

/// ziran-mining's program ID and the PDA it signs with. Only ziran-mining - which knows who
/// is on duty and holds the keepers' votes - may mark an indexer as reached or give it
/// a strike (decisions 13K-13M). A constant, since ziran-mining depends on this crate.
pub const ZIRAN_MINING_ID: Pubkey = pubkey!("Fve1ehBmJbPb3gYt14n7KwrFUPXv8q5oxwf5zr59ZZtE");
pub const SLASHER_SEED: &[u8] = b"slasher";

/// The most keepers whose marks are kept for one period: the largest rotation (11).
pub const MAX_MARKS: usize = 11;
/// Bad facts that cost an indexer its whole stake, and the stretch they are counted
/// over (decision 13L, dev 2026-10-06: three within 56 periods).
pub const STRIKES_TO_SLASH: u8 = 3;
pub const STRIKE_PERIODS: i64 = 56;

/// Unstake cooldown: 7 days (56 windows).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 5;
#[cfg(feature = "sim-timing")]
pub const UNSTAKE_COOLDOWN_SECS: i64 = 7 * 24 * 60 * 60 / 10;

/// Uptime needed for fee-reward eligibility at launch: 95%. Governable 90-99%: the
/// live value is ziran-treasury's `indexer_uptime_bps`, which its roll call uses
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

// Heartbeats & uptime - identical to ziran-keeper's (unit-tested there and below).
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

/// An indexer is present for a period - for pay - only if it sent its heartbeat AND
/// a majority of the keepers on duty marked that they reached it (decision 13M).
/// Lines the two bitmaps up on the later of their newest periods and keeps the
/// periods that are in both.
pub fn combine_presence(heartbeat_bits: u64, last_heartbeat: i64, reached_bits: u64, last_reached: i64) -> (u64, i64) {
    let last = last_heartbeat.max(last_reached);
    let lined_up = |bits: u64, at: i64| {
        let age = last - at;
        if (0..64).contains(&age) { bits << age } else { 0 }
    };
    (lined_up(heartbeat_bits, last_heartbeat) & lined_up(reached_bits, last_reached), last)
}

/// What a strike did (decisions 13L, 15C).
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum StrikeOutcome {
    /// This window already cost the indexer a strike: at most one per window.
    AlreadyForWindow,
    /// Recorded; the count of strikes still standing, this one included.
    Recorded(u8),
}

/// Adds a strike for a bad fact in `window`, at `period`. Strikes older than
/// STRIKE_PERIODS no longer stand. `periods`/`windows` hold the standing strikes in
/// their first `count` places.
pub fn add_strike(periods: &mut [i64; 3], windows: &mut [u64; 3], count: &mut u8, period: i64, window: u64) -> StrikeOutcome {
    let mut kept = 0usize;
    for i in 0..(*count as usize).min(3) {
        if period - periods[i] < STRIKE_PERIODS {
            periods[kept] = periods[i];
            windows[kept] = windows[i];
            kept += 1;
        }
    }
    *count = kept as u8;
    if windows[..kept].contains(&window) {
        return StrikeOutcome::AlreadyForWindow;
    }
    if kept == 3 {
        return StrikeOutcome::Recorded(3); // already at the limit (it is slashed there)
    }
    periods[kept] = period;
    windows[kept] = window;
    *count = (kept + 1) as u8;
    StrikeOutcome::Recorded(*count)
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
pub mod ziran_indexer {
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

    /// Registers the signer as an indexer, staking `stake_lamports` (>= 0.5 SOL).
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
        operator.reached_bits = 0;
        operator.last_reached_period = period_of(now);
        operator.marks_period = period_of(now);
        operator.marks = Vec::new();
        operator.strike_count = 0;
        operator.strike_periods = [0; 3];
        operator.strike_windows = [0; 3];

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
    /// ziran-treasury's authority PDA can sign this (its permissionless crank computes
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

    /// A keeper on duty reached this indexer this period (decision 13M) - callable only
    /// by ziran-mining, which has checked that `keeper` is an active keeper on duty and
    /// tells how many are (`on_duty`) and which duty group they are (`group`, 39V). Once
    /// more than half of one group have marked it in a period, the period counts as
    /// reached. An indexer that isn't active is left alone.
    pub fn mark_reached(ctx: Context<MarkReached>, keeper: Pubkey, on_duty: u8, group: u64) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        if operator.status != IndexerStatus::Active {
            return Ok(());
        }
        let period = period_of(Clock::get()?.unix_timestamp);
        let o = &mut **operator;
        note_mark(&mut o.marks, &mut o.marks_period, &mut o.marks_group, period, group, keeper);
        if operator.marks.len() * 2 > usize::from(on_duty) {
            let (bits, last) = record_presence(operator.reached_bits, operator.last_reached_period, period);
            operator.reached_bits = bits;
            operator.last_reached_period = last;
        }
        Ok(())
    }

    /// A strike for a bad fact in `window_index` (decisions 13K, 13L, 15C, 15F) -
    /// callable only by ziran-mining, after 2/3 of the keepers on duty voted a report
    /// this indexer signed false. At most one strike per window; the third strike
    /// standing within 56 periods takes the whole stake to ziran-treasury's pending SOL
    /// and bars the indexer for good (it can never be read, paid or withdrawn).
    pub fn strike(ctx: Context<Strike>, window_index: u64) -> Result<()> {
        let operator = &mut ctx.accounts.operator;
        if operator.status == IndexerStatus::Slashed {
            return Ok(());
        }
        let period = period_of(Clock::get()?.unix_timestamp);
        let (mut periods, mut windows, mut count) = (operator.strike_periods, operator.strike_windows, operator.strike_count);
        let outcome = add_strike(&mut periods, &mut windows, &mut count, period, window_index);
        operator.strike_periods = periods;
        operator.strike_windows = windows;
        operator.strike_count = count;
        match outcome {
            StrikeOutcome::AlreadyForWindow => {
                msg!("Indexer {}: window {} already cost it a strike", operator.authority, window_index);
                return Ok(());
            }
            StrikeOutcome::Recorded(n) => msg!("Indexer {}: strike {} of {} (window {})", operator.authority, n, STRIKES_TO_SLASH, window_index),
        }
        if count < STRIKES_TO_SLASH {
            return Ok(());
        }

        let registry = &mut ctx.accounts.registry;
        if operator.status == IndexerStatus::Active {
            registry.active_count = registry.active_count.checked_sub(1).ok_or(IndexerError::Overflow)?;
        }
        let stake = operator.stake_lamports;
        operator.sub_lamports(stake)?;
        ctx.accounts.pending_sol.add_lamports(stake)?;
        registry.total_staked_lamports = registry.total_staked_lamports.checked_sub(stake).ok_or(IndexerError::Overflow)?;
        operator.stake_lamports = 0;
        operator.status = IndexerStatus::Slashed;
        operator.endpoint = String::new();
        msg!("Indexer {} slashed: {} lamports to the treasury's pending SOL", operator.authority, stake);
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
    /// ziran-treasury, step 4c-ii-b), never above the cap.
    pub required_stake_lamports: u64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum IndexerStatus {
    Active,
    Unstaking,
    /// Three bad facts (13L): stake gone, barred for good.
    Slashed,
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
    /// Reached by keepers (13M): the periods in which more than half of the keepers on
    /// duty marked that they reached this indexer (bit 0 = `last_reached_period`), and
    /// the marks of the period under way.
    pub reached_bits: u64,
    pub last_reached_period: i64,
    pub marks_period: i64,
    #[max_len(MAX_MARKS)]
    pub marks: Vec<Pubkey>,
    /// Strikes for bad facts (13K, 13L): how many stand, and each one's period and window.
    pub strike_count: u8,
    pub strike_periods: [i64; 3],
    pub strike_windows: [u64; 3],
    /// Where keepers read this indexer's reports (decision 14A): a web address, or
    /// empty if none has been recorded yet. Set by `set_endpoint`.
    #[max_len(MAX_ENDPOINT_LEN)]
    pub endpoint: String,
    /// 39V: the duty group whose marks `marks` holds (ziran-mining's numbering: the window
    /// whose draw chose it, plus one; 0 before window 0's draw). A new group starts the
    /// marks over, as a new period does.
    pub marks_group: u64,
}

/// 39V: the marks so far for `period` and duty `group`, then this keeper's: a new period
/// or a new group starts them over. At most MAX_MARKS are kept.
pub fn note_mark(marks: &mut Vec<Pubkey>, marks_period: &mut i64, marks_group: &mut u64, period: i64, group: u64, keeper: Pubkey) {
    if *marks_period != period || *marks_group != group {
        *marks_period = period;
        *marks_group = group;
        marks.clear();
    }
    if !marks.contains(&keeper) && marks.len() < MAX_MARKS {
        marks.push(keeper);
    }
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

    /// The periods this indexer is present in for pay (13M): heartbeat sent and reached
    /// by a majority of the keepers on duty. Returned as (bitmap, its newest period).
    pub fn pay_presence(&self) -> (u64, i64) {
        combine_presence(self.presence_bits, self.last_heartbeat_period, self.reached_bits, self.last_reached_period)
    }

    /// Uptime for pay (basis points) over the last 7 days of periods.
    pub fn uptime_bps(&self, now: i64) -> u32 {
        let (bits, last) = self.pay_presence();
        uptime_bps(bits, last, self.registered_period, period_of(now))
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
pub struct MarkReached<'info> {
    /// ziran-mining's PDA: proves the call comes from ziran-mining's check of who is on duty.
    #[account(seeds = [SLASHER_SEED], bump, seeds::program = ZIRAN_MINING_ID)]
    pub slasher: Signer<'info>,
    #[account(mut)]
    pub operator: Account<'info, IndexerOperator>,
}

#[derive(Accounts)]
pub struct Strike<'info> {
    /// ziran-mining's PDA: proves the call comes from ziran-mining's count of the keepers' votes.
    #[account(seeds = [SLASHER_SEED], bump, seeds::program = ZIRAN_MINING_ID)]
    pub slasher: Signer<'info>,
    #[account(mut, seeds = [REGISTRY_SEED], bump = registry.bump)]
    pub registry: Account<'info, IndexerRegistry>,
    #[account(mut)]
    pub operator: Account<'info, IndexerOperator>,
    /// CHECK: ziran-treasury's pending SOL (a plain system account PDA); receives the stake.
    #[account(mut, seeds = [PENDING_SOL_SEED], bump, seeds::program = ZIRAN_TREASURY_ID)]
    pub pending_sol: UncheckedAccount<'info>,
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
    /// ziran-treasury's authority PDA - nobody else can produce this signature.
    #[account(seeds = [TREASURY_AUTHORITY_SEED], bump, seeds::program = ZIRAN_TREASURY_ID)]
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
    #[msg("Stake is below the indexer floor (0.5 SOL).")]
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

    #[test]
    fn marks_start_over_with_a_new_duty_group() {
        // 39V: four marks from window 2's group, then the group changes in the same period.
        let (mut marks, mut period, mut group) = (vec![], 0i64, 0u64);
        let k = |n: u8| Pubkey::new_from_array([n; 32]);
        for n in 1..=4 { note_mark(&mut marks, &mut period, &mut group, 10, 3, k(n)); }
        assert_eq!(marks.len(), 4);
        note_mark(&mut marks, &mut period, &mut group, 10, 3, k(1));
        assert_eq!(marks.len(), 4, "a keeper marks once");
        note_mark(&mut marks, &mut period, &mut group, 10, 4, k(5));
        assert_eq!(marks, vec![k(5)], "the new group's marks only");
        note_mark(&mut marks, &mut period, &mut group, 11, 4, k(6));
        assert_eq!(marks, vec![k(6)], "and a new period, as before");
        for n in 0..30 { note_mark(&mut marks, &mut period, &mut group, 11, 4, k(100 + n)); }
        assert_eq!(marks.len(), MAX_MARKS);
    }
    use super::*;

    /// The record's size is what the operator kit quotes a deposit for
    /// (daemons/src/operator.ts INDEXER_RECORD_BYTES): keep the two the same.
    #[test]
    fn record_size() {
        assert_eq!(8 + IndexerOperator::INIT_SPACE, 699); // 699 since 39V (marks_group)
    }

    #[test]
    fn pay_needs_both_a_heartbeat_and_being_reached() {
        // Heartbeats in periods 10, 9, 8, 7; reached in 10, 8 and 6 (its newest: 10).
        assert_eq!(combine_presence(0b1111, 10, 0b10101, 10), (0b0101, 10));
        // Reached up to period 12, heartbeats only up to 10: periods 12 and 11 don't count.
        assert_eq!(combine_presence(0b1111, 10, 0b111, 12), (0b0100, 12));
        // The other way round: heartbeats to 12, reached to 10.
        assert_eq!(combine_presence(0b111, 12, 0b11, 10), (0b100, 12));
        // Never reached: never present, however many heartbeats.
        assert_eq!(combine_presence(u64::MAX, 100, 0, 40).0, 0);
        assert_eq!(combine_presence(u64::MAX, 100, 0, 100).0, 0);
        // 54 of 56 periods both ways is 96.4%: paid. Reached in only 53: not.
        let all = u64::MAX;
        let missing = |n: u32| all & !((1u64 << n) - 1);
        for (reached, paid) in [(missing(2), true), (missing(3), false)] {
            let (bits, last) = combine_presence(all, 1_000, reached, 1_000);
            assert_eq!(uptime_bps(bits, last, 0, 1_000) >= INDEXER_UPTIME_THRESHOLD_BPS, paid);
        }
    }

    #[test]
    fn strikes() {
        let (mut p, mut w, mut n) = ([0i64; 3], [0u64; 3], 0u8);
        assert_eq!(add_strike(&mut p, &mut w, &mut n, 100, 7), StrikeOutcome::Recorded(1));
        // A second bad fact in the same window is the same strike (15C).
        assert_eq!(add_strike(&mut p, &mut w, &mut n, 100, 7), StrikeOutcome::AlreadyForWindow);
        assert_eq!(add_strike(&mut p, &mut w, &mut n, 101, 7), StrikeOutcome::AlreadyForWindow);
        assert_eq!(n, 1);
        assert_eq!(add_strike(&mut p, &mut w, &mut n, 101, 8), StrikeOutcome::Recorded(2));
        // The third within 56 periods is the one that slashes (13L).
        assert_eq!(add_strike(&mut p, &mut w, &mut n, 155, 60), StrikeOutcome::Recorded(3));
        assert_eq!(n, STRIKES_TO_SLASH);

        // Strikes more than 56 periods old no longer stand.
        let (mut p, mut w, mut n) = ([0i64; 3], [0u64; 3], 0u8);
        add_strike(&mut p, &mut w, &mut n, 100, 7);
        add_strike(&mut p, &mut w, &mut n, 101, 8);
        assert_eq!(add_strike(&mut p, &mut w, &mut n, 156, 60), StrikeOutcome::Recorded(2)); // the first has lapsed
        assert_eq!((p[0], w[0], p[1], w[1]), (101, 8, 156, 60));
        assert_eq!(add_strike(&mut p, &mut w, &mut n, 157, 61), StrikeOutcome::Recorded(2)); // and now the second
        assert_eq!(add_strike(&mut p, &mut w, &mut n, 158, 62), StrikeOutcome::Recorded(3));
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
