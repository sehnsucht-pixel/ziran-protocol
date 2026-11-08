use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, Token, TokenAccount};
use mpl_core::instructions::UpdateV1CpiBuilder;

use crate::constants::TRANSMUTE_COST_UNITS;
use crate::errors::ZiranError;
use crate::instructions::initialize::NFT_AUTHORITY_SEED;
use crate::instructions::mint_nft::NFT_RECORD_SEED;
use crate::links;
use crate::schedule;
use crate::state::{GenesisRecord, Ledger, NftRecord};

/// Core's first byte for a live asset (as `burn_nft` and `submit_proofs` read it).
const CORE_ASSET_KEY: u8 = 1;

/// An NFT's holder transmutes it (116A-116F): once its chapter is complete, they burn
/// `TRANSMUTE_COST_UNITS` of ZIRAN - nobody receives it - and the NFT's link moves to its
/// chapter's opened art. Once per NFT, one-way; it stays with the NFT through any sale.
/// Mining, pay and seats don't change.
#[derive(Accounts)]
#[instruction(number: u32)]
pub struct Transmute<'info> {
    #[account(mut)]
    pub holder: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = collection, has_one = ziran_mint)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    #[account(mut, seeds = [NFT_RECORD_SEED, &number.to_le_bytes()], bump = nft_record.bump, has_one = asset)]
    pub nft_record: Box<Account<'info, NftRecord>>,

    /// CHECK: the NFT; its holder is read below, and Core updates its link.
    #[account(mut, owner = mpl_core::ID @ ZiranError::NotACoreAsset)]
    pub asset: UncheckedAccount<'info>,

    /// CHECK: the collection, checked against the genesis record.
    #[account(mut)]
    pub collection: UncheckedAccount<'info>,

    /// CHECK: the collection's update authority, an address of this program; it signs.
    #[account(seeds = [NFT_AUTHORITY_SEED], bump)]
    pub nft_authority: UncheckedAccount<'info>,

    /// The holder's ZIRAN, which the cost is burned from.
    #[account(mut, token::mint = ziran_mint, token::authority = holder)]
    pub holder_ziran: Box<Account<'info, TokenAccount>>,

    #[account(mut)]
    pub ziran_mint: Box<Account<'info, Mint>>,

    /// CHECK: Metaplex Core, checked by address.
    #[account(address = mpl_core::ID)]
    pub core_program: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[event]
pub struct NftTransmuted {
    pub number: u32,
    pub chapter: u8,
    pub holder: Pubkey,
    /// ZIRAN burned, in base units.
    pub burned: u64,
    /// NFTs transmuted in all.
    pub transmuted: u32,
}

pub fn transmute_handler(ctx: Context<Transmute>, number: u32) -> Result<()> {
    let record = &ctx.accounts.nft_record;
    require!(record.burned_at == 0, ZiranError::NftBurned);
    require!(record.transmuted_at == 0, ZiranError::AlreadyTransmuted);
    {
        let data = ctx.accounts.asset.try_borrow_data()?;
        require!(data.len() >= 33 && data[0] == CORE_ASSET_KEY, ZiranError::NotACoreAsset);
        require!(data[1..33] == ctx.accounts.holder.key().to_bytes(), ZiranError::NotTheHolder);
    }
    let now = Clock::get()?.unix_timestamp;
    let g = &ctx.accounts.genesis;
    let chapter = record.chapter;
    require!(schedule::chapter_complete(g.start_time, g.first_character, chapter, now), ZiranError::ChapterNotComplete);
    let transmuted = links::transmuted_uri().ok_or(ZiranError::LinkNotReady)?;

    let a = &ctx.accounts;
    // The cost, burned: the supply falls by it, and nobody is paid.
    token::burn(
        CpiContext::new(
            a.token_program.to_account_info(),
            Burn { mint: a.ziran_mint.to_account_info(), from: a.holder_ziran.to_account_info(), authority: a.holder.to_account_info() },
        ),
        TRANSMUTE_COST_UNITS,
    )?;
    // The NFT's link to its chapter's opened art; its name stays.
    let authority_seeds: &[&[u8]] = &[NFT_AUTHORITY_SEED, &[ctx.bumps.nft_authority]];
    UpdateV1CpiBuilder::new(&a.core_program.to_account_info())
        .asset(&a.asset.to_account_info())
        .collection(Some(&a.collection.to_account_info()))
        .payer(&a.holder.to_account_info())
        .authority(Some(&a.nft_authority.to_account_info()))
        .system_program(&a.system_program.to_account_info())
        .new_uri(links::nft_uri(transmuted, chapter))
        .invoke_signed(&[authority_seeds])?;

    let holder = ctx.accounts.holder.key();
    ctx.accounts.nft_record.transmuted_at = now.max(1);
    let ledger = &mut ctx.accounts.ledger;
    ledger.transmuted = ledger.transmuted.saturating_add(1);
    ledger.transmute_burned = ledger.transmute_burned.saturating_add(TRANSMUTE_COST_UNITS);
    emit!(NftTransmuted { number, chapter, holder, burned: TRANSMUTE_COST_UNITS, transmuted: ledger.transmuted });
    msg!("NFT #{} transmuted (chapter {}): {} ZIRAN base units burned", number, chapter, TRANSMUTE_COST_UNITS);
    Ok(())
}
