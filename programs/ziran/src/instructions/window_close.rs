use anchor_lang::prelude::*;
use solana_sysvar::slot_hashes::PodSlotHashes;

use crate::constants::{roll_offset_slots, roll_target, SHARDS, SHARD_RING, WINDOW_SECS};
use crate::draws::{self, RollLookup};
use crate::instructions::draw_roll::RollAgedOut;
use crate::errors::ZiranError;
use crate::schedule;
use crate::state::{
    hash_bucket, Almanac, GenesisRecord, Ledger, Shard, HASH_BUCKETS, LOTTERY_DRAWN, LOTTERY_NONE, LOTTERY_PENDING,
    LOTTERY_VOID,
};

/// The two steps after a window ends (85A, 85B), each open to anyone; the site runs them
/// at once. `close_window` records the NFTs that exist (minted less burned, 106B) and adds up the 16 shards;
/// `capture_window_roll`, 32 produced slots later, takes the roll's byte and draws the
/// lottery's seat. Both are passed the window's 16 shard accounts, in order, after the
/// named accounts - including any not created yet (they count as empty).
#[derive(Accounts)]
pub struct WindowStep<'info> {
    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(mut)]
    pub almanac: AccountLoader<'info, Almanac>,

    #[account(seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,
}

/// One shard's seats, proofs and proofs by bucket (120J) for `window`, from its account:
/// empty if it was never created or holds an older window; `None` if it has moved on to a
/// later one.
type Counts = (u32, u32, [u32; HASH_BUCKETS]);
fn shard_counts(window: u32, part: u8, account: &AccountInfo) -> Result<Option<Counts>> {
    let (address, _) =
        Pubkey::find_program_address(&[b"shard", &[(window % SHARD_RING) as u8], &[part]], &crate::ID);
    require_keys_eq!(account.key(), address, ZiranError::WrongShard);
    let empty = (0, 0, [0; HASH_BUCKETS]);
    if account.owner != &crate::ID || account.data_is_empty() {
        return Ok(Some(empty));
    }
    let shard = Shard::try_deserialize(&mut &account.try_borrow_data()?[..])?;
    if !shard.in_use || shard.window < window {
        Ok(Some(empty))
    } else if shard.window == window {
        Ok(Some((shard.seats, shard.proofs, shard.buckets)))
    } else {
        Ok(None)
    }
}

/// All 16 shards' counts, or `None` if any has moved on (85I).
fn all_shards(window: u32, accounts: &[AccountInfo]) -> Result<Option<Vec<Counts>>> {
    require!(accounts.len() == usize::from(SHARDS), ZiranError::WrongShard);
    let mut out = Vec::with_capacity(accounts.len());
    for (part, a) in accounts.iter().enumerate() {
        match shard_counts(window, part as u8, a)? {
            Some(c) => out.push(c),
            None => return Ok(None),
        }
    }
    Ok(Some(out))
}

#[event]
pub struct WindowClosed {
    pub window: u32,
    pub nft_count: u32,
    pub seats: u32,
    pub proofs: u32,
}

pub fn close_window_handler<'info>(ctx: Context<'_, '_, 'info, 'info, WindowStep<'info>>, window: u32) -> Result<()> {
    let g = &ctx.accounts.genesis;
    let clock = Clock::get()?;
    let end = schedule::window_end(g.start_time, g.first_character, window).ok_or(ZiranError::NoSuchWindow)?;
    require!(clock.unix_timestamp >= end, ZiranError::WindowNotOver);
    let shards = all_shards(window, ctx.remaining_accounts)?;
    let mut almanac = ctx.accounts.almanac.load_mut()?;
    // The NFTs that exist at the close, burned ones left out (106B) - or, closed late (more than
    // a draw after its end) with the next window opened, those alive when it opened, about this
    // window's end (141D): a late close doesn't share its pay among NFTs born since.
    let live = ctx.accounts.ledger.live_nfts();
    let late = clock.unix_timestamp > end + g.window_secs / i64::from(crate::constants::DRAWS_PER_WINDOW);
    let next = (window as usize) + 1;
    let at_next_open = if next < almanac.entries.len() && almanac.entries[next].opened_slot != 0 { Some(almanac.entries[next].nft_count) } else { None };
    let e = &mut almanac.entries[window as usize];
    require!(e.closed_slot == 0, ZiranError::WindowAlreadyClosed);
    e.closed_slot = clock.slot;
    e.nft_count = match at_next_open {
        Some(n) if late => n,
        _ => live,
    };
    match shards {
        Some(counts) => {
            e.seats = counts.iter().map(|c| c.0).sum();
            e.proofs = counts.iter().map(|c| c.1).sum();
            e.lottery = if e.seats == 0 { LOTTERY_NONE } else { LOTTERY_PENDING };
        }
        // Closed after its shards were reused: its seats can't be counted, so no lottery.
        None => e.lottery = LOTTERY_VOID,
    }
    emit!(WindowClosed { window, nft_count: e.nft_count, seats: e.seats, proofs: e.proofs });
    Ok(())
}

pub fn capture_window_roll_handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, WindowStep<'info>>,
    window: u32,
) -> Result<()> {
    require!(window < crate::constants::TOTAL_CHARACTERS, ZiranError::NoSuchWindow);
    let clock = Clock::get()?;
    let shards = all_shards(window, ctx.remaining_accounts)?;
    let mut almanac = ctx.accounts.almanac.load_mut()?;
    let e = &mut almanac.entries[window as usize];
    require!(e.closed_slot != 0, ZiranError::WindowNotClosed);
    require!(e.roll_captured == 0, ZiranError::RollAlreadyCaptured);
    let pod = PodSlotHashes::fetch().map_err(|_| error!(ZiranError::SlotHashesUnavailable))?;
    let entries = pod.as_slice().map_err(|_| error!(ZiranError::SlotHashesUnavailable))?;
    // 120K: from a slot fixed by the window's opening, or the slot after its close if later -
    // counted at the pace measured when it opened (148A).
    let target = roll_target(e.opened_slot, e.closed_slot, roll_offset_slots(WINDOW_SECS, e.roll_pace()));
    match draws::roll_from_entries(entries, target) {
        RollLookup::Ready(roll) => {
            e.roll_byte = roll[0];
            e.roll_captured = 1;
            // The window's hash wins, all seats (120J): its proofs in the roll byte's bucket.
            // Its shards reused before the capture: none counted, and the hash pay is void.
            e.matches = match &shards {
                Some(counts) => counts.iter().map(|c| c.2[hash_bucket(roll[0])]).sum(),
                None => 0,
            };
            if e.lottery == LOTTERY_PENDING {
                match shards {
                    Some(counts) => {
                        // One seat among those with proofs, each with the same chance (85D).
                        let mut j = u64::from_le_bytes(roll[8..16].try_into().unwrap()) % u64::from(e.seats);
                        for (part, &(seats, _, _)) in counts.iter().enumerate() {
                            if j < u64::from(seats) {
                                e.lottery_shard = part as u8;
                                e.lottery_place = j as u32;
                                break;
                            }
                            j -= u64::from(seats);
                        }
                        e.lottery = LOTTERY_DRAWN;
                    }
                    None => e.lottery = LOTTERY_VOID,
                }
            }
            msg!("Window {} roll captured; lottery {}", window, e.lottery);
        }
        RollLookup::NotYet => return err!(ZiranError::RollNotYet),
        RollLookup::Expired => {
            // Nobody captured it within its 512 slots: no second roll (115A). Its seats
            // are settled with participation only - hash and lottery pay void, never minted.
            e.roll_captured = 1;
            e.rearms = 1;
            if e.lottery == LOTTERY_PENDING {
                e.lottery = LOTTERY_VOID;
            }
            emit!(RollAgedOut { draw: u64::MAX, window, slot: clock.slot });
            msg!("Window {} roll aged out uncaptured: hash and lottery pay void, participation paid", window);
        }
    }
    Ok(())
}
