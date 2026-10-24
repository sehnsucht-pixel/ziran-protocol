use anchor_lang::prelude::*;

use crate::constants::{MAX_FACT_VOTES, TOTAL_CHARACTERS};
use crate::errors::MiningError;
use crate::state::{MiningWindow, ProtocolConfig, ProtocolPhase, WindowStatus};
use crate::timing::{chapter_position, window_target};

/// TEST BUILDS ONLY (step 4e-i; Claude's call, flagged to the dev 2026-09-27).
///
/// Reaching the end of Genesis for real takes 5,288 windows - days, even with 60-second
/// test windows - so the Eternal Journey could otherwise only be unit-tested. This
/// jumps the window counter forward, as if every skipped window had opened, closed
/// and settled with nobody mining, by writing one settled "stub" window at
/// `stub_index` (carrying the previous window's keepers, so the next one can open
/// normally). In a production build it always fails (`TestOnly`); the `test-timing`
/// build that allows it must never be deployed, and the genesis record says publicly
/// which kind of build it is.
///
/// Rules: no window open, every opened window settled, `previous_index` is the last
/// window. In Genesis the jump stops at least one window short of the end, so the
/// real last-window path (the switch into the Eternal Journey) is what the tests run.
#[derive(Accounts)]
#[instruction(previous_index: u64, stub_index: u64)]
pub struct TestFastForward<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,
    #[account(seeds = [b"window", previous_index.to_le_bytes().as_ref()], bump = previous.bump)]
    pub previous: Box<Account<'info, MiningWindow>>,
    #[account(
        init,
        payer = payer,
        space = 8 + MiningWindow::INIT_SPACE,
        seeds = [b"window", stub_index.to_le_bytes().as_ref()],
        bump,
    )]
    pub stub: Box<Account<'info, MiningWindow>>,
    pub system_program: Program<'info, System>,
}

pub fn test_fast_forward_handler(ctx: Context<TestFastForward>, previous_index: u64, stub_index: u64) -> Result<()> {
    #[cfg(not(feature = "test-timing"))]
    {
        let _ = (ctx, previous_index, stub_index);
        return err!(MiningError::TestOnly);
    }
    #[cfg(feature = "test-timing")]
    {
        let a = ctx.accounts;
        let config = &mut a.config;
        require!(!config.window_open, MiningError::NotAllSettled);
        require!(u64::from(config.windows_settled) == config.next_window_index, MiningError::NotAllSettled);
        require!(previous_index + 1 == config.next_window_index, MiningError::WindowMismatch);
        require!(a.previous.status == WindowStatus::Settled, MiningError::NotAllSettled);
        require!(stub_index >= config.next_window_index, MiningError::WindowMismatch);
        let eternal = config.phase == ProtocolPhase::EternalJourney;
        let total = u64::from(TOTAL_CHARACTERS);
        if eternal {
            require!(stub_index >= total, MiningError::WindowMismatch);
        } else {
            require!(config.phase == ProtocolPhase::Genesis, MiningError::NotInGenesis);
            require!(stub_index + 2 <= total, MiningError::WindowMismatch);
        }

        let now = Clock::get()?;
        let target = window_target(stub_index);
        let (chapter, _) = chapter_position(target).ok_or(MiningError::Overflow)?;
        let on_duty = a.previous.on_duty().to_vec();
        let s = &mut a.stub;
        s.window_index = stub_index;
        s.status = WindowStatus::Settled;
        s.ceremonial = eternal;
        s.chapter = chapter;
        s.target_character_index = target;
        s.opened_at_slot = now.slot;
        s.opened_at = now.unix_timestamp;
        s.closes_at = now.unix_timestamp;
        s.closed_at_slot = now.slot;
        s.closed_at = now.unix_timestamp;
        let mut rotation = [Pubkey::default(); MAX_FACT_VOTES];
        rotation[..on_duty.len()].copy_from_slice(&on_duty);
        s.rotation = rotation;
        s.rotation_len = on_duty.len() as u8;
        s.rotation_drawn = true;
        s.bump = ctx.bumps.stub;
        s.rent_payer = a.payer.key();
        s.facts_open = 0;
        s.participations_open = 0;

        let next = stub_index + 1;
        let settled = u32::try_from(next).map_err(|_| MiningError::Overflow)?;
        config.next_window_index = next;
        config.windows_settled = settled;
        if !eternal {
            config.characters_revealed = settled;
            config.genesis_windows_settled = settled;
        }
        config.next_window_earliest_at = now.unix_timestamp;
        msg!("TEST: fast-forwarded to window {} (character {})", next, window_target(next));
        Ok(())
    }
}

/// TEST BUILDS ONLY (39U; Claude's call, flagged): moves Genesis' start back by the
/// first year, so the suite can test what comes after it (the wind-down's three ways
/// in; ziran-governance's emergency lane closes with it). In a production build it always
/// fails (`TestOnly`).
#[derive(Accounts)]
pub struct TestEndFirstYear<'info> {
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,
}

pub fn test_end_first_year_handler(ctx: Context<TestEndFirstYear>) -> Result<()> {
    #[cfg(not(feature = "test-timing"))]
    {
        let _ = ctx;
        return err!(MiningError::TestOnly);
    }
    #[cfg(feature = "test-timing")]
    {
        let config = &mut ctx.accounts.config;
        require!(config.genesis_starts_at != 0, MiningError::NotInGenesis);
        config.genesis_starts_at = config.genesis_starts_at.saturating_sub(crate::constants::FIRST_YEAR_SECS);
        msg!("TEST BUILD: Genesis' start moved back a year, to {}", config.genesis_starts_at);
        Ok(())
    }
}
