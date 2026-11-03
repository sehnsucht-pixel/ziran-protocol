use anchor_lang::prelude::*;
use solana_sysvar::slot_hashes::PodSlotHashes;

use crate::draws::{self, RollLookup};
use crate::errors::ZiranError;
use crate::state::{DrawRecord, GenesisRecord};

/// The two steps that decide a draw (83D), each open to anyone; the site and every
/// miner's software run them. `close_draw`, any time after the draw ends, records the
/// slot it runs in; `capture_draw_roll` then mixes the hashes of the 32 produced slots
/// after that one - blocks nobody could see when the draw closed.
#[derive(Accounts)]
#[instruction(window: u32, draw: u8, position: u8)]
pub struct DrawStep<'info> {
    #[account(seeds = [b"genesis"], bump = genesis.bump)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(
        mut,
        seeds = [b"draw".as_ref(), &[position]],
        bump = draw_record.bump,
    )]
    pub draw_record: Box<Account<'info, DrawRecord>>,
}

pub fn close_draw_handler(ctx: Context<DrawStep>, window: u32, draw: u8, _position: u8) -> Result<()> {
    let g = &ctx.accounts.genesis;
    let record = &mut ctx.accounts.draw_record;
    require!(record.in_use && record.draw == draws::draw_index(window, draw), ZiranError::WrongDraw);
    let (_, end) = draws::draw_times(g.start_time, g.first_character, window, draw).ok_or(ZiranError::NoSuchDraw)?;
    let clock = Clock::get()?;
    require!(clock.unix_timestamp >= end, ZiranError::DrawNotOver);
    require!(record.closed_slot == 0, ZiranError::DrawAlreadyClosed);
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
            msg!("Draw {}.{} roll captured", window, draw);
        }
        RollLookup::NotYet => return err!(ZiranError::RollNotYet),
        RollLookup::Expired => {
            // Nobody captured it within about 3.4 minutes: a later set of slots is used
            // (83D) - still unknowable to everyone who entered.
            record.closed_slot = clock.slot;
            msg!("Draw {}.{} roll aged out uncaptured; re-armed after slot {}", window, draw, clock.slot);
        }
    }
    Ok(())
}
