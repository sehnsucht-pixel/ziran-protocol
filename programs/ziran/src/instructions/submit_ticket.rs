use anchor_lang::prelude::*;

use crate::constants::TICKETS_PER_SLOT_CAP;
use crate::draws;
use crate::errors::ZiranError;
use crate::instructions::mint_nft::WALLET_RECORD_SEED;
use crate::state::{DrawRecord, GenesisRecord, Ledger, MiningKey, Ticket, WalletRecord};

/// A mining key's record's seed (126H): `["mining_key", holder]`.
pub const MINING_KEY_SEED: &[u8] = b"mining_key";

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

    /// CHECK: the wallet's minting record (147C), at its own address; read if it exists.
    #[account(seeds = [WALLET_RECORD_SEED, wallet.key().as_ref()], bump)]
    pub wallet_record: UncheckedAccount<'info>,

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
    let a = ctx.accounts;
    let wallet = a.wallet.key();
    require_may_enter(&a.wallet_record, window)?;
    enter(&a.genesis, &mut a.ledger, &mut a.draw_record, &mut a.ticket, ctx.bumps.ticket, wallet, wallet, window, draw, position, nonce, digest)
}

/// The holder's mining key enters a draw for them (126H, 140A): the ticket is the holder's -
/// its puzzle the holder's, a win minted to the holder - and the key pays its rent and gets
/// it back (140F, 141B).
#[derive(Accounts)]
#[instruction(window: u32, draw: u8, position: u8, nonce: [u8; 8])]
pub struct SubmitTicketByKey<'info> {
    #[account(mut)]
    pub key: Signer<'info>,

    /// CHECK: the wallet the key mines for; its mining-key record names this signer.
    pub holder: UncheckedAccount<'info>,

    #[account(seeds = [MINING_KEY_SEED, holder.key().as_ref()], bump = mining_key.bump, constraint = mining_key.key == key.key() @ ZiranError::NotTheMiningKey)]
    pub mining_key: Box<Account<'info, MiningKey>>,

    #[account(seeds = [b"genesis"], bump = genesis.bump)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    #[account(mut, seeds = [b"draw".as_ref(), &[position]], bump = draw_record.bump)]
    pub draw_record: Box<Account<'info, DrawRecord>>,

    #[account(
        init,
        payer = key,
        space = 8 + Ticket::INIT_SPACE,
        seeds = [b"ticket".as_ref(), &window.to_le_bytes(), &[draw], holder.key().as_ref(), &nonce],
        bump,
    )]
    pub ticket: Box<Account<'info, Ticket>>,

    /// CHECK: the holder's minting record (147C, 147E), at its own address; read if it exists.
    #[account(seeds = [WALLET_RECORD_SEED, holder.key().as_ref()], bump)]
    pub wallet_record: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn submit_ticket_by_key_handler(
    ctx: Context<SubmitTicketByKey>,
    window: u32,
    draw: u8,
    position: u8,
    nonce: [u8; 8],
    digest: [u8; 16],
) -> Result<()> {
    let a = ctx.accounts;
    let (holder, key) = (a.holder.key(), a.key.key());
    require_may_enter(&a.wallet_record, window)?;
    enter(&a.genesis, &mut a.ledger, &mut a.draw_record, &mut a.ticket, ctx.bumps.ticket, holder, key, window, draw, position, nonce, digest)
}

/// The wallet's minting record, if it has one (147C, 147D): one this program made at the
/// wallet's first mint. `None` while the wallet has never minted.
pub fn read_wallet_record(account: &AccountInfo) -> Result<Option<WalletRecord>> {
    if account.owner != &crate::ID || account.data_is_empty() {
        return Ok(None);
    }
    Ok(Some(WalletRecord::try_deserialize(&mut &account.try_borrow_data()?[..])?))
}

/// A wallet that has minted in this window enters none of its later draws (147C): its tickets
/// could only lapse, taking a winner's place from someone who can mint.
fn require_may_enter(record: &AccountInfo, window: u32) -> Result<()> {
    if let Some(r) = read_wallet_record(record)? {
        require!(r.may_mint_in(window), ZiranError::WalletMintedThisWindow);
    }
    Ok(())
}

/// A ticket's checks and entry, for the holder's own and the key's (141A): the draw open and
/// running, room in it, a valid drillx solution to the owner's puzzle at the draw's
/// difficulty; then the ticket, the owner's, its rent the payer's.
#[allow(clippy::too_many_arguments)]
fn enter(
    g: &GenesisRecord,
    ledger: &mut Ledger,
    record: &mut DrawRecord,
    ticket: &mut Ticket,
    bump: u8,
    owner: Pubkey,
    payer: Pubkey,
    window: u32,
    draw: u8,
    position: u8,
    nonce: [u8; 8],
    digest: [u8; 16],
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let (start, end) = draws::draw_times(g.start_time, g.first_character, window, draw).ok_or(ZiranError::NoSuchDraw)?;
    require!(now >= start, ZiranError::DrawNotStarted);
    require!(now < end, ZiranError::DrawOver);
    let index = draws::draw_index(window, draw);
    // The record holds this draw only once it's been opened (102A); its slots, difficulty
    // and seed were set then. Its position is checked by its address.
    require!(record.in_use && record.draw == index, ZiranError::DrawNotOpen);
    require!(u64::from(position) == index % crate::constants::DRAW_RING, ZiranError::WrongPosition);

    // At most 81 tickets per NFT slot (97C): a full draw takes no more - checked before the
    // costly work check.
    require!(record.tickets < TICKETS_PER_SLOT_CAP * u32::from(record.slots), ZiranError::DrawFull);

    // The work (83A, 83B): a valid drillx solution to the owner's puzzle, at least as hard as
    // the draw asks. One ticket, one entry, however hard it came out.
    let challenge = draws::ticket_challenge(&record.seed, window, draw, &owner.to_bytes());
    let solution = drillx::Solution::new(digest, nonce);
    require!(solution.is_valid(&challenge), ZiranError::InvalidSolution);
    require!(solution.to_hash().difficulty() >= u32::from(record.difficulty), ZiranError::TooEasy);

    ticket.owner = owner;
    ticket.payer = payer;
    ticket.draw = index;
    ticket.position = position;
    ticket.number = record.tickets;
    ticket.bump = bump;
    record.tickets += 1;
    // The ledger counts the draw opened last; a ticket can only be for it, since a later
    // draw can't open while this one runs.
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
