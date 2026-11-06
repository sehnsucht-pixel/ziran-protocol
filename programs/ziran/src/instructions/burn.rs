use anchor_lang::prelude::*;
use mpl_core::instructions::BurnV1CpiBuilder;

use crate::errors::ZiranError;
use crate::instructions::mint_nft::NFT_RECORD_SEED;
use crate::state::{Almanac, GenesisRecord, Ledger, NftRecord, NO_WINDOW};

/// Core's first byte for an account whose asset was burned: `Key::Uninitialized`. Core
/// leaves the address holding that one byte, its rent kept, so it can never be made again.
const CORE_BURNED_KEY: u8 = 0;
/// Core's first byte for a live asset (as `submit_proofs` reads it).
const CORE_ASSET_KEY: u8 = 1;

/// An NFT's holder burns it through the program (106C): Core destroys the asset (its rent
/// back to the holder), and the burn is counted, so every window closed from now on
/// divides its reward among one fewer NFT (106B). Counted only once its last seat's
/// window has closed (106E). Its record stays, lifetime totals and all; an unpaid last
/// seat can still be settled to its holder.
#[derive(Accounts)]
#[instruction(number: u32)]
pub struct BurnNft<'info> {
    #[account(mut)]
    pub holder: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac, has_one = collection)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    pub almanac: AccountLoader<'info, Almanac>,

    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    #[account(mut, seeds = [NFT_RECORD_SEED, &number.to_le_bytes()], bump = nft_record.bump, has_one = asset)]
    pub nft_record: Box<Account<'info, NftRecord>>,

    /// CHECK: the NFT; Core checks the holder owns it and burns it.
    #[account(mut, owner = mpl_core::ID @ ZiranError::NotACoreAsset)]
    pub asset: UncheckedAccount<'info>,

    /// CHECK: the collection, checked against the genesis record; Core updates its size.
    #[account(mut)]
    pub collection: UncheckedAccount<'info>,

    /// CHECK: Metaplex Core, checked by address.
    #[account(address = mpl_core::ID)]
    pub core_program: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

/// Anyone counts an NFT that was burned from its holder's wallet (106D): the program
/// checks the asset is really gone (Core's one-byte remains), then counts it once.
#[derive(Accounts)]
#[instruction(number: u32)]
pub struct RecordBurn<'info> {
    pub payer: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    pub almanac: AccountLoader<'info, Almanac>,

    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    #[account(mut, seeds = [NFT_RECORD_SEED, &number.to_le_bytes()], bump = nft_record.bump, has_one = asset)]
    pub nft_record: Box<Account<'info, NftRecord>>,

    /// CHECK: the NFT's address; read below to see that Core burned it.
    pub asset: UncheckedAccount<'info>,
}

#[event]
pub struct NftBurned {
    pub number: u32,
    /// Who burned it: the holder (`burn_nft`), or whoever counted a wallet burn (`record_burn`).
    pub by: Pubkey,
    /// Burned through the program, or from a wallet and counted afterwards.
    pub from_wallet: bool,
    /// NFTs burned in all, and those left.
    pub burned: u32,
    pub live: u32,
}

/// Whether the NFT's last seat lets its burn be counted now (106E): no seat yet, or a seat
/// in a window already closed - so the window it mined counted it, and no later one will.
fn seat_allows(record: &NftRecord, almanac: &AccountLoader<Almanac>) -> Result<()> {
    let w = record.seat.window;
    if w == NO_WINDOW {
        return Ok(());
    }
    let almanac = almanac.load()?;
    require!(almanac.entries[w as usize].closed_slot != 0, ZiranError::SeatStillOpen);
    Ok(())
}

/// Counts a burn on the record and the ledger.
fn count(record: &mut NftRecord, ledger: &mut Ledger, number: u32, by: Pubkey, from_wallet: bool) -> Result<()> {
    record.burned_at = Clock::get()?.unix_timestamp.max(1);
    ledger.burned = ledger.burned.checked_add(1).ok_or(ZiranError::NftBurned)?;
    let live = ledger.live_nfts();
    emit!(NftBurned { number, by, from_wallet, burned: ledger.burned, live });
    msg!("NFT #{} burned{}; {} burned, {} left", number, if from_wallet { " from its wallet" } else { "" }, ledger.burned, live);
    Ok(())
}

pub fn burn_nft_handler(ctx: Context<BurnNft>, number: u32) -> Result<()> {
    require!(ctx.accounts.nft_record.burned_at == 0, ZiranError::NftBurned);
    {
        let data = ctx.accounts.asset.try_borrow_data()?;
        require!(data.len() >= 33 && data[0] == CORE_ASSET_KEY, ZiranError::NotACoreAsset);
        require!(data[1..33] == ctx.accounts.holder.key().to_bytes(), ZiranError::NotTheHolder);
    }
    seat_allows(&ctx.accounts.nft_record, &ctx.accounts.almanac)?;

    let a = &ctx.accounts;
    BurnV1CpiBuilder::new(&a.core_program.to_account_info())
        .asset(&a.asset.to_account_info())
        .collection(Some(&a.collection.to_account_info()))
        .payer(&a.holder.to_account_info())
        .authority(Some(&a.holder.to_account_info()))
        .system_program(Some(&a.system_program.to_account_info()))
        .invoke()?;

    let by = ctx.accounts.holder.key();
    count(&mut ctx.accounts.nft_record, &mut ctx.accounts.ledger, number, by, false)
}

pub fn record_burn_handler(ctx: Context<RecordBurn>, number: u32) -> Result<()> {
    require!(ctx.accounts.nft_record.burned_at == 0, ZiranError::NftBurned);
    {
        let asset = &ctx.accounts.asset;
        let data = asset.try_borrow_data()?;
        // Core's remains: its own one-byte account marked burned (or, should Core ever
        // close it outright, nothing at all).
        let gone = (asset.owner == &mpl_core::ID && data.len() == 1 && data[0] == CORE_BURNED_KEY)
            || (data.is_empty() && asset.lamports() == 0);
        require!(gone, ZiranError::NotBurned);
    }
    seat_allows(&ctx.accounts.nft_record, &ctx.accounts.almanac)?;
    let by = ctx.accounts.payer.key();
    count(&mut ctx.accounts.nft_record, &mut ctx.accounts.ledger, number, by, true)
}
