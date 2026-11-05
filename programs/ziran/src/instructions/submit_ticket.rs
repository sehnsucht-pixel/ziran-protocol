use anchor_lang::prelude::*;

use crate::constants::{DRAW_RING, TICKETS_PER_SLOT_CAP, TICKET_DIFFICULTY_FLOOR, TICKET_TARGET_PER_SLOT};
use crate::draws;
use crate::errors::ZiranError;
use crate::schedule;
use crate::state::{Almanac, DrawRecord, GenesisRecord, Ledger, Ticket, NO_DRAW};

/// A wallet enters a draw with a drillx solution to its ticket puzzle (77H, 78A-78B,
/// 83A-83C, 83H-83I). The wallet signs and pays the ticket's rent, refunded when the
/// ticket is minted from or closed. Checking a solution costs about 420,000 compute
/// units, so a transaction carries at most three.
#[derive(Accounts)]
#[instruction(window: u32, draw: u8, position: u8, nonce: [u8; 8])]
pub struct SubmitTicket<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    pub almanac: AccountLoader<'info, Almanac>,

    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    /// The reused record for this draw's position: created by the first ticket ever at
    /// this position (about 0.0015 SOL, once), reset when a later draw comes round (83H).
    #[account(
        init_if_needed,
        payer = wallet,
        space = 8 + DrawRecord::INIT_SPACE,
        seeds = [b"draw".as_ref(), &[position]],
        bump,
    )]
    pub draw_record: Box<Account<'info, DrawRecord>>,

    #[account(
        init,
        payer = wallet,
        space = 8 + Ticket::INIT_SPACE,
        seeds = [b"ticket".as_ref(), &window.to_le_bytes(), &[draw], wallet.key().as_ref(), &nonce],
        bump,
    )]
    pub ticket: Box<Account<'info, Ticket>>,

    pub system_program: Program<'info, System>,
}

#[event]
pub struct TicketEntered {
    pub wallet: Pubkey,
    pub window: u32,
    pub draw: u8,
    pub number: u32,
    pub difficulty: u8,
}

pub fn submit_ticket_handler(
    ctx: Context<SubmitTicket>,
    window: u32,
    draw: u8,
    position: u8,
    nonce: [u8; 8],
    digest: [u8; 16],
) -> Result<()> {
    let g = &ctx.accounts.genesis;
    let now = Clock::get()?.unix_timestamp;
    let (start, end) = draws::draw_times(g.start_time, g.first_character, window, draw).ok_or(ZiranError::NoSuchDraw)?;
    require!(now >= start, ZiranError::DrawNotStarted);
    require!(now < end, ZiranError::DrawOver);
    let (chapter, _) = schedule::chapter_of(window).ok_or(ZiranError::NoSuchDraw)?;
    let slots = draws::slots_in_draw(chapter, draw);
    require!(slots > 0, ZiranError::NoSlotsInDraw);

    let seed = {
        let almanac = ctx.accounts.almanac.load()?;
        let entry = &almanac.entries[window as usize];
        require!(entry.opened_slot != 0, ZiranError::WindowNotOpen);
        entry.seed
    };
    let index = draws::draw_index(window, draw);
    require!(u64::from(position) == index % DRAW_RING, ZiranError::WrongPosition);

    // The retarget, when this is the first ticket of a new draw (83I).
    let ledger = &mut ctx.accounts.ledger;
    if ledger.current_draw != index {
        require!(ledger.current_draw == NO_DRAW || ledger.current_draw < index, ZiranError::DrawRecordAhead);
        if ledger.current_draw != NO_DRAW {
            // Only quiet draws that had slots ease (97A), counted no further than the
            // difficulty can fall.
            let room = u64::from(ledger.difficulty.saturating_sub(TICKET_DIFFICULTY_FLOOR));
            let gap = draws::slotted_between(ledger.current_draw, index, room);
            ledger.difficulty = draws::retarget(ledger.difficulty, ledger.current_tickets, ledger.current_target, gap);
        }
        ledger.current_draw = index;
        ledger.current_tickets = 0;
        ledger.current_target = u32::from(TICKET_TARGET_PER_SLOT) * u32::from(slots);
    }

    // The draw's record: reset when this position comes round to a new draw (83H).
    let record = &mut ctx.accounts.draw_record;
    if !record.in_use || record.draw != index {
        require!(!record.in_use || record.draw < index, ZiranError::DrawRecordAhead);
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
    }

    // At most 81 tickets per NFT slot (97C): a full draw takes no more - checked before the
    // costly work check.
    require!(record.tickets < TICKETS_PER_SLOT_CAP * u32::from(slots), ZiranError::DrawFull);

    // The work (83A, 83B): a valid drillx solution to this wallet's puzzle, at least as
    // hard as the draw asks. One ticket, one entry, however hard it came out.
    let challenge = draws::ticket_challenge(&seed, window, draw, &ctx.accounts.wallet.key().to_bytes());
    let solution = drillx::Solution::new(digest, nonce);
    require!(solution.is_valid(&challenge), ZiranError::InvalidSolution);
    require!(solution.to_hash().difficulty() >= u32::from(record.difficulty), ZiranError::TooEasy);

    let ticket = &mut ctx.accounts.ticket;
    ticket.owner = ctx.accounts.wallet.key();
    ticket.draw = index;
    ticket.position = position;
    ticket.number = record.tickets;
    ticket.bump = ctx.bumps.ticket;
    record.tickets += 1;
    ledger.current_tickets += 1;

    emit!(TicketEntered {
        wallet: ticket.owner,
        window,
        draw,
        number: ticket.number,
        difficulty: record.difficulty,
    });
    Ok(())
}
