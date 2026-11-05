use anchor_lang::prelude::*;
use solana_sysvar::slot_hashes::PodSlotHashes;

use crate::draws::{self, RollLookup};
use crate::errors::ZiranError;
use crate::constants::{DRAWS_PER_WINDOW, TICKETS_PER_NFT};
use crate::state::{Almanac, DrawRecord, GenesisRecord};

/// The two steps that decide a draw (83D), each open to anyone; the site and every
/// miner's software run them. `close_draw`, any time after the draw ends, records the
/// slot it runs in; `capture_draw_roll` then mixes the hashes of the 32 produced slots
/// after that one - blocks nobody could see when the draw closed.
#[derive(Accounts)]
#[instruction(window: u32, draw: u8, position: u8)]
pub struct DrawStep<'info> {
    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    /// Written by `close_draw`: the window's ticket count and highest difficulty (103E).
    #[account(mut)]
    pub almanac: AccountLoader<'info, Almanac>,

    #[account(
        mut,
        seeds = [b"draw".as_ref(), &[position]],
        bump = draw_record.bump,
    )]
    pub draw_record: Box<Account<'info, DrawRecord>>,
}

/// A roll that aged out uncaptured and was re-armed on later blocks (102B): rare, and
/// visible, so a pattern of them can be seen.
#[event]
pub struct RollRearmed {
    /// The draw's number across Genesis, or `u64::MAX` for a window's roll.
    pub draw: u64,
    pub window: u32,
    pub rearms: u8,
    pub after_slot: u64,
}

pub fn close_draw_handler(ctx: Context<DrawStep>, window: u32, draw: u8, _position: u8) -> Result<()> {
    let g = &ctx.accounts.genesis;
    let record = &mut ctx.accounts.draw_record;
    require!(record.in_use && record.draw == draws::draw_index(window, draw), ZiranError::WrongDraw);
    let (_, end) = draws::draw_times(g.start_time, g.first_character, window, draw).ok_or(ZiranError::NoSuchDraw)?;
    let clock = Clock::get()?;
    require!(clock.unix_timestamp >= end, ZiranError::DrawNotOver);
    require!(record.closed_slot == 0, ZiranError::DrawAlreadyClosed);
    let mut almanac = ctx.accounts.almanac.load_mut()?;
    let e = &mut almanac.entries[window as usize];
    // A window's last draw closes after the window does, so its NFTs count from the
    // next window (85A).
    if draw + 1 == DRAWS_PER_WINDOW {
        require!(e.closed_slot != 0, ZiranError::WindowNotClosed);
    }
    // The window's community counters (103E), once per draw (the close happens once).
    let tickets = u32::from(e.window_tickets()) + record.tickets;
    e.tickets = u16::try_from(tickets).unwrap_or(u16::MAX).to_le_bytes();
    e.max_difficulty = e.max_difficulty.max(record.difficulty);
    record.closed_slot = clock.slot;
    msg!("Draw {}.{} closed in slot {} with {} tickets for {} slots", window, draw, clock.slot, record.tickets, record.slots);
    Ok(())
}

pub fn capture_draw_roll_handler(ctx: Context<DrawStep>, window: u32, draw: u8, _position: u8) -> Result<()> {
    let record = &mut ctx.accounts.draw_record;
    require!(record.in_use && record.draw == draws::draw_index(window, draw), ZiranError::WrongDraw);
    require!(record.closed_slot != 0, ZiranError::DrawNotClosed);
    require!(!record.roll_captured, ZiranError::RollAlreadyCaptured);
    let clock = Clock::get()?;
    let pod = PodSlotHashes::fetch().map_err(|_| error!(ZiranError::SlotHashesUnavailable))?;
    let entries = pod.as_slice().map_err(|_| error!(ZiranError::SlotHashesUnavailable))?;
    match draws::roll_from_entries(entries, record.closed_slot + 1) {
        RollLookup::Ready(roll) => {
            record.roll = roll;
            record.roll_captured = true;
            record.winners = draws::winners_of(&roll, record.tickets, record.slots, TICKETS_PER_NFT);
            msg!("Draw {}.{} roll captured: {} winners of {} tickets for {} slots", window, draw, record.winners, record.tickets, record.slots);
        }
        RollLookup::NotYet => return err!(ZiranError::RollNotYet),
        RollLookup::Expired => {
            // Nobody captured it within about 3.4 minutes: a later set of slots is used
            // (83D) - still unknowable to everyone who entered.
            record.closed_slot = clock.slot;
            record.rearms = record.rearms.saturating_add(1);
            emit!(RollRearmed { draw: record.draw, window, rearms: record.rearms, after_slot: clock.slot });
            msg!("Draw {}.{} roll aged out uncaptured; re-armed after slot {} ({} times)", window, draw, clock.slot, record.rearms);
        }
    }
    Ok(())
}
