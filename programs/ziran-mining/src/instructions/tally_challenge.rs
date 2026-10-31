//! False wallet tallies are punished (66E; decided 2026-10-30 as 68A-68C) - the same lean
//! way as false facts (fact_challenge.rs): nothing is checked, voted or paid for while
//! every tally is true.
//!
//! Anyone may challenge a confirmed tally while its record stands, with the same bond,
//! in one of two ways (68A):
//!
//! - **One entry:** the challenger points at one entry and proves it is in the tally
//!   against its fingerprint (merkle.rs). The jury looks up that one transaction - does
//!   it exist, did it succeed, did this wallet pay for it, did it land at this slot.
//! - **The whole tally:** no entry. Each juror gets the wallet's list from any indexer,
//!   checks it against the fingerprint, then checks every entry and that they are the
//!   wallet's first by slot. A list nobody can hand over counts as false.
//!
//! From there it is the fact challenge's path unchanged (68B, 68C): the jury is every
//! seasoned keeper on the duty list except the tally's vouchers (`vote_challenge`); at
//! 2/3 the bond goes back and every voucher loses its whole stake and is barred
//! (`slash_false_voucher`); not upheld in time, the bond is forfeit. Nothing is undone.
//!
//! The challenge record is the fact challenge's own (one per tally, at
//! [CHALLENGE_SEED, tally]): `fact` holds the tally's address, and `tx_signature` /
//! `landing_slot` hold the entry pointed at - all zeros for a whole-tally challenge.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::{CHALLENGE_BOND_LAMPORTS, MAX_FACT_VOTES, MIN_JURY};
use crate::errors::MiningError;
use crate::instructions::fact_challenge::{jury_size, seasoned_vouchers, CHALLENGE_SEED};
use crate::merkle;
use crate::state::{Challenge, ProtocolConfig, WalletTally};

/// One entry of a tally, as a challenger points at it (68A, kind 1).
#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct TallyEntry {
    pub index: u32,
    pub tx_signature: [u8; 64],
    pub landing_slot: u64,
    pub siblings: Vec<[u8; 32]>,
}

/// Whether `entry` is in `tally`: at a counted position, inside its slot range, and in
/// its fingerprint.
pub fn entry_in_tally(tally: &WalletTally, entry: &TallyEntry) -> bool {
    entry.landing_slot >= tally.first_slot
        && entry.landing_slot <= tally.last_slot
        && merkle::verify(&tally.root, merkle::leaf(&entry.tx_signature, entry.landing_slot), entry.index, tally.attempts, &entry.siblings)
}

#[derive(Accounts)]
pub struct ChallengeTally<'info> {
    /// Anyone (36A). Pays the record's deposit and the bond.
    #[account(mut)]
    pub challenger: Signer<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    /// The confirmed tally said to be false. (Only this program makes tally records.)
    pub tally: Box<Account<'info, WalletTally>>,

    #[account(seeds = [ziran_keeper::REGISTRY_SEED], bump = keeper_registry.bump, seeds::program = ziran_keeper::ID)]
    pub keeper_registry: Box<Account<'info, ziran_keeper::KeeperRegistry>>,

    /// One challenge per tally, of either kind.
    #[account(init, payer = challenger, space = 8 + Challenge::INIT_SPACE, seeds = [CHALLENGE_SEED, tally.key().as_ref()], bump)]
    pub challenge: Box<Account<'info, Challenge>>,

    pub system_program: Program<'info, System>,
    // remaining_accounts: the vouchers' keeper registrations, in vote order (as for facts).
}

pub fn challenge_tally_handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, ChallengeTally<'info>>,
    entry: Option<TallyEntry>,
) -> Result<()> {
    let tally = &ctx.accounts.tally;
    require!(tally.initialized && tally.consensus_finalized, MiningError::FactNotConfirmed);
    if let Some(e) = &entry {
        require!(entry_in_tally(tally, e), MiningError::BadProof);
    }
    let on_list = seasoned_vouchers(&tally.votes, ctx.remaining_accounts)?;
    let jury = jury_size(ctx.accounts.keeper_registry.seasoned_count, on_list);
    require!(jury >= MIN_JURY, MiningError::TooFewToJudge);

    system_program::transfer(
        CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            system_program::Transfer { from: ctx.accounts.challenger.to_account_info(), to: ctx.accounts.challenge.to_account_info() },
        ),
        CHALLENGE_BOND_LAMPORTS,
    )?;

    let mut vouchers = [Pubkey::default(); MAX_FACT_VOTES];
    vouchers[..tally.votes.len()].copy_from_slice(&tally.votes);
    let c = &mut ctx.accounts.challenge;
    c.fact = tally.key();
    c.challenger = ctx.accounts.challenger.key();
    c.window_index = tally.window_index;
    c.wallet = tally.wallet;
    (c.tx_signature, c.landing_slot) = match &entry {
        Some(e) => (e.tx_signature, e.landing_slot),
        None => ([0u8; 64], 0),
    };
    c.opened_in_window = ctx.accounts.config.next_window_index.saturating_sub(1);
    c.opened_at = Clock::get()?.unix_timestamp;
    c.vouchers = vouchers;
    c.vouchers_len = tally.votes.len() as u8;
    c.handled = 0;
    c.jury = jury;
    c.votes = 0;
    c.upheld = false;
    c.bond = CHALLENGE_BOND_LAMPORTS;
    c.bump = ctx.bumps.challenge;
    let config = &mut ctx.accounts.config;
    config.open_challenges = config.open_challenges.saturating_add(1);
    let c = &ctx.accounts.challenge;
    msg!(
        "Tally {} (window {}, wallet {}) challenged by {} - {}: {} keepers vouched, {} judge",
        c.fact,
        c.window_index,
        c.wallet,
        c.challenger,
        if entry.is_some() { "one entry" } else { "the whole tally" },
        c.vouchers_len,
        jury
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::Committee;

    fn tally_of(entries: &[([u8; 64], u64)]) -> (WalletTally, Vec<[u8; 32]>) {
        let leaves: Vec<[u8; 32]> = entries.iter().map(|(s, slot)| merkle::leaf(s, *slot)).collect();
        let t = WalletTally {
            initialized: true,
            window_index: 4,
            wallet: Pubkey::new_unique(),
            attempts: entries.len() as u32,
            root: merkle::root(&leaves).unwrap(),
            first_slot: entries[0].1,
            last_slot: entries[entries.len() - 1].1,
            votes: vec![],
            consensus_finalized: true,
            committee: Committee::Drawn,
            rent_payer: Pubkey::default(),
            bump: 0,
        };
        (t, leaves)
    }

    fn siblings(leaves: &[[u8; 32]], index: usize) -> Vec<[u8; 32]> {
        // The same walk as daemons/src/tally.ts `proof`.
        let (mut level, mut i, mut out) = (leaves.to_vec(), index, Vec::new());
        while level.len() > 1 {
            if i % 2 == 1 {
                out.push(level[i - 1]);
            } else if i + 1 < level.len() {
                out.push(level[i + 1]);
            }
            level = level
                .chunks(2)
                .map(|p| if p.len() == 2 { solana_sha256_hasher::hashv(&[&[1u8], &p[0], &p[1]]).to_bytes() } else { p[0] })
                .collect();
            i /= 2;
        }
        out
    }

    #[test]
    fn an_entry_of_the_tally_can_be_pointed_at_and_no_other() {
        let entries: Vec<([u8; 64], u64)> = (0..5u8).map(|k| ([k; 64], 100 + k as u64)).collect();
        let (t, leaves) = tally_of(&entries);
        let e = |i: usize, sig: [u8; 64], slot: u64| TallyEntry { index: i as u32, tx_signature: sig, landing_slot: slot, siblings: siblings(&leaves, i) };
        assert!(entry_in_tally(&t, &e(3, [3; 64], 103)));
        assert!(!entry_in_tally(&t, &e(3, [9; 64], 103))); // not the entry's signature
        assert!(!entry_in_tally(&t, &e(3, [3; 64], 104))); // not its slot
        assert!(!entry_in_tally(&t, &e(2, [3; 64], 103))); // not its position
    }
}
