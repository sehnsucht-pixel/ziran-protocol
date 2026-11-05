use anchor_lang::prelude::*;

use crate::constants::TICKETS_PER_SLOT_CAP;
use crate::draws;
use crate::errors::ZiranError;
use crate::state::{DrawRecord, GenesisRecord, Ledger, Ticket};

/// A wallet enters a draw with a drillx solution to its ticket puzzle (77H, 78A-78B,
/// 83A-83C, 102A). The draw must have been opened (`open_draw`), which set its seed and
/// difficulty. The wallet signs and pays the ticket's rent, refunded when the ticket is
/// minted from or closed. Checking a solution costs about 420,000 compute units, so a
/// transaction carries at most three.
#[derive(Accounts)]
#[instruction(window: u32, draw: u8, position: u8, nonce: [u8; 8])]
pub struct SubmitTicket<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    /// The draw's record at its position, taken over when the draw was opened (83H, 102A).
    #[account(mut, seeds = [b"draw".as_ref(), &[position]], bump = draw_record.bump)]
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
    let index = draws::draw_index(window, draw);
    // The record holds this draw only once it's been opened (102A); its slots, difficulty
    // and seed were set then. Its position is checked by its address.
    let record = &mut ctx.accounts.draw_record;
    require!(record.in_use && record.draw == index, ZiranError::DrawNotOpen);
    require!(u64::from(position) == index % crate::constants::DRAW_RING, ZiranError::WrongPosition);

    // At most 81 tickets per NFT slot (97C): a full draw takes no more - checked before the
    // costly work check.
    require!(record.tickets < TICKETS_PER_SLOT_CAP * u32::from(record.slots), ZiranError::DrawFull);

    // The work (83A, 83B): a valid drillx solution to this wallet's puzzle, at least as
    // hard as the draw asks. One ticket, one entry, however hard it came out.
    let challenge = draws::ticket_challenge(&record.seed, window, draw, &ctx.accounts.wallet.key().to_bytes());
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
    // The ledger counts the draw opened last; a ticket can only be for it, since a later
    // draw can't open while this one runs.
    let ledger = &mut ctx.accounts.ledger;
    if ledger.current_draw == index {
        ledger.current_tickets += 1;
    }

    emit!(TicketEntered {
        wallet: ticket.owner,
        window,
        draw,
        number: ticket.number,
        difficulty: record.difficulty,
    });
    Ok(())
}
