//! ZIRAN minting - the only place ZIRAN is ever created. Every mint goes through
//! `mint_ziran`, which enforces the 100,000,000 ZIRAN total supply on-chain.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, MintTo, SetAuthority};

use crate::constants::ZIRAN_TOTAL_SUPPLY_UNITS;
use crate::errors::MiningError;
use crate::state::ProtocolConfig;

pub const MINT_AUTHORITY_SEED: &[u8] = b"mint_authority";

/// Mints `amount` ZIRAN base units to `to`, signed by the mint-authority PDA, refusing
/// anything that would push total supply past 100M ZIRAN.
pub fn mint_ziran<'info>(
    config: &mut ProtocolConfig,
    token_program: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    mint_authority: &AccountInfo<'info>,
    mint_authority_bump: u8,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let new_total = config
        .ziran_minted
        .checked_add(amount)
        .ok_or(MiningError::Overflow)?;
    require!(new_total <= ZIRAN_TOTAL_SUPPLY_UNITS, MiningError::SupplyCapExceeded);

    let seeds: &[&[u8]] = &[MINT_AUTHORITY_SEED, &[mint_authority_bump]];
    token::mint_to(
        CpiContext::new_with_signer(
            token_program.clone(),
            MintTo {
                mint: mint.clone(),
                to: to.clone(),
                authority: mint_authority.clone(),
            },
            &[seeds],
        ),
        amount,
    )?;
    config.ziran_minted = new_total;
    Ok(())
}

/// Permanently destroys the ZIRAN mint authority - no ZIRAN can ever be minted again.
/// Called once, when the last of the 5,288 windows is settled.
pub fn revoke_mint_authority<'info>(
    token_program: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    mint_authority: &AccountInfo<'info>,
    mint_authority_bump: u8,
) -> Result<()> {
    let seeds: &[&[u8]] = &[MINT_AUTHORITY_SEED, &[mint_authority_bump]];
    token::set_authority(
        CpiContext::new_with_signer(
            token_program.clone(),
            SetAuthority {
                current_authority: mint_authority.clone(),
                account_or_mint: mint.clone(),
            },
            &[seeds],
        ),
        token::spl_token::instruction::AuthorityType::MintTokens,
        None,
    )
}

/// PDA that signs settlement notices to ziran-treasury (step 4c-i-a, decision XX).
pub const TREASURY_NOTIFIER_SEED: &[u8] = b"treasury_notifier";

/// Which notice to send ziran-treasury (step 4e-i).
pub enum TreasuryNotice {
    EternalJourney,
    ChapterEnd,
}

/// Sends ziran-treasury an Eternal Journey notice, signed by the notifier PDA.
pub fn notify_treasury<'info>(
    notice: TreasuryNotice,
    treasury_program: &AccountInfo<'info>,
    treasury: &AccountInfo<'info>,
    notifier: &AccountInfo<'info>,
    notifier_bump: u8,
) -> Result<()> {
    let seeds: &[&[u8]] = &[TREASURY_NOTIFIER_SEED, &[notifier_bump]];
    let signer: &[&[&[u8]]] = &[seeds];
    let ctx = CpiContext::new_with_signer(
        treasury_program.clone(),
        ziran_treasury::cpi::accounts::RecordSettlement { notifier: notifier.clone(), treasury: treasury.clone() },
        signer,
    );
    match notice {
        TreasuryNotice::EternalJourney => ziran_treasury::cpi::record_eternal_journey(ctx),
        TreasuryNotice::ChapterEnd => ziran_treasury::cpi::record_chapter_end(ctx),
    }
}

/// Tells ziran-treasury a window has fully settled - all its ZIRAN minted - which allows
/// one pairing of the treasury's pending SOL and waiting-room ZIRAN into the pools.
pub fn notify_settlement<'info>(
    treasury_program: &AccountInfo<'info>,
    treasury: &AccountInfo<'info>,
    notifier: &AccountInfo<'info>,
    notifier_bump: u8,
) -> Result<()> {
    let seeds: &[&[u8]] = &[TREASURY_NOTIFIER_SEED, &[notifier_bump]];
    ziran_treasury::cpi::record_settlement(CpiContext::new_with_signer(
        treasury_program.clone(),
        ziran_treasury::cpi::accounts::RecordSettlement { notifier: notifier.clone(), treasury: treasury.clone() },
        &[seeds],
    ))
}
