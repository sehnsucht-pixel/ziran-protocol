use anchor_lang::prelude::*;
use anchor_spl::token::{self, spl_token::instruction::AuthorityType, Mint, SetAuthority, Token};

use crate::errors::ZiranError;
use crate::instructions::write_token_metadata::MINT_AUTHORITY_SEED;
use crate::state::GenesisRecord;

/// Anyone, once the final claim period is over (80G, 85H): ZIRAN's mint authority is
/// removed for good. No ZIRAN can ever be minted again.
#[derive(Accounts)]
pub struct RetireMint<'info> {
    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = ziran_mint)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(mut)]
    pub ziran_mint: Box<Account<'info, Mint>>,

    /// CHECK: this program's address holding ZIRAN's mint authority; it signs below.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
}

pub fn retire_mint_handler(ctx: Context<RetireMint>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(now >= ctx.accounts.genesis.claims_end_at, ZiranError::ClaimsStillOpen);
    let seeds: &[&[u8]] = &[MINT_AUTHORITY_SEED, &[ctx.bumps.mint_authority]];
    token::set_authority(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            SetAuthority {
                current_authority: ctx.accounts.mint_authority.to_account_info(),
                account_or_mint: ctx.accounts.ziran_mint.to_account_info(),
            },
            &[seeds],
        ),
        AuthorityType::MintTokens,
        None,
    )?;
    msg!("ZIRAN's mint authority removed: final supply {}", ctx.accounts.ziran_mint.supply);
    Ok(())
}
