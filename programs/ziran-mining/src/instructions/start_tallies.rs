use anchor_lang::prelude::*;

use crate::constants::PRACTICE_BUILD;
use crate::errors::MiningError;
use crate::state::ProtocolConfig;

/// 67F, practice-chain builds only: sets, once, the first window confirmed one wallet at
/// a time. Signed by the program's upgrade key, as an upgrade is; the window must still
/// be ahead. Older windows finish the per-transaction way (66G). A devnet or mainnet
/// build refuses it - there, every window is confirmed one wallet at a time from the first.
#[derive(Accounts)]
pub struct StartTallies<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ MiningError::TallyStartNotAllowed)]
    pub program: Program<'info, crate::program::ZiranMining>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ MiningError::TallyStartNotAllowed)]
    pub program_data: Account<'info, ProgramData>,
}

pub fn start_tallies_handler(ctx: Context<StartTallies>, from_window: u64) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(PRACTICE_BUILD && config.tally_from_window == u64::MAX, MiningError::TallyStartNotAllowed);
    require!(from_window >= config.next_window_index, MiningError::TallyStartNotAllowed);
    config.tally_from_window = from_window;
    msg!("Windows from {} are confirmed one wallet at a time (66A, 67F)", from_window);
    Ok(())
}
