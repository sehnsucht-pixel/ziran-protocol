use anchor_lang::prelude::*;

use crate::constants::{DRAW_RING, RETARGET_MAX_CLIMB, TICKET_DIFFICULTY_FLOOR, TICKET_TARGET_PER_SLOT};
use crate::draws;
use crate::errors::ZiranError;
use crate::instructions::open_window::newest_block_hash;
use crate::schedule;
use crate::state::{Almanac, DrawRecord, GenesisRecord, Ledger, NO_DRAW};

/// Anyone, once a draw's time has come: open it (102A). Like opening a window: the site and
/// the chores do it the moment the draw begins. It records the draw's own seed - the newest
/// block hash, mixed with the draw's number - which its tickets' puzzles use, so nobody can
/// work on a draw's tickets before it opens. It also sets the draw's difficulty (the
/// retarget, 83I) and takes over the draw record at its position (83H); whoever opens the
/// first draw at a position pays that record's rent, once (about 0.0018 SOL).
#[derive(Accounts)]
#[instruction(window: u32, draw: u8, position: u8)]
pub struct OpenDraw<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    pub almanac: AccountLoader<'info, Almanac>,

    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    #[account(
        init_if_needed,
        payer = payer,
        space = 8 + DrawRecord::INIT_SPACE,
        seeds = [b"draw".as_ref(), &[position]],
        bump,
    )]
    pub draw_record: Box<Account<'info, DrawRecord>>,

    pub system_program: Program<'info, System>,
}

#[event]
pub struct DrawOpened {
    pub window: u32,
    pub draw: u8,
    pub seed: [u8; 32],
    pub difficulty: u8,
    pub slots: u8,
}

pub fn open_draw_handler(ctx: Context<OpenDraw>, window: u32, draw: u8, position: u8) -> Result<()> {
    let g = &ctx.accounts.genesis;
    let clock = Clock::get()?;
    let (start, end) = draws::draw_times(g.start_time, g.first_character, window, draw).ok_or(ZiranError::NoSuchDraw)?;
    require!(clock.unix_timestamp >= start, ZiranError::DrawNotStarted);
    require!(clock.unix_timestamp < end, ZiranError::DrawOver);
    let (chapter, _) = schedule::chapter_of(window).ok_or(ZiranError::NoSuchDraw)?;
    let slots = draws::slots_in_draw(chapter, draw);
    require!(slots > 0, ZiranError::NoSlotsInDraw);
    // Its window must be open first: the window's seed is what its seats mine against, and
    // opening it is the window's own chore (81B).
    require!(ctx.accounts.almanac.load()?.entries[window as usize].opened_slot != 0, ZiranError::WindowNotOpen);
    let index = draws::draw_index(window, draw);
    require!(u64::from(position) == index % DRAW_RING, ZiranError::WrongPosition);

    let record = &mut ctx.accounts.draw_record;
    require!(!(record.in_use && record.draw == index), ZiranError::DrawAlreadyOpen);
    require!(!record.in_use || record.draw < index, ZiranError::DrawRecordAhead);

    // The retarget (83I, 97A-97B), from the last draw opened before this one: its tickets
    // against its target, then one easing step for each draw with slots between that nobody
    // opened (they had no tickets).
    let ledger = &mut ctx.accounts.ledger;
    require!(ledger.current_draw == NO_DRAW || ledger.current_draw < index, ZiranError::DrawRecordAhead);
    if ledger.current_draw != NO_DRAW {
        // The room to ease counts the climb the last draw may add first (120H, P-04): before,
        // a busy draw then quiet ones left the difficulty above the rule's.
        let room = u64::from(ledger.difficulty.saturating_add(RETARGET_MAX_CLIMB).saturating_sub(TICKET_DIFFICULTY_FLOOR));
        let gap = draws::slotted_between(ledger.current_draw, index, room);
        ledger.difficulty = draws::retarget(ledger.difficulty, ledger.current_tickets, ledger.current_target, gap);
    }
    ledger.current_draw = index;
    ledger.current_tickets = 0;
    ledger.current_target = u32::from(TICKET_TARGET_PER_SLOT) * u32::from(slots);

    // The record: anything left from the draw it held before has expired (83H).
    let seed = draws::draw_seed(&newest_block_hash()?, index);
    record.in_use = true;
    record.draw = index;
    record.window = window;
    record.draw_in_window = draw;
    record.slots = slots;
    record.difficulty = ledger.difficulty;
    record.tickets = 0;
    record.closed_slot = 0;
    record.roll = [0; 32];
    record.roll_captured = false;
    record.winners = 0;
    record.minted = 0;
    record.bump = ctx.bumps.draw_record;
    record.seed = seed;
    record.opened_slot = clock.slot;
    record.rearms = 0;

    emit!(DrawOpened { window, draw, seed, difficulty: record.difficulty, slots });
    msg!("Draw {}.{} opened in slot {}: {} slots, difficulty {}", window, draw, clock.slot, slots, record.difficulty);
    Ok(())
}
