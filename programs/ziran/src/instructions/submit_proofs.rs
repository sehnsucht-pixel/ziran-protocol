use anchor_lang::prelude::*;

use crate::constants::{SEAT_DIFFICULTY_BITS, SEAT_PROOF_CAP, SHARD_RING};
use crate::errors::ZiranError;
use crate::instructions::mint_nft::NFT_RECORD_SEED;
use crate::schedule;
use crate::seats;
use crate::instructions::submit_ticket::MINING_KEY_SEED;
use crate::state::{Almanac, GenesisRecord, MiningKey, NftRecord, Seat, Shard};

/// Core's mark for an asset account (its first byte).
const CORE_ASSET_KEY: u8 = 1;

/// The holder of an NFT submits proofs for its seat in the open window (76F-76I,
/// 84A-84G). The holder signs and pays the fee; the first NFT to need a shard account
/// pays its rent, once. Several submissions a window are fine, up to 50 proofs.
#[derive(Accounts)]
#[instruction(window: u32, number: u32, ring: u8, part: u8)]
pub struct SubmitProofs<'info> {
    #[account(mut)]
    pub holder: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    pub almanac: AccountLoader<'info, Almanac>,

    #[account(mut, seeds = [NFT_RECORD_SEED, &number.to_le_bytes()], bump = nft_record.bump, has_one = asset)]
    pub nft_record: Box<Account<'info, NftRecord>>,

    /// CHECK: the NFT; its owner is read from Core's account bytes below (84D).
    #[account(owner = mpl_core::ID @ ZiranError::NotACoreAsset)]
    pub asset: UncheckedAccount<'info>,

    #[account(
        init_if_needed,
        payer = holder,
        space = 8 + Shard::INIT_SPACE,
        seeds = [b"shard".as_ref(), &[ring], &[part]],
        bump,
    )]
    pub shard: Box<Account<'info, Shard>>,

    pub system_program: Program<'info, System>,
}

#[event]
pub struct ProofsSubmitted {
    pub window: u32,
    pub number: u32,
    pub holder: Pubkey,
    pub added: u8,
    pub proofs: u8,
}

pub fn submit_proofs_handler(
    ctx: Context<SubmitProofs>,
    window: u32,
    number: u32,
    ring: u8,
    part: u8,
    counters: Vec<u64>,
) -> Result<()> {
    let a = ctx.accounts;
    let holder = a.holder.key();
    prove(&a.genesis, &a.almanac, &mut a.nft_record, &a.asset, &mut a.shard, ctx.bumps.shard, holder, window, number, ring, part, counters)
}

/// The holder's mining key sends proofs for the holder's NFT (126H, 140A): the seat is the
/// holder's, as if they'd sent it; the NFT must still be theirs (140C - a sold one isn't);
/// the key pays the fee and a new shard's rent (140F).
#[derive(Accounts)]
#[instruction(window: u32, number: u32, ring: u8, part: u8)]
pub struct SubmitProofsByKey<'info> {
    #[account(mut)]
    pub key: Signer<'info>,

    /// CHECK: the wallet the key mines for, checked against the NFT's owner below; its
    /// mining-key record names this signer.
    pub holder: UncheckedAccount<'info>,

    #[account(seeds = [MINING_KEY_SEED, holder.key().as_ref()], bump = mining_key.bump, constraint = mining_key.key == key.key() @ ZiranError::NotTheMiningKey)]
    pub mining_key: Box<Account<'info, MiningKey>>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    pub almanac: AccountLoader<'info, Almanac>,

    #[account(mut, seeds = [NFT_RECORD_SEED, &number.to_le_bytes()], bump = nft_record.bump, has_one = asset)]
    pub nft_record: Box<Account<'info, NftRecord>>,

    /// CHECK: the NFT; its owner is read from Core's account bytes (84D).
    #[account(owner = mpl_core::ID @ ZiranError::NotACoreAsset)]
    pub asset: UncheckedAccount<'info>,

    #[account(init_if_needed, payer = key, space = 8 + Shard::INIT_SPACE, seeds = [b"shard".as_ref(), &[ring], &[part]], bump)]
    pub shard: Box<Account<'info, Shard>>,

    pub system_program: Program<'info, System>,
}

pub fn submit_proofs_by_key_handler(
    ctx: Context<SubmitProofsByKey>,
    window: u32,
    number: u32,
    ring: u8,
    part: u8,
    counters: Vec<u64>,
) -> Result<()> {
    let a = ctx.accounts;
    let holder = a.holder.key();
    prove(&a.genesis, &a.almanac, &mut a.nft_record, &a.asset, &mut a.shard, ctx.bumps.shard, holder, window, number, ring, part, counters)
}

/// A seat's checks and proofs, for the holder's own and the key's (141A).
#[allow(clippy::too_many_arguments)]
fn prove<'info>(
    g: &GenesisRecord,
    almanac: &AccountLoader<'info, Almanac>,
    record: &mut NftRecord,
    asset: &UncheckedAccount<'info>,
    sh: &mut Shard,
    shard_bump: u8,
    holder: Pubkey,
    window: u32,
    number: u32,
    ring: u8,
    part: u8,
    counters: Vec<u64>,
) -> Result<()> {
    require!(!counters.is_empty(), ZiranError::NoProofs);
    let now = Clock::get()?.unix_timestamp;
    let start = schedule::window_start(g.start_time, g.first_character, window).ok_or(ZiranError::NoSuchWindow)?;
    require!(now >= start, ZiranError::WindowNotStarted);
    require!(now < start + g.window_secs, ZiranError::WindowOver);
    let seed = {
        let almanac = almanac.load()?;
        let entry = &almanac.entries[window as usize];
        require!(entry.opened_slot != 0, ZiranError::WindowNotOpen);
        entry.seed
    };

    require!(record.burned_at == 0, ZiranError::NftBurned);
    // Who holds the NFT, read from Core's account: its kind, then its owner (84D).
    let asset_key = asset.key().to_bytes();
    {
        let data = asset.try_borrow_data()?;
        require!(data.len() >= 33 && data[0] == CORE_ASSET_KEY, ZiranError::NotACoreAsset);
        require!(data[1..33] == holder.to_bytes(), ZiranError::NotTheHolder);
    }
    require!(u32::from(ring) == window % SHARD_RING, ZiranError::WrongShard);
    require!(part == seats::shard_of(&asset_key), ZiranError::WrongShard);

    // The shard: reset when this ring position comes round to a new window.
    if !sh.in_use || sh.window != window {
        require!(!sh.in_use || sh.window < window, ZiranError::WrongShard);
        sh.in_use = true;
        sh.window = window;
        sh.seats = 0;
        sh.proofs = 0;
        sh.buckets = [0; crate::state::HASH_BUCKETS];
        sh.bump = shard_bump;
    }

    if record.seat.window != window {
        // The last seat must be paid first (79H, 85F).
        require!(record.seat.window == crate::state::NO_WINDOW || record.seat.settled, ZiranError::SettleFirst);
        // A new holder starts maturing from 50% (76E).
        if record.last_holder != holder {
            record.last_holder = holder;
            record.held_since = now;
        }
        // A new seat for this window.
        record.seat = Seat {
            window,
            holder,
            maturation: seats::maturation(record.held_since, now),
            shard: part,
            place: sh.seats,
            ..Seat::default()
        };
        sh.seats += 1;
    } else {
        // One wallet per seat per window (84F).
        require!(record.seat.holder == holder, ZiranError::SeatTaken);
    }

    let target = seats::character_hash(window);
    let seat = &mut record.seat;
    for c in counters.iter().copied() {
        require!(c >= seat.next_counter, ZiranError::CounterTooLow);
        require!(u16::from(seat.proofs) < SEAT_PROOF_CAP, ZiranError::SeatFull);
        let h = seats::proof_hash(&seed, &asset_key, c);
        require!(seats::first_bits_match(&h, &target, SEAT_DIFFICULTY_BITS), ZiranError::NotAProof);
        let byte = seats::win_byte(&h);
        seat.bytes[usize::from(seat.proofs)] = byte;
        // Counted by its first 6 bits, for the window's hash pool (120J).
        let b = &mut sh.buckets[crate::state::hash_bucket(byte)];
        *b = b.saturating_add(1);
        seat.proofs += 1;
        seat.next_counter = c.checked_add(1).ok_or(ZiranError::CounterTooLow)?;
    }
    sh.proofs += counters.len() as u32;

    emit!(ProofsSubmitted { window, number, holder, added: counters.len() as u8, proofs: seat.proofs });
    Ok(())
}
