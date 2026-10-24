//! ZIRAN's token metadata (43A-43D, dev 2026-10-15): the name, ticker and the link to
//! its logo and description that wallets and explorers show.
//!
//! - Written through Metaplex Token Metadata, which every Solana wallet reads. Only the
//!   mint's authority may create it, and that authority is this program's PDA - so this
//!   instruction is the only way it can ever be written.
//! - Permissionless and one-time: whoever runs it only pays the rent. Everything it writes
//!   is fixed in the program - the name and ticker below, and the link, which the build
//!   reads from deploy/token/metadata-uri.txt (filled by deploy/token/upload-metadata.ts,
//!   committed, then built). A second run is refused: the metadata account exists.
//! - Locked (43C): `is_mutable` is false, so nobody - not this program, not governance -
//!   can change it afterwards.
//! - The link points at permanent Arweave storage (43B), the same file on devnet and mainnet.

use anchor_lang::prelude::*;
use anchor_spl::metadata::mpl_token_metadata::types::DataV2;
use anchor_spl::metadata::{create_metadata_accounts_v3, CreateMetadataAccountsV3, Metadata};
use anchor_spl::token::Mint;

use crate::errors::MiningError;
use crate::state::ProtocolConfig;
use crate::token::MINT_AUTHORITY_SEED;

/// The token's name (43D).
pub const TOKEN_NAME: &str = "Ziran Protocol";
/// The ticker (24F, settled 2026-10-09): 自然.
pub const TOKEN_SYMBOL: &str = "ZIRAN";
/// The link to the metadata file on Arweave, fixed at build time (43B). Empty until the
/// upload has been made; the instruction then refuses.
pub const TOKEN_METADATA_URI_FILE: &str = include_str!("../../../../deploy/token/metadata-uri.txt");

/// The link as written: the file's text without surrounding whitespace.
pub fn token_metadata_uri() -> &'static str {
    TOKEN_METADATA_URI_FILE.trim()
}

#[derive(Accounts)]
pub struct WriteTokenMetadata<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(seeds = [b"config"], bump = config.bump, has_one = ziran_mint)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    pub ziran_mint: Box<Account<'info, Mint>>,

    /// CHECK: this program's PDA, the ZIRAN mint's authority; it signs below.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,

    /// CHECK: Metaplex's metadata account for the mint, at its own PDA; Metaplex creates
    /// and checks it (and refuses if it already exists).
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
    let uri = token_metadata_uri();
    require!(!uri.is_empty(), MiningError::TokenMetadataNotReady);

    let a = &ctx.accounts;
    let bump = ctx.bumps.mint_authority;
    let seeds: &[&[u8]] = &[MINT_AUTHORITY_SEED, &[bump]];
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
        false, // is_mutable: locked for good (43C)
        true,  // the update authority signs (it is the mint authority PDA)
        None,  // no collection details
    )?;
    msg!("ZIRAN's token metadata written and locked: {} / {} / {}", TOKEN_NAME, TOKEN_SYMBOL, uri);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn name_and_ticker_fit_metaplex_limits() {
        // Metaplex: name at most 32 bytes, symbol 10, link 200.
        assert!(TOKEN_NAME.len() <= 32);
        assert!(TOKEN_SYMBOL.len() <= 10);
        assert!(token_metadata_uri().len() <= 200);
        assert_eq!((TOKEN_NAME, TOKEN_SYMBOL), ("Ziran Protocol", "ZIRAN"));
    }

    #[test]
    fn the_link_is_empty_or_a_permanent_arweave_link() {
        let uri = token_metadata_uri();
        assert!(uri.is_empty() || (uri.starts_with("https://arweave.net/") && !uri.contains(char::is_whitespace)));
    }
}
