use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, MintTo, Token, TokenAccount};

use crate::errors::ZiranError;
use crate::instructions::mint_nft::NFT_RECORD_SEED;
use crate::instructions::write_token_metadata::MINT_AUTHORITY_SEED;
use crate::rewards;
use crate::state::{Almanac, GenesisRecord, NftRecord, LOTTERY_DRAWN, NO_WINDOW};

/// Pays an NFT's last seat (79H, 85C-85H): anyone may run it, the ZIRAN always going to
/// the seat's holder. Whoever runs it covers the holder's ZIRAN account if they don't
/// have one yet. An NFT can't start a new seat until its last one is settled; the site
/// sends both together.
#[derive(Accounts)]
#[instruction(number: u32)]
pub struct Settle<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac, has_one = ziran_mint)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    pub almanac: AccountLoader<'info, Almanac>,

    #[account(mut, seeds = [NFT_RECORD_SEED, &number.to_le_bytes()], bump = nft_record.bump)]
    pub nft_record: Box<Account<'info, NftRecord>>,

    /// CHECK: the seat's holder, who is paid.
    #[account(address = nft_record.seat.holder @ ZiranError::NotTheHolder)]
    pub seat_holder: UncheckedAccount<'info>,

    #[account(
        init_if_needed,
        payer = payer,
        associated_token::mint = ziran_mint,
        associated_token::authority = seat_holder,
    )]
    pub holder_ziran: Box<Account<'info, TokenAccount>>,

    #[account(mut)]
    pub ziran_mint: Box<Account<'info, Mint>>,

    /// CHECK: this program's address holding ZIRAN's mint authority; it signs below.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[event]
pub struct SeatSettled {
    pub number: u32,
    pub window: u32,
    pub holder: Pubkey,
    pub proofs: u8,
    pub matches: u8,
    pub lottery: bool,
    pub paid: u64,
}

pub fn settle_handler(ctx: Context<Settle>, number: u32) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(now < ctx.accounts.genesis.claims_end_at, ZiranError::ClaimsOver);
    let seat = ctx.accounts.nft_record.seat.clone();
    require!(seat.window != NO_WINDOW, ZiranError::NoSeat);
    require!(!seat.settled, ZiranError::AlreadySettled);
    let e = ctx.accounts.almanac.load()?.entries[seat.window as usize];
    require!(e.roll_captured == 1, ZiranError::NoRollYet);

    // 115A: a window whose roll aged out pays participation only.
    let (matches, won) = rewards::seat_outcome(
        &seat.bytes[..usize::from(seat.proofs)],
        e.roll_byte,
        e.rearms != 0,
        e.lottery == LOTTERY_DRAWN,
        e.lottery_shard == seat.shard && e.lottery_place == seat.place,
    );
    let pay = rewards::seat_pay(seat.proofs, matches, if won { e.seats } else { 0 }, seat.maturation, e.nft_count);
    let paid = rewards::within_ceiling(pay, ctx.accounts.ziran_mint.supply);
    if paid > 0 {
        let seeds: &[&[u8]] = &[MINT_AUTHORITY_SEED, &[ctx.bumps.mint_authority]];
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.ziran_mint.to_account_info(),
                    to: ctx.accounts.holder_ziran.to_account_info(),
                    authority: ctx.accounts.mint_authority.to_account_info(),
                },
                &[seeds],
            ),
            paid,
        )?;
    }
    let r = &mut ctx.accounts.nft_record;
    r.seat.settled = true;
    // Its lifetime record (93B).
    r.totals.paid = r.totals.paid.saturating_add(paid);
    r.totals.seats = r.totals.seats.saturating_add(1);
    r.totals.proofs = r.totals.proofs.saturating_add(u64::from(seat.proofs));
    r.totals.hash_wins = r.totals.hash_wins.saturating_add(u32::from(matches));
    r.totals.lottery_wins = r.totals.lottery_wins.saturating_add(u32::from(won));
    emit!(SeatSettled { number, window: seat.window, holder: seat.holder, proofs: seat.proofs, matches, lottery: won, paid });
    Ok(())
}
