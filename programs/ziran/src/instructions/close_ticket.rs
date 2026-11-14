use anchor_lang::prelude::*;

use crate::draws;
use crate::errors::ZiranError;
use crate::state::{DrawRecord, Ticket};

/// Anyone: closes a ticket that can no longer mint, its rent always going back to whoever
/// paid it - its owner, or the owner's mining key (83G, 141B) - a losing ticket once its draw's roll is in, or any ticket whose draw
/// record has moved on to a later draw (83H: unminted wins have expired).
#[derive(Accounts)]
pub struct CloseTicket<'info> {
    #[account(mut, close = payer, has_one = payer @ ZiranError::NotTheOwner)]
    pub ticket: Box<Account<'info, Ticket>>,

    /// CHECK: the ticket's payer, who gets its rent back.
    #[account(mut)]
    pub payer: UncheckedAccount<'info>,

    #[account(
        seeds = [b"draw".as_ref(), &[ticket.position]],
        bump = draw_record.bump,
    )]
    pub draw_record: Box<Account<'info, DrawRecord>>,
}

pub fn close_ticket_handler(ctx: Context<CloseTicket>) -> Result<()> {
    let ticket = &ctx.accounts.ticket;
    let record = &ctx.accounts.draw_record;
    let expired = record.draw != ticket.draw;
    if !expired {
        require!(record.roll_captured, ZiranError::NoRollYet);
        require!(
            !draws::is_winner(&record.roll, record.tickets, record.winners, ticket.number),
            ZiranError::StillToMint
        );
    }
    msg!("Ticket {} of draw {} closed{}", ticket.number, ticket.draw, if expired { " (expired)" } else { "" });
    Ok(())
}
