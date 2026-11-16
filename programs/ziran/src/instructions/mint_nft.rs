use anchor_lang::prelude::*;
use mpl_core::instructions::CreateV2CpiBuilder;
use mpl_core::types::DataState;

use crate::draws;
use crate::errors::ZiranError;
use crate::instructions::initialize::NFT_AUTHORITY_SEED;
use crate::links;
use crate::schedule;
use crate::instructions::submit_ticket::MINING_KEY_SEED;
use crate::state::{DrawRecord, GenesisRecord, Ledger, MiningKey, NftRecord, Ticket, WalletRecord};

pub const NFT_SEED: &[u8] = b"nft";
/// A wallet's minting record (147D): `["wallet_record", wallet]`.
pub const WALLET_RECORD_SEED: &[u8] = b"wallet_record";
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

    /// The wallet's minting record (147A, 147D): made at its first mint, the wallet paying.
    #[account(
        init_if_needed,
        payer = wallet,
        space = 8 + WalletRecord::INIT_SPACE,
        seeds = [WALLET_RECORD_SEED, wallet.key().as_ref()],
        bump,
    )]
    pub wallet_record: Box<Account<'info, WalletRecord>>,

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
    let bumps = (ctx.bumps.asset, ctx.bumps.nft_authority, ctx.bumps.nft_record);
    let a = ctx.accounts;
    count_mint(&mut a.wallet_record, a.wallet.key(), ctx.bumps.wallet_record, window)?;
    let wallet = a.wallet.to_account_info();
    mint(
        &mut a.ledger, &mut a.draw_record, &a.ticket, &a.asset, &mut a.nft_record, &a.collection, &a.nft_authority, &a.core_program, &a.system_program,
        &wallet, &wallet, bumps, window, draw, number,
    )
}

/// The holder's mining key mints a winning ticket of theirs (126H, 140A): the NFT is the
/// holder's (140B); the key pays its rent (141C) and gets the ticket's back.
#[derive(Accounts)]
#[instruction(window: u32, draw: u8, position: u8, number: u32)]
pub struct MintNftByKey<'info> {
    #[account(mut)]
    pub key: Signer<'info>,

    /// CHECK: the wallet the key mines for, the NFT's owner; its mining-key record names this signer.
    pub holder: UncheckedAccount<'info>,

    #[account(seeds = [MINING_KEY_SEED, holder.key().as_ref()], bump = mining_key.bump, constraint = mining_key.key == key.key() @ ZiranError::NotTheMiningKey)]
    pub mining_key: Box<Account<'info, MiningKey>>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = collection)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    #[account(mut, seeds = [b"draw".as_ref(), &[position]], bump = draw_record.bump)]
    pub draw_record: Box<Account<'info, DrawRecord>>,

    #[account(mut, close = key, constraint = ticket.owner == holder.key() @ ZiranError::NotTheOwner)]
    pub ticket: Box<Account<'info, Ticket>>,

    /// CHECK: the NFT's numbered address; Core creates it, this program signing for it.
    #[account(mut, seeds = [NFT_SEED, &number.to_le_bytes()], bump)]
    pub asset: UncheckedAccount<'info>,

    #[account(init, payer = key, space = 8 + NftRecord::INIT_SPACE, seeds = [NFT_RECORD_SEED, &number.to_le_bytes()], bump)]
    pub nft_record: Box<Account<'info, NftRecord>>,

    /// The holder's minting record (147A, 147E): the key counts as the holder's wallet; the key
    /// pays its rent if this is the holder's first mint.
    #[account(init_if_needed, payer = key, space = 8 + WalletRecord::INIT_SPACE, seeds = [WALLET_RECORD_SEED, holder.key().as_ref()], bump)]
    pub wallet_record: Box<Account<'info, WalletRecord>>,

    /// CHECK: the collection, checked against the genesis record; Core updates it.
    #[account(mut)]
    pub collection: UncheckedAccount<'info>,

    /// CHECK: an address of this program, the collection's update authority.
    #[account(seeds = [NFT_AUTHORITY_SEED], bump)]
    pub nft_authority: UncheckedAccount<'info>,

    /// CHECK: Metaplex Core, checked by address.
    #[account(address = mpl_core::ID)]
    pub core_program: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn mint_nft_by_key_handler(ctx: Context<MintNftByKey>, window: u32, draw: u8, _position: u8, number: u32) -> Result<()> {
    let bumps = (ctx.bumps.asset, ctx.bumps.nft_authority, ctx.bumps.nft_record);
    let a = ctx.accounts;
    count_mint(&mut a.wallet_record, a.holder.key(), ctx.bumps.wallet_record, window)?;
    let (key, holder) = (a.key.to_account_info(), a.holder.to_account_info());
    mint(
        &mut a.ledger, &mut a.draw_record, &a.ticket, &a.asset, &mut a.nft_record, &a.collection, &a.nft_authority, &a.core_program, &a.system_program,
        &key, &holder, bumps, window, draw, number,
    )
}

/// One NFT a wallet a window (147A): the wallet may mint only in a later window than its last
/// mint; then this window is its latest.
fn count_mint(record: &mut WalletRecord, wallet: Pubkey, bump: u8, window: u32) -> Result<()> {
    require!(record.may_mint_in(window), ZiranError::WalletMintedThisWindow);
    record.wallet = wallet;
    record.last_window = window;
    record.minted = record.minted.saturating_add(1);
    record.bump = bump;
    Ok(())
}

/// A win's checks and mint, for the holder's own and the key's (141A): the ticket in this
/// draw, its roll in, a winner, the next number; the NFT made in Core, owned by `owner`, its
/// rent paid by `payer`; its record.
#[allow(clippy::too_many_arguments)]
fn mint<'info>(
    ledger: &mut Ledger,
    record: &mut DrawRecord,
    ticket: &Ticket,
    asset: &UncheckedAccount<'info>,
    nft_record: &mut NftRecord,
    collection: &UncheckedAccount<'info>,
    nft_authority: &UncheckedAccount<'info>,
    core_program: &UncheckedAccount<'info>,
    system_program: &Program<'info, System>,
    payer: &AccountInfo<'info>,
    owner: &AccountInfo<'info>,
    (asset_bump, authority_bump, record_bump): (u8, u8, u8),
    window: u32,
    draw: u8,
    number: u32,
) -> Result<()> {
    let index = draws::draw_index(window, draw);
    require!(ticket.draw == index, ZiranError::WrongDraw);
    require!(record.in_use && record.draw == index, ZiranError::WrongDraw);
    require!(record.roll_captured, ZiranError::NoRollYet);
    require!(draws::is_winner(&record.roll, record.tickets, record.winners, ticket.number), ZiranError::NotAWinner);
    require!(number == ledger.nft_count + 1, ZiranError::WrongNumber);
    let (chapter, _) = schedule::chapter_of(window).ok_or(ZiranError::NoSuchDraw)?;
    let chapters = links::chapters_uri().ok_or(ZiranError::LinkNotReady)?;

    let number_bytes = number.to_le_bytes();
    let asset_seeds: &[&[u8]] = &[NFT_SEED, &number_bytes, &[asset_bump]];
    let authority_seeds: &[&[u8]] = &[NFT_AUTHORITY_SEED, &[authority_bump]];
    CreateV2CpiBuilder::new(&core_program.to_account_info())
        .asset(&asset.to_account_info())
        .collection(Some(&collection.to_account_info()))
        .authority(Some(&nft_authority.to_account_info()))
        .payer(payer)
        .owner(Some(owner))
        .system_program(&system_program.to_account_info())
        .data_state(DataState::AccountState)
        .name(links::nft_name(chapter, number))
        .uri(links::nft_uri(chapters, chapter))
        .invoke_signed(&[asset_seeds, authority_seeds])?;

    let now = Clock::get()?.unix_timestamp;
    let r = nft_record;
    r.asset = asset.key();
    r.number = number;
    r.chapter = chapter;
    r.window = window;
    r.draw = draw;
    r.minted_at = now;
    r.last_holder = owner.key();
    r.held_since = now;
    r.bump = record_bump;
    r.seat = crate::state::Seat::default();
    r.totals = crate::state::NftTotals::default();
    r.burned_at = 0;
    r.transmuted_at = 0;
    ledger.nft_count = number;
    record.minted += 1;
    msg!("NFT #{} minted: chapter {}, window {}, draw {}", number, chapter, window, draw);
    Ok(())
}
