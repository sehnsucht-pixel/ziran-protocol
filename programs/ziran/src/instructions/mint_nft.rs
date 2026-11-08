use anchor_lang::prelude::*;
use mpl_core::instructions::CreateV2CpiBuilder;
use mpl_core::types::DataState;

use crate::draws;
use crate::errors::ZiranError;
use crate::instructions::initialize::NFT_AUTHORITY_SEED;
use crate::links;
use crate::schedule;
use crate::state::{DrawRecord, GenesisRecord, Ledger, NftRecord, Ticket};

pub const NFT_SEED: &[u8] = b"nft";
pub const NFT_RECORD_SEED: &[u8] = b"nft_record";

/// A winning ticket's owner mints their NFT (83F): at its numbered address (82F), into
/// the collection, with its name and chapter link (82E) and no plugins (82G), and its
/// record (79C). The winner pays the NFT's cost; the ticket's rent comes back. Possible
/// until the draw's record is reused for a later draw, about a day (83H).
#[derive(Accounts)]
#[instruction(window: u32, draw: u8, position: u8, number: u32)]
pub struct MintNft<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = collection)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    #[account(
        mut,
        seeds = [b"draw".as_ref(), &[position]],
        bump = draw_record.bump,
    )]
    pub draw_record: Box<Account<'info, DrawRecord>>,

    #[account(mut, close = wallet, constraint = ticket.owner == wallet.key() @ ZiranError::NotTheOwner)]
    pub ticket: Box<Account<'info, Ticket>>,

    /// CHECK: the NFT's numbered address; Core creates it, this program signing for it.
    #[account(mut, seeds = [NFT_SEED, &number.to_le_bytes()], bump)]
    pub asset: UncheckedAccount<'info>,

    #[account(
        init,
        payer = wallet,
        space = 8 + NftRecord::INIT_SPACE,
        seeds = [NFT_RECORD_SEED, &number.to_le_bytes()],
        bump,
    )]
    pub nft_record: Box<Account<'info, NftRecord>>,

    /// CHECK: the collection, checked against the genesis record; Core updates it.
    #[account(mut)]
    pub collection: UncheckedAccount<'info>,

    /// CHECK: the collection's update authority, an address of this program; it signs.
    #[account(seeds = [NFT_AUTHORITY_SEED], bump)]
    pub nft_authority: UncheckedAccount<'info>,

    /// CHECK: Metaplex Core, checked by address.
    #[account(address = mpl_core::ID)]
    pub core_program: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn mint_nft_handler(ctx: Context<MintNft>, window: u32, draw: u8, _position: u8, number: u32) -> Result<()> {
    let index = draws::draw_index(window, draw);
    {
        let record = &ctx.accounts.draw_record;
        let ticket = &ctx.accounts.ticket;
        require!(ticket.draw == index, ZiranError::WrongDraw);
        require!(record.in_use && record.draw == index, ZiranError::WrongDraw);
        require!(record.roll_captured, ZiranError::NoRollYet);
        require!(draws::is_winner(&record.roll, record.tickets, record.winners, ticket.number), ZiranError::NotAWinner);
    }
    require!(number == ctx.accounts.ledger.nft_count + 1, ZiranError::WrongNumber);
    let (chapter, _) = schedule::chapter_of(window).ok_or(ZiranError::NoSuchDraw)?;
    let chapters = links::chapters_uri().ok_or(ZiranError::LinkNotReady)?;

    let a = &ctx.accounts;
    let number_bytes = number.to_le_bytes();
    let asset_seeds: &[&[u8]] = &[NFT_SEED, &number_bytes, &[ctx.bumps.asset]];
    let authority_seeds: &[&[u8]] = &[NFT_AUTHORITY_SEED, &[ctx.bumps.nft_authority]];
    CreateV2CpiBuilder::new(&a.core_program.to_account_info())
        .asset(&a.asset.to_account_info())
        .collection(Some(&a.collection.to_account_info()))
        .authority(Some(&a.nft_authority.to_account_info()))
        .payer(&a.wallet.to_account_info())
        .owner(Some(&a.wallet.to_account_info()))
        .system_program(&a.system_program.to_account_info())
        .data_state(DataState::AccountState)
        .name(links::nft_name(chapter, number))
        .uri(links::nft_uri(chapters, chapter))
        .invoke_signed(&[asset_seeds, authority_seeds])?;

    let now = Clock::get()?.unix_timestamp;
    let r = &mut ctx.accounts.nft_record;
    r.asset = ctx.accounts.asset.key();
    r.number = number;
    r.chapter = chapter;
    r.window = window;
    r.draw = draw;
    r.minted_at = now;
    r.last_holder = ctx.accounts.wallet.key();
    r.held_since = now;
    r.bump = ctx.bumps.nft_record;
    r.seat = crate::state::Seat::default();
    r.totals = crate::state::NftTotals::default();
    r.burned_at = 0;
    r.transmuted_at = 0;
    ctx.accounts.ledger.nft_count = number;
    ctx.accounts.draw_record.minted += 1;
    msg!("NFT #{} minted: chapter {}, window {}, draw {}", number, chapter, window, draw);
    Ok(())
}
