use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::{MATURATION_ONE, TOTAL_CHARACTERS};
use crate::errors::MiningError;
use crate::rewards::participation_score;
use crate::state::{MiningWindow, Participation, ProtocolConfig, WindowStatus};
use crate::token::{mint_ziran, notify_settlement, revoke_mint_authority, MINT_AUTHORITY_SEED, TREASURY_NOTIFIER_SEED};

/// Pays one wallet its reward for one window - automatically, no claiming
/// (dev, 2026-09-22). Keepers crank this for every participant; it's permissionless
/// and deterministic, so anyone can, and nobody can pay a wallet twice (the
/// participation record is closed here, refunding its rent to whoever created it).
///
/// Reward (ARCHITECTURE.md §1.6):
/// - hash winner: an equal share of the hash pool;
/// - otherwise: participation pool × attempts^0.7 / total score;
/// - plus the whole lottery pool if this wallet was drawn.
///
/// All of it is scaled by the wallet's maturation (as of its latest confirmed attempt
/// in the window). The matured part is minted to the wallet's ZIRAN account; the
/// unmatured remainder to the treasury.
///
/// When the last participant is paid, any rounding dust goes to the treasury, so the
/// window's full character reward is minted exactly, and ziran-treasury is notified so
/// the window's ZIRAN can be paired (step 4c-i-a). When the last of all 5,288
/// windows settles, the ZIRAN mint authority is destroyed forever.
///
/// A participation record that never reached consensus (a fact that didn't get 2/3
/// of keeper votes) earns nothing; calling this after finalization just closes it.
#[derive(Accounts)]
pub struct DistributeReward<'info> {
    /// Whoever cranks the payout (normally a keeper). Pays for the wallet's ZIRAN
    /// account only if the wallet closed the one created at blessing.
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    #[account(
        mut,
        seeds = [b"window", participation.window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,

    #[account(
        mut,
        close = rent_payer,
        seeds = [
            b"participation",
            participation.window_index.to_le_bytes().as_ref(),
            participation.wallet.as_ref(),
        ],
        bump = participation.bump,
    )]
    pub participation: Box<Account<'info, Participation>>,

    /// CHECK: receives the participation record's rent refund; must be its payer.
    #[account(mut, address = participation.rent_payer)]
    pub rent_payer: UncheckedAccount<'info>,

    /// CHECK: the rewarded wallet; only its address is used, to find its ZIRAN account.
    #[account(address = participation.wallet)]
    pub wallet: UncheckedAccount<'info>,

    /// CHECK: the wallet's own ZIRAN account - its associated token account, checked by
    /// address in the handler. Made if the wallet closed it. If the wallet has handed it
    /// to another owner (classic SPL Token allows that), it can't be paid there: its
    /// matured share goes to the treasury instead, and the window still settles (39H).
    #[account(mut)]
    pub wallet_ziran: UncheckedAccount<'info>,

    #[account(mut, address = config.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,

    #[account(mut, address = config.treasury_ziran)]
    pub treasury_ziran: Box<Account<'info, TokenAccount>>,

    /// CHECK: PDA; signs ZIRAN mints.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,

    /// CHECK: ziran-treasury's record; validated by ziran-treasury (settlement notice).
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs settlement notices.
    #[account(seeds = [TREASURY_NOTIFIER_SEED], bump)]
    pub treasury_notifier: UncheckedAccount<'info>,
    pub treasury_program: Program<'info, ziran_treasury::program::ZiranTreasury>,

    /// Counted work (decision 17A), both or neither: a keeper that signs as `worker`
    /// and passes its own work record has this transaction counted toward its fee
    /// refund. Anyone else leaves both out and the step runs just the same.
    pub worker: Option<Signer<'info>>,
    #[account(mut)]
    pub work: Option<Account<'info, crate::instructions::keeper_work::KeeperWork>>,
}

/// The wallet's gross (pre-maturation) reward for the window.
pub(crate) fn gross_reward(window: &MiningWindow, p: &Participation) -> Result<u64> {
    let mut gross: u128 = 0;
    if p.won {
        gross += u128::from(window.hash_pool) / u128::from(window.hash_winners.max(1));
    } else if let Some(share) = (u128::from(window.participation_pool)
        * u128::from(participation_score(p.attempts)))
    .checked_div(window.total_score)
    {
        gross += share;
    }
    if p.participant_index == window.lottery_winner_index {
        gross += u128::from(window.lottery_pool);
    }
    u64::try_from(gross).map_err(|_| error!(MiningError::Overflow))
}

pub fn distribute_reward_handler(ctx: Context<DistributeReward>) -> Result<()> {
    let accounts = ctx.accounts;
    // The record closes here, counted or not (item 16 of the review).
    accounts.window.participations_open = accounts.window.participations_open.saturating_sub(1);
    let window = &mut accounts.window;
    let participation = &accounts.participation;

    if !participation.counted {
        // Never reached consensus: no reward, just close the record (and refund its
        // rent) once the window's facts are locked.
        require!(
            matches!(
                window.status,
                WindowStatus::Finalized | WindowStatus::Distributing | WindowStatus::Settled
            ),
            MiningError::WindowNotDistributing
        );
        return Ok(());
    }
    require!(
        window.status == WindowStatus::Distributing,
        MiningError::WindowNotDistributing
    );

    // 39H: the wallet's own ZIRAN account, made if it isn't there; if it now belongs to
    // someone else, the wallet can't be paid, and its matured share is unclaimed.
    let wallet_ziran = accounts.wallet_ziran.to_account_info();
    require_keys_eq!(
        wallet_ziran.key(),
        anchor_spl::associated_token::get_associated_token_address(&accounts.wallet.key(), &accounts.ziran_mint.key()),
        MiningError::WrongTokenAccount
    );
    if wallet_ziran.owner != &anchor_spl::token::ID || wallet_ziran.data_is_empty() {
        anchor_spl::associated_token::create_idempotent(CpiContext::new(
            accounts.associated_token_program.to_account_info(),
            anchor_spl::associated_token::Create {
                payer: accounts.payer.to_account_info(),
                associated_token: wallet_ziran.clone(),
                authority: accounts.wallet.to_account_info(),
                mint: accounts.ziran_mint.to_account_info(),
                system_program: accounts.system_program.to_account_info(),
                token_program: accounts.token_program.to_account_info(),
            },
        ))?;
    }
    let payable = {
        let data = wallet_ziran.try_borrow_data()?;
        TokenAccount::try_deserialize(&mut &data[..]).map(|t| t.owner == accounts.wallet.key()).unwrap_or(false)
    };

    let gross = gross_reward(window, participation)?;
    let matured = u64::try_from(
        u128::from(gross) * u128::from(participation.maturation.min(MATURATION_ONE))
            / u128::from(MATURATION_ONE),
    )
    .map_err(|_| error!(MiningError::Overflow))?;
    let unmatured = gross - matured;

    let config = &mut accounts.config;
    let token_program = accounts.token_program.to_account_info();
    let mint = accounts.ziran_mint.to_account_info();
    let authority = accounts.mint_authority.to_account_info();
    let treasury = accounts.treasury_ziran.to_account_info();
    let bump = ctx.bumps.mint_authority;

    if payable {
        mint_ziran(config, &token_program, &mint, &wallet_ziran, &authority, bump, matured)?;
    } else {
        mint_ziran(config, &token_program, &mint, &treasury, &authority, bump, matured)?;
        config.treasury_ziran_unclaimed = config.treasury_ziran_unclaimed.checked_add(matured).ok_or(MiningError::Overflow)?;
        msg!("Window {}: {}'s ZIRAN account belongs to someone else - its {} matured units are unclaimed", window.window_index, participation.wallet, matured);
    }
    mint_ziran(config, &token_program, &mint, &treasury, &authority, bump, unmatured)?;
    config.treasury_ziran_unmatured = config
        .treasury_ziran_unmatured
        .checked_add(unmatured)
        .ok_or(MiningError::Overflow)?;
    window.minted = window.minted.checked_add(gross).ok_or(MiningError::Overflow)?;
    window.participants_paid = window
        .participants_paid
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;

    msg!(
        "Window {}: paid {} {} ZIRAN units ({} matured, {} to treasury)",
        window.window_index,
        participation.wallet,
        gross,
        matured,
        unmatured
    );

    if window.participants_paid == window.participants {
        let dust = window
            .reward_total
            .checked_sub(window.minted)
            .ok_or(MiningError::Overflow)?;
        mint_ziran(config, &token_program, &mint, &treasury, &authority, bump, dust)?;
        config.treasury_ziran_dust = config
            .treasury_ziran_dust
            .checked_add(dust)
            .ok_or(MiningError::Overflow)?;
        window.minted = window.reward_total;
        window.status = WindowStatus::Settled;
        config.windows_settled = config
            .windows_settled
            .checked_add(1)
            .ok_or(MiningError::Overflow)?;
        let genesis_window = !window.ceremonial;
        if genesis_window {
            config.genesis_windows_settled = config.genesis_windows_settled.checked_add(1).ok_or(MiningError::Overflow)?;
        }
        msg!("Window {} settled ({} rounding units to treasury)", window.window_index, dust);
        notify_settlement(
            &accounts.treasury_program.to_account_info(),
            &accounts.treasury.to_account_info(),
            &accounts.treasury_notifier.to_account_info(),
            ctx.bumps.treasury_notifier,
        )?;
        // Every Genesis window settled (ceremonial ones don't count): no ZIRAN can ever
        // be minted again (step 4e-i; was `windows_settled`, which now keeps counting
        // Eternal Journey windows).
        if genesis_window && config.genesis_windows_settled == TOTAL_CHARACTERS {
            revoke_mint_authority(&token_program, &mint, &authority, bump)?;
            msg!("All 5,288 windows settled - ZIRAN mint authority destroyed");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rewards::{reward_for_character, split_reward};
    use crate::state::WindowStatus;

    fn window(winners: u32, participants: u32, total_score: u128, lottery_winner: u32) -> MiningWindow {
        let pools = split_reward(
            reward_for_character(0),
            winners,
            participants - winners,
            participants,
        );
        MiningWindow {
            window_index: 0,
            status: WindowStatus::Distributing,
            ceremonial: false,
            chapter: 1,
            opened_at_slot: 0,
            opened_at: 0,
            closes_at: 0,
            participants,
            hash_winners: winners,
            total_score,
            reward_total: reward_for_character(0),
            hash_pool: pools.hash,
            participation_pool: pools.participation,
            lottery_pool: pools.lottery,
            minted: 0,
            participants_paid: 0,
            lottery_target_slot: 0,
            lottery_draw_slot: 0,
            lottery_winner_index: lottery_winner,
            blessing_slots: 81,
            blessings_used: 0,
            inherited_rotation: [Pubkey::default(); crate::constants::MAX_FACT_VOTES],
            inherited_len: 0,
            rotation: [Pubkey::default(); crate::constants::MAX_FACT_VOTES],
            rotation_len: 0,
            rotation_drawn: false,
            rotation_target_slot: 0,
            list_version: 0,
            closed_at_slot: 0,
            closed_at: 0,
            facts_confirmed: 0,
            facts_resolved: 0,
            roll_target_slot: 0,
            roll_first_slot: 0,
            roll: [0; 32],
            roll_captured: false,
            target_character_index: 0,
            bump: 0,
            rent_payer: Pubkey::default(),
            facts_open: 0,
            participations_open: 0,
            tallies: false,
            roll_captured_at_slot: 0,
            tallies_open: 0,
            reporting_deadline_slot: 0,
        }
    }

    fn part(index: u32, attempts: u32, won: bool) -> Participation {
        Participation {
            wallet: Pubkey::default(),
            window_index: 0,
            counted: true,
            participant_index: index,
            attempts,
            won,
            maturation: MATURATION_ONE,
            rent_payer: Pubkey::default(),
            bump: 0,
        }
    }

    #[test]
    fn hash_winners_split_the_hash_pool_equally_and_skip_participation() {
        // 2 winners (indices 0, 1) + 2 non-winners with 1 and 8 attempts.
        let total = u128::from(participation_score(1) + participation_score(8));
        let w = window(2, 4, total, 3);
        let each = w.hash_pool / 2;
        assert_eq!(gross_reward(&w, &part(0, 5, true)).unwrap(), each);
        assert_eq!(gross_reward(&w, &part(1, 1, true)).unwrap(), each);
    }

    #[test]
    fn non_winners_split_participation_by_attempts_to_the_0_7() {
        let s1 = participation_score(1);
        let s8 = participation_score(8);
        let w = window(2, 4, u128::from(s1 + s8), 3);
        let a = gross_reward(&w, &part(2, 1, false)).unwrap();
        let b = gross_reward(&w, &part(3, 8, false)).unwrap() - w.lottery_pool; // 3 won the lottery
        // 8 attempts earn 8^0.7 ≈ 4.29x one attempt - not 8x.
        let ratio = b as f64 / a as f64;
        assert!((ratio - 8f64.powf(0.7)).abs() < 1e-6, "ratio {ratio}");
        assert!(a + b <= w.participation_pool && w.participation_pool - (a + b) <= 2);
    }

    #[test]
    fn lottery_winner_gets_the_whole_lottery_pool_on_top() {
        let w = window(1, 3, u128::from(2 * participation_score(1)), 0);
        // Participant 0 both matched and won the lottery.
        assert_eq!(gross_reward(&w, &part(0, 1, true)).unwrap(), w.hash_pool + w.lottery_pool);
    }

    #[test]
    fn a_full_window_pays_out_its_whole_reward_minus_rounding_dust() {
        let s = [1u32, 2, 3, 50].map(participation_score);
        let total: u128 = s.iter().map(|&x| u128::from(x)).sum();
        // 2 winners (0, 1) and 4 non-winners (2..=5), lottery to participant 4.
        let w = window(2, 6, total, 4);
        let paid: u64 = [(0, 1, true), (1, 9, true), (2, 1, false), (3, 2, false), (4, 3, false), (5, 50, false)]
            .iter()
            .map(|&(i, n, won)| gross_reward(&w, &part(i, n, won)).unwrap())
            .sum();
        let treasury = w.reward_total - w.hash_pool - w.participation_pool - w.lottery_pool;
        let dust = w.reward_total - treasury - paid;
        assert!(dust <= 5, "dust {dust}");
    }
}
