//! ZIRAN's token metadata, carried over from the old program (43A-43D, 80D, 82B): the
//! name, ticker and link that wallets and explorers show.
//!
//! - Written through Metaplex Token Metadata, which every Solana wallet reads. Only the
//!   mint's authority may create it, and that authority is this program's address - so
//!   this instruction is the only way it can ever be written.
//! - Anyone may run it, once; they only pay the rent. Everything it writes is fixed in
//!   the program. A second run is refused: the metadata account exists.
//! - Locked: `is_mutable` is false, so nobody can change it afterwards.
//! - Not run on the local test chain (Token Metadata's source no longer builds with
//!   current tools - 82B); checked live on devnet, as in 43.

use anchor_lang::prelude::*;
use anchor_spl::metadata::mpl_token_metadata::types::DataV2;
use anchor_spl::metadata::{create_metadata_accounts_v3, CreateMetadataAccountsV3, Metadata};
use anchor_spl::token::Mint;

use crate::errors::ZiranError;
use crate::links::{token_uri, TOKEN_NAME, TOKEN_SYMBOL};
use crate::state::GenesisRecord;

pub const MINT_AUTHORITY_SEED: &[u8] = b"mint_authority";

#[derive(Accounts)]
pub struct WriteTokenMetadata<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = ziran_mint)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    pub ziran_mint: Box<Account<'info, Mint>>,

    /// CHECK: this program's address that holds ZIRAN's mint authority; it signs below.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,

    /// CHECK: Metaplex's metadata account for the mint, at its own address; Metaplex
    /// creates and checks it (and refuses if it already exists).
    #[account(
        mut,
        seeds = [b"metadata", token_metadata_program.key().as_ref(), ziran_mint.key().as_ref()],
        bump,
        seeds::program = token_metadata_program.key(),
    )]
    pub metadata: UncheckedAccount<'info>,

    pub token_metadata_program: Program<'info, Metadata>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

pub fn write_token_metadata_handler(ctx: Context<WriteTokenMetadata>) -> Result<()> {
    let uri = token_uri();
    require!(!uri.is_empty(), ZiranError::LinkNotReady);

    let a = &ctx.accounts;
    let seeds: &[&[u8]] = &[MINT_AUTHORITY_SEED, &[ctx.bumps.mint_authority]];
    create_metadata_accounts_v3(
        CpiContext::new_with_signer(
            a.token_metadata_program.to_account_info(),
            CreateMetadataAccountsV3 {
                metadata: a.metadata.to_account_info(),
                mint: a.ziran_mint.to_account_info(),
                mint_authority: a.mint_authority.to_account_info(),
                payer: a.payer.to_account_info(),
                update_authority: a.mint_authority.to_account_info(),
                system_program: a.system_program.to_account_info(),
                rent: a.rent.to_account_info(),
            },
            &[seeds],
        ),
        DataV2 {
            name: TOKEN_NAME.to_string(),
            symbol: TOKEN_SYMBOL.to_string(),
            uri: uri.to_string(),
            seller_fee_basis_points: 0,
            creators: None,
            collection: None,
            uses: None,
        },
        false, // is_mutable: locked for good
        true,  // the update authority signs (it is the mint authority)
        None,
    )?;
    msg!("ZIRAN's token metadata written and locked: {} / {} / {}", TOKEN_NAME, TOKEN_SYMBOL, uri);
    Ok(())
}
