use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;
use solana_sysvar::slot_hashes::PodSlotHashes;

use crate::errors::ZiranError;
use crate::schedule;
use crate::state::{Almanac, GenesisRecord, Ledger};

/// Anyone: records a window's seed once its start time has come (79D, 81B). Usually the
/// site does it the moment a window begins. The seed is the newest block hash at that
/// moment, mixed with the window's number; proofs can't be made before it exists.
///
/// Whoever opens a window picks the moment, and so the seed - harmless, because the seed
/// only stops hashing ahead. It never decides a win; the roll after the close does (79F).
#[derive(Accounts)]
pub struct OpenWindow<'info> {
    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(mut)]
    pub almanac: AccountLoader<'info, Almanac>,

    /// Its live NFTs are noted at the opening (141D), for a late close of the window before.
    #[account(seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,
}

#[event]
pub struct WindowOpened {
    pub window: u32,
    pub seed: [u8; 32],
    pub slot: u64,
}

pub fn open_window_handler(ctx: Context<OpenWindow>, window: u32) -> Result<()> {
    let g = &ctx.accounts.genesis;
    let clock = Clock::get()?;
    let start = schedule::window_start(g.start_time, g.first_character, window).ok_or(ZiranError::NoSuchWindow)?;
    require!(clock.unix_timestamp >= start, ZiranError::WindowNotStarted);
    require!(clock.unix_timestamp < start + g.window_secs, ZiranError::WindowOver);

    let mut almanac = ctx.accounts.almanac.load_mut()?;
    let entry = &mut almanac.entries[window as usize];
    require!(entry.opened_slot == 0, ZiranError::WindowAlreadyOpen);

    let newest = newest_block_hash()?;
    let seed = hashv(&[b"ziran-window-seed", &newest, &window.to_le_bytes()]).to_bytes();
    entry.seed = seed;
    entry.opened_slot = clock.slot;
    entry.opened_at = clock.unix_timestamp;
    // The NFTs alive as it opens - about when the window before ended (141D). Its own close
    // sets the count it pays by; until then this is what a late close of the window before
    // uses, so a close left for days doesn't share that window's pay among NFTs born since.
    entry.nft_count = ctx.accounts.ledger.live_nfts();

    emit!(WindowOpened { window, seed, slot: clock.slot });
    msg!("Window {} opened in slot {}", window, clock.slot);
    Ok(())
}

/// The newest entry of the SlotHashes sysvar: the hash of the most recent slot.
pub(crate) fn newest_block_hash() -> Result<[u8; 32]> {
    let pod = PodSlotHashes::fetch().map_err(|_| error!(ZiranError::SlotHashesUnavailable))?;
    let entries = pod.as_slice().map_err(|_| error!(ZiranError::SlotHashesUnavailable))?;
    let newest = entries.first().ok_or(ZiranError::SlotHashesUnavailable)?;
    Ok(newest.hash.to_bytes())
}
