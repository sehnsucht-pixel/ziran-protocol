use anchor_lang::prelude::*;
use anchor_spl::associated_token::{self, AssociatedToken};
use anchor_spl::token::{self, Mint, MintTo, Token};

use crate::errors::ZiranError;
use crate::instructions::mint_nft::NFT_RECORD_SEED;
use crate::instructions::write_token_metadata::MINT_AUTHORITY_SEED;
use crate::rewards;
use crate::state::{Almanac, GenesisRecord, Ledger, NftRecord, LOTTERY_DRAWN, NO_WINDOW};

/// Core's mark for an asset account (its first byte).
const CORE_ASSET_KEY: u8 = 1;
/// An SPL token account's size.
const TOKEN_ACCOUNT_LEN: usize = 165;

/// Pays an NFT's last seat (79H, 85C-85H): anyone may run it, the ZIRAN always going to
/// the seat's holder. If the holder has no ZIRAN account yet, only the holder or the NFT's
/// holder now may open it, paying its rent (120A): a helper or anyone else can't be made to
/// pay rent into someone's account. An NFT can't start a new seat until its last one is
/// settled; the site sends both together. A seat already settled is left as it is (120I), so
/// a transaction that settles it alongside other work doesn't fail if someone settled first.
#[derive(Accounts)]
#[instruction(number: u32)]
pub struct Settle<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac, has_one = ziran_mint)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    pub almanac: AccountLoader<'info, Almanac>,

    /// Counts what's been minted over the protocol's life, for the ceiling (120J).
    #[account(mut, seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,

    #[account(mut, seeds = [NFT_RECORD_SEED, &number.to_le_bytes()], bump = nft_record.bump, has_one = asset)]
    pub nft_record: Box<Account<'info, NftRecord>>,

    /// CHECK: the NFT, read for who holds it now (120A); it may have been burned since.
    pub asset: UncheckedAccount<'info>,

    /// CHECK: the seat's holder, who is paid.
    #[account(address = nft_record.seat.holder @ ZiranError::NotTheHolder)]
    pub seat_holder: UncheckedAccount<'info>,

    /// CHECK: the seat holder's ZIRAN account (its associated token address, by these seeds);
    /// opened below if it doesn't exist yet and the payer may open it (120A).
    #[account(
        mut,
        seeds = [seat_holder.key().as_ref(), token_program.key().as_ref(), ziran_mint.key().as_ref()],
        seeds::program = associated_token_program.key(),
        bump,
    )]
    pub holder_ziran: UncheckedAccount<'info>,

    #[account(mut)]
    pub ziran_mint: Box<Account<'info, Mint>>,

    /// CHECK: this program's address holding ZIRAN's mint authority; it signs below.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// Who holds the NFT now, if it still exists: Core's account bytes (84D).
fn current_holder(asset: &AccountInfo) -> Option<Pubkey> {
    if asset.owner != &mpl_core::ID {
        return None;
    }
    let data = asset.try_borrow_data().ok()?;
    if data.len() < 33 || data[0] != CORE_ASSET_KEY {
        return None;
    }
    Some(Pubkey::new_from_array(data[1..33].try_into().ok()?))
}

/// The holder's ZIRAN account, opened if it isn't yet - by the seat's holder or the NFT's
/// holder only (120A). An account at that address that isn't a live token account (closed,
/// or only sent SOL) counts as not opened.
fn ensure_holder_account(ctx: &Context<Settle>) -> Result<()> {
    let account = ctx.accounts.holder_ziran.to_account_info();
    if account.owner == &anchor_spl::token::ID && account.data_len() == TOKEN_ACCOUNT_LEN {
        // The associated address can only hold the holder's ZIRAN account; checked anyway.
        let data = account.try_borrow_data()?;
        require!(data[0..32] == ctx.accounts.ziran_mint.key().to_bytes(), ZiranError::NotTheHolder);
        require!(data[32..64] == ctx.accounts.seat_holder.key().to_bytes(), ZiranError::NotTheHolder);
        return Ok(());
    }
    let payer = ctx.accounts.payer.key();
    let may_open = payer == ctx.accounts.seat_holder.key()
        || current_holder(&ctx.accounts.asset.to_account_info()) == Some(payer);
    require!(may_open, ZiranError::HolderHasNoZiranAccount);
    associated_token::create(CpiContext::new(
        ctx.accounts.associated_token_program.to_account_info(),
        associated_token::Create {
            payer: ctx.accounts.payer.to_account_info(),
            associated_token: account,
            authority: ctx.accounts.seat_holder.to_account_info(),
            mint: ctx.accounts.ziran_mint.to_account_info(),
            system_program: ctx.accounts.system_program.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        },
    ))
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
    if seat.settled {
        // Someone settled it first (120I): nothing to do, and nothing to fail.
        msg!("NFT {}'s seat in window {} is already settled", number, seat.window);
        return Ok(());
    }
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
    // 120J: its share of the window's hash pool, shared among the window's matches.
    let pay = rewards::seat_pay(seat.proofs, matches, if won { e.seats } else { 0 }, seat.maturation, e.nft_count, e.proofs, e.matches);
    let paid = rewards::within_ceiling(pay, ctx.accounts.ledger.minted);
    if paid > 0 {
        ensure_holder_account(&ctx)?;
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
        ctx.accounts.ledger.minted = ctx.accounts.ledger.minted.saturating_add(paid);
    }
    // A hash win counts only where the pool was shared (120J): none if nothing matched.
    let matches = if e.matches == 0 { 0 } else { matches };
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
