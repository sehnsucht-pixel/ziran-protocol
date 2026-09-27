//! tao-governance (step 4d, ARCHITECTURE.md §1.10 and §1.18).
//!
//! Step 4d-i: parameter proposals and time-weighted voting by blessed wallets.
//! - Any blessed wallet may propose ONE change to ONE governable setting, within its
//!   fixed bounds (rules.rs), with a 2 SOL bond. One open proposal per wallet and one
//!   per setting at a time (decisions WWW, XXX).
//! - Voting runs 7 days. Each blessed wallet votes once, finally, with 1-5 votes by
//!   time since blessing plus recent mining (RRR, UUU). Only wallets blessed before
//!   the proposal opened may vote on it (YYY).
//! - Passes with a quorum of 5% of blessed wallets and a simple majority of weighted
//!   votes (SSS). A passed change is applied after a 2-day timelock by a
//!   permissionless crank (TTT, ZZZ; 4d-i-b), through the owning program's setter.
//! - The bond comes back with quorum and >= 25% FOR; otherwise it goes to the
//!   treasury's pending SOL. Account rent is always refunded (WWW).
//!
//! Step 4d-ii-a: a wind-down is a proposal too (code 6): one wallet, one vote, passes
//! when wallets FOR reach 60% of all eligible wallets, no timelock; applied through
//! tao-mining. Once winding down, nothing more can be proposed.
//!
//! No admin keys: `initialize` stores nothing with power, and every instruction here
//! is either a blessed wallet acting for itself or a permissionless crank.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

pub mod rules;
use rules::*;

declare_id!("FcRV921q2L1dWh9fgkbLanNVKBmLKu1ftEMU6SXdeAiF");

pub const CONFIG_SEED: &[u8] = b"governance";
pub const PROPOSAL_SEED: &[u8] = b"proposal";
pub const PROPOSER_SEED: &[u8] = b"proposer";
pub const VOTE_SEED: &[u8] = b"vote";
/// The signer PDA that the owning programs accept for governed changes: tao-amm's
/// `set_fee`, tao-treasury's `set_governed_param`, tao-mining's `set_rotation_size`.
pub const GOVERNANCE_AUTHORITY_SEED: &[u8] = b"governance_authority";

#[program]
pub mod tao_governance {
    use super::*;

    /// Once, by anyone. Stores no key with any power.
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.next_proposal_id = 1;
        c.open_by_param = [0; PARAM_COUNT];
        c.bonds_forfeited_lamports = 0;
        c.bump = ctx.bumps.config;
        let (_, authority_bump) = Pubkey::find_program_address(&[GOVERNANCE_AUTHORITY_SEED], &crate::ID);
        c.authority_bump = authority_bump;
        Ok(())
    }

    /// A blessed wallet proposes setting `param` to `value`, posting a 2 SOL bond.
    /// `proposal_id` must be the next id (it addresses the new account).
    pub fn create_proposal(ctx: Context<CreateProposal>, proposal_id: u64, param: u8, value: u64) -> Result<()> {
        let a = ctx.accounts;
        // Once winding down, nothing can be proposed (FFFF).
        require!(a.mining_config.wound_down_at == 0, GovernanceError::WoundDown);
        require_eq!(proposal_id, a.config.next_proposal_id, GovernanceError::ProposalIdMismatch);
        let (lo, hi) = bounds(param).ok_or(GovernanceError::UnknownParameter)?;
        require!((lo..=hi).contains(&value), GovernanceError::ValueOutOfBounds);
        require!(a.config.open_by_param[param as usize] == 0, GovernanceError::ParameterBusy);
        require!(a.proposer_state.open_proposal == 0, GovernanceError::ProposerBusy);

        system_program::transfer(
            CpiContext::new(
                a.system_program.to_account_info(),
                system_program::Transfer { from: a.proposer.to_account_info(), to: a.proposal.to_account_info() },
            ),
            PROPOSAL_BOND_LAMPORTS,
        )?;

        let clock = Clock::get()?;
        let p = &mut a.proposal;
        p.id = proposal_id;
        p.proposer = a.proposer.key();
        p.param = param;
        p.value = value;
        p.created_at = clock.unix_timestamp;
        p.created_slot = clock.slot;
        p.voting_ends_at = clock.unix_timestamp.checked_add(VOTING_PERIOD_SECS).ok_or(GovernanceError::Overflow)?;
        p.executable_at = 0;
        // Quorum is measured against the wallets that may vote on it (YYY): those
        // blessed by now.
        p.eligible_wallets = a.mining_config.blessed_wallet_count;
        p.voters = 0;
        p.votes_for = 0;
        p.votes_against = 0;
        p.status = ProposalStatus::Voting;
        p.bond_lamports = PROPOSAL_BOND_LAMPORTS;
        p.bump = ctx.bumps.proposal;

        let s = &mut a.proposer_state;
        s.wallet = a.proposer.key();
        s.open_proposal = proposal_id;
        s.bump = ctx.bumps.proposer_state;

        a.config.open_by_param[param as usize] = proposal_id;
        a.config.next_proposal_id = proposal_id.checked_add(1).ok_or(GovernanceError::Overflow)?;
        emit!(ProposalCreated {
            id: proposal_id,
            proposer: p.proposer,
            param,
            value,
            voting_ends_at: p.voting_ends_at,
            eligible_wallets: p.eligible_wallets,
        });
        Ok(())
    }

    /// A blessed wallet votes once, finally (UUU), with its time-weighted power (RRR).
    pub fn cast_vote(ctx: Context<CastVote>, proposal_id: u64, support: bool) -> Result<()> {
        let a = ctx.accounts;
        let p = &mut a.proposal;
        let now = Clock::get()?.unix_timestamp;
        require!(p.status == ProposalStatus::Voting && now < p.voting_ends_at, GovernanceError::VotingClosed);
        // Only wallets blessed before the proposal opened (YYY). Strictly before: a
        // blessing in the same slot can't be ordered against it.
        let record = &a.blessing_record;
        require!(record.blessed_at_slot < p.created_slot, GovernanceError::BlessedAfterProposal);

        // A wind-down vote is one wallet, one vote (CCCC); settings are time-weighted.
        let weight = if p.param == PARAM_WIND_DOWN { 1 } else { vote_weight(record.blessed_at, record.last_mined_at, now) };
        if support {
            p.votes_for = p.votes_for.checked_add(weight).ok_or(GovernanceError::Overflow)?;
        } else {
            p.votes_against = p.votes_against.checked_add(weight).ok_or(GovernanceError::Overflow)?;
        }
        p.voters = p.voters.checked_add(1).ok_or(GovernanceError::Overflow)?;

        let v = &mut a.vote_record;
        v.proposal_id = proposal_id;
        v.voter = a.voter.key();
        v.support = support;
        v.weight = weight;
        v.voting_ends_at = p.voting_ends_at;
        v.bump = ctx.bumps.vote_record;
        emit!(VoteCast { id: proposal_id, voter: v.voter, support, weight });
        Ok(())
    }

    /// Permissionless, once voting has ended. Counts the result and settles the bond:
    /// - passed: waits out the 2-day timelock (then `execute_proposal`), bond held until then;
    /// - rejected: the proposal and the proposer's marker close now, rent (and the
    ///   bond, if refunded) back to the proposer; the setting is free for new proposals.
    /// A forfeited bond goes to tao-treasury's pending SOL either way.
    pub fn finalize_proposal(ctx: Context<FinalizeProposal>, proposal_id: u64) -> Result<()> {
        let a = ctx.accounts;
        let now = Clock::get()?.unix_timestamp;
        require!(a.proposal.status == ProposalStatus::Voting, GovernanceError::NotVoting);
        require!(now >= a.proposal.voting_ends_at, GovernanceError::VotingStillOpen);

        let (vf, va) = (a.proposal.votes_for, a.proposal.votes_against);
        let quorum = quorum_met(a.proposal.voters, a.proposal.eligible_wallets);
        let wind_down = a.proposal.param == PARAM_WIND_DOWN;
        let passed = if wind_down { wind_down_passes(vf, a.proposal.eligible_wallets) } else { passes(vf, va, quorum) };
        let refunded = bond_refunded(vf, va, quorum);

        if !refunded {
            let bond = a.proposal.bond_lamports;
            a.proposal.sub_lamports(bond)?;
            a.pending_sol.add_lamports(bond)?;
            a.proposal.bond_lamports = 0;
            a.config.bonds_forfeited_lamports =
                a.config.bonds_forfeited_lamports.checked_add(bond).ok_or(GovernanceError::Overflow)?;
        }
        emit!(ProposalFinalized {
            id: proposal_id,
            passed,
            quorum_met: quorum,
            votes_for: vf,
            votes_against: va,
            voters: a.proposal.voters,
            bond_refunded: refunded,
        });

        if passed {
            a.proposal.status = ProposalStatus::Passed;
            // A wind-down has no timelock: its 7-day LP withdrawal period is the time to
            // react (DDDD).
            a.proposal.executable_at = if wind_down {
                a.proposal.voting_ends_at
            } else {
                a.proposal.voting_ends_at.checked_add(TIMELOCK_SECS).ok_or(GovernanceError::Overflow)?
            };
            msg!("Proposal {} passed ({} for / {} against); executable at {}", proposal_id, vf, va, a.proposal.executable_at);
        } else {
            a.proposal.status = ProposalStatus::Rejected;
            a.config.open_by_param[a.proposal.param as usize] = 0;
            let proposer = a.proposer.to_account_info();
            a.proposer_state.close(proposer.clone())?;
            a.proposal.close(proposer)?;
            msg!("Proposal {} rejected ({} for / {} against, quorum {}); bond {}", proposal_id, vf, va, quorum,
                if refunded { "refunded" } else { "forfeited" });
        }
        Ok(())
    }

    /// Permissionless, once a passed proposal's 2-day timelock is over (TTT; no expiry,
    /// AAAA; works during a keeper pause too, BBBB). Applies the change through the
    /// owning program's setter, signed by the `governance_authority` PDA, then closes
    /// the proposal and the proposer's marker - bond and rent back to the proposer
    /// (ZZZ) - and frees the setting for new proposals.
    ///
    /// `target` / `target_program`: the owning program and the account its setter
    /// changes - tao-amm's config (fee), tao-treasury's treasury (stake rates, uptime
    /// thresholds) or tao-mining's config (rotation size). The owning program checks
    /// the account itself.
    ///
    /// A passed wind-down goes to tao-mining's `wind_down_by_governance` (target =
    /// tao-mining's config), with these remaining accounts, in order: tao-amm's config,
    /// tao-mining's `amm_pauser` PDA, tao-amm's program, tao-treasury's record,
    /// tao-mining's `treasury_notifier` PDA, tao-treasury's program (step 4d-ii).
    pub fn execute_proposal<'info>(ctx: Context<'_, '_, 'info, 'info, ExecuteProposal<'info>>, proposal_id: u64) -> Result<()> {
        let remaining = ctx.remaining_accounts;
        let a = ctx.accounts;
        let now = Clock::get()?.unix_timestamp;
        require!(a.proposal.status == ProposalStatus::Passed, GovernanceError::NotPassed);
        require!(now >= a.proposal.executable_at, GovernanceError::TimelockNotOver);

        let (param, value) = (a.proposal.param, a.proposal.value);
        let program = a.target_program.key();
        let signer_seeds: &[&[u8]] = &[GOVERNANCE_AUTHORITY_SEED, &[a.config.authority_bump]];
        let authority = a.governance_authority.to_account_info();
        let target = a.target.to_account_info();
        let program_info = a.target_program.to_account_info();
        match param {
            PARAM_AMM_FEE_BPS => {
                require_keys_eq!(program, tao_amm::ID, GovernanceError::WrongTargetProgram);
                tao_amm::cpi::set_fee(
                    CpiContext::new_with_signer(
                        program_info,
                        tao_amm::cpi::accounts::SetFee { governance_authority: authority, config: target },
                        &[signer_seeds],
                    ),
                    u16::try_from(value).map_err(|_| GovernanceError::ValueOutOfBounds)?,
                )?;
            }
            PARAM_WIND_DOWN => {
                require_keys_eq!(program, tao_mining::ID, GovernanceError::WrongTargetProgram);
                // If the keepers (or an expired pause) already began the wind-down, the
                // vote's aim is met: close the proposal without calling tao-mining, so
                // its bond isn't stuck.
                require_keys_eq!(*target.owner, tao_mining::ID, GovernanceError::WrongTargetProgram);
                let already = {
                    let data = target.try_borrow_data()?;
                    tao_mining::state::ProtocolConfig::try_deserialize(&mut &data[..])?.wound_down_at != 0
                };
                if already {
                    msg!("Already winding down; closing the proposal");
                } else {
                    require!(remaining.len() >= 6, GovernanceError::MissingAccounts);
                    tao_mining::cpi::wind_down_by_governance(CpiContext::new_with_signer(
                        program_info,
                        tao_mining::cpi::accounts::WindDownByGovernance {
                            config: target,
                            governance_authority: authority,
                            amm_config: remaining[0].clone(),
                            amm_pauser: remaining[1].clone(),
                            amm_program: remaining[2].clone(),
                            treasury: remaining[3].clone(),
                            treasury_notifier: remaining[4].clone(),
                            treasury_program: remaining[5].clone(),
                        },
                        &[signer_seeds],
                    ))?;
                }
            }
            PARAM_ROTATION_SIZE => {
                require_keys_eq!(program, tao_mining::ID, GovernanceError::WrongTargetProgram);
                tao_mining::cpi::set_rotation_size(
                    CpiContext::new_with_signer(
                        program_info,
                        tao_mining::cpi::accounts::SetRotationSize { config: target, governance_authority: authority },
                        &[signer_seeds],
                    ),
                    u8::try_from(value).map_err(|_| GovernanceError::ValueOutOfBounds)?,
                )?;
            }
            _ => {
                require_keys_eq!(program, tao_treasury::ID, GovernanceError::WrongTargetProgram);
                tao_treasury::cpi::set_governed_param(
                    CpiContext::new_with_signer(
                        program_info,
                        tao_treasury::cpi::accounts::SetGovernedParam { treasury: target, governance_authority: authority },
                        &[signer_seeds],
                    ),
                    param,
                    value,
                )?;
            }
        }

        a.proposal.status = ProposalStatus::Executed;
        a.config.open_by_param[param as usize] = 0;
        emit!(ProposalExecuted { id: proposal_id, param, value });
        let proposer = a.proposer.to_account_info();
        a.proposer_state.close(proposer.clone())?;
        a.proposal.close(proposer)?;
        msg!("Proposal {} applied: setting {} = {}", proposal_id, param, value);
        Ok(())
    }

    /// The voter reclaims its vote receipt's rent once voting has ended (the receipt
    /// only exists to stop a second vote while voting is open).
    pub fn close_vote(ctx: Context<CloseVote>, _proposal_id: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now >= ctx.accounts.vote_record.voting_ends_at, GovernanceError::VotingStillOpen);
        Ok(())
    }
}

// --- Accounts --------------------------------------------------------------------

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + GovernanceConfig::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, GovernanceConfig>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(proposal_id: u64)]
pub struct CreateProposal<'info> {
    /// The blessed wallet proposing; pays the bond and the rent.
    #[account(mut)]
    pub proposer: Signer<'info>,
    /// Proof the proposer is blessed: its tao-mining blessing record must exist.
    #[account(
        seeds = [b"blessing", proposer.key().as_ref()],
        bump = blessing_record.bump,
        seeds::program = tao_mining::ID,
    )]
    pub blessing_record: Account<'info, tao_mining::state::BlessingRecord>,
    /// tao-mining's config, for the blessed-wallet count (the quorum's base).
    #[account(seeds = [b"config"], bump = mining_config.bump, seeds::program = tao_mining::ID)]
    pub mining_config: Box<Account<'info, tao_mining::state::ProtocolConfig>>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, GovernanceConfig>,
    #[account(
        init,
        payer = proposer,
        space = 8 + Proposal::INIT_SPACE,
        seeds = [PROPOSAL_SEED, proposal_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub proposal: Account<'info, Proposal>,
    /// The proposer's "one open proposal" marker (WWW). Created on demand, closed
    /// (rent back) when its proposal closes.
    #[account(
        init_if_needed,
        payer = proposer,
        space = 8 + ProposerState::INIT_SPACE,
        seeds = [PROPOSER_SEED, proposer.key().as_ref()],
        bump,
    )]
    pub proposer_state: Account<'info, ProposerState>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(proposal_id: u64)]
pub struct CastVote<'info> {
    #[account(mut)]
    pub voter: Signer<'info>,
    /// The voter's tao-mining blessing record: proof it's blessed, when, and when it
    /// last mined.
    #[account(
        seeds = [b"blessing", voter.key().as_ref()],
        bump = blessing_record.bump,
        seeds::program = tao_mining::ID,
    )]
    pub blessing_record: Account<'info, tao_mining::state::BlessingRecord>,
    #[account(mut, seeds = [PROPOSAL_SEED, proposal_id.to_le_bytes().as_ref()], bump = proposal.bump)]
    pub proposal: Account<'info, Proposal>,
    /// One per wallet per proposal: a second vote fails because this already exists.
    #[account(
        init,
        payer = voter,
        space = 8 + VoteRecord::INIT_SPACE,
        seeds = [VOTE_SEED, proposal_id.to_le_bytes().as_ref(), voter.key().as_ref()],
        bump,
    )]
    pub vote_record: Account<'info, VoteRecord>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(proposal_id: u64)]
pub struct FinalizeProposal<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, GovernanceConfig>,
    #[account(mut, seeds = [PROPOSAL_SEED, proposal_id.to_le_bytes().as_ref()], bump = proposal.bump)]
    pub proposal: Account<'info, Proposal>,
    #[account(mut, seeds = [PROPOSER_SEED, proposal.proposer.as_ref()], bump = proposer_state.bump)]
    pub proposer_state: Account<'info, ProposerState>,
    /// Receives the rent (and a refunded bond) when a rejected proposal closes.
    /// CHECK: must be the proposal's proposer; only ever credited.
    #[account(mut, address = proposal.proposer)]
    pub proposer: UncheckedAccount<'info>,
    /// tao-treasury's pending SOL, where a forfeited bond goes (WWW-c).
    #[account(mut, seeds = [tao_treasury::PENDING_SOL_SEED], bump, seeds::program = tao_treasury::ID)]
    pub pending_sol: SystemAccount<'info>,
}

#[derive(Accounts)]
#[instruction(proposal_id: u64)]
pub struct ExecuteProposal<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, GovernanceConfig>,
    #[account(mut, seeds = [PROPOSAL_SEED, proposal_id.to_le_bytes().as_ref()], bump = proposal.bump)]
    pub proposal: Account<'info, Proposal>,
    #[account(mut, seeds = [PROPOSER_SEED, proposal.proposer.as_ref()], bump = proposer_state.bump)]
    pub proposer_state: Account<'info, ProposerState>,
    /// Receives the bond and the rent when the applied proposal closes.
    /// CHECK: must be the proposal's proposer; only ever credited.
    #[account(mut, address = proposal.proposer)]
    pub proposer: UncheckedAccount<'info>,
    /// CHECK: this program's signer PDA (no data); signs the setter call.
    #[account(seeds = [GOVERNANCE_AUTHORITY_SEED], bump = config.authority_bump)]
    pub governance_authority: UncheckedAccount<'info>,
    /// CHECK: the account the setter changes; the owning program verifies it.
    #[account(mut)]
    pub target: UncheckedAccount<'info>,
    /// CHECK: must be the program that owns the proposal's setting (checked in the
    /// handler); must be executable.
    #[account(executable)]
    pub target_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(proposal_id: u64)]
pub struct CloseVote<'info> {
    #[account(mut)]
    pub voter: Signer<'info>,
    #[account(
        mut,
        close = voter,
        seeds = [VOTE_SEED, proposal_id.to_le_bytes().as_ref(), voter.key().as_ref()],
        bump = vote_record.bump,
    )]
    pub vote_record: Account<'info, VoteRecord>,
}

// --- State -----------------------------------------------------------------------

/// Singleton PDA `[b"governance"]`.
#[account]
#[derive(InitSpace)]
pub struct GovernanceConfig {
    /// The id the next proposal takes (ids start at 1; 0 means "none").
    pub next_proposal_id: u64,
    /// The open (voting or passed-awaiting-execution) proposal for each setting, or 0
    /// (XXX: one at a time per setting).
    pub open_by_param: [u64; PARAM_COUNT],
    /// Public running total of bonds sent to the treasury's pending SOL.
    pub bonds_forfeited_lamports: u64,
    /// Bump of the `governance_authority` signer PDA.
    pub authority_bump: u8,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum ProposalStatus {
    Voting,
    /// Passed; applied by `execute_proposal` once `executable_at` is reached.
    Passed,
    /// Rejected. Transient: a rejected proposal closes in the same instruction.
    Rejected,
    /// Applied. Transient: an applied proposal closes in the same instruction.
    Executed,
}

/// PDA `[b"proposal", id]`. Holds the bond (on top of its rent) until it's settled.
#[account]
#[derive(InitSpace)]
pub struct Proposal {
    pub id: u64,
    pub proposer: Pubkey,
    pub param: u8,
    pub value: u64,
    pub created_at: i64,
    /// Wallets blessed at or after this slot can't vote on it (YYY).
    pub created_slot: u64,
    pub voting_ends_at: i64,
    /// Set when it passes: `voting_ends_at` + the 2-day timelock (TTT).
    pub executable_at: i64,
    /// Blessed wallets when it opened: the quorum's base.
    pub eligible_wallets: u32,
    pub voters: u32,
    pub votes_for: u64,
    pub votes_against: u64,
    pub status: ProposalStatus,
    /// The bond this account still holds: 2 SOL, or 0 once forfeited.
    pub bond_lamports: u64,
    pub bump: u8,
}

/// PDA `[b"proposer", wallet]`: exists while the wallet has an open proposal.
#[account]
#[derive(InitSpace)]
pub struct ProposerState {
    pub wallet: Pubkey,
    pub open_proposal: u64,
    pub bump: u8,
}

/// PDA `[b"vote", proposal id, voter]`: the vote receipt.
#[account]
#[derive(InitSpace)]
pub struct VoteRecord {
    pub proposal_id: u64,
    pub voter: Pubkey,
    pub support: bool,
    pub weight: u64,
    pub voting_ends_at: i64,
    pub bump: u8,
}

// --- Events ----------------------------------------------------------------------

#[event]
pub struct ProposalCreated {
    pub id: u64,
    pub proposer: Pubkey,
    pub param: u8,
    pub value: u64,
    pub voting_ends_at: i64,
    pub eligible_wallets: u32,
}

#[event]
pub struct VoteCast {
    pub id: u64,
    pub voter: Pubkey,
    pub support: bool,
    pub weight: u64,
}

#[event]
pub struct ProposalExecuted {
    pub id: u64,
    pub param: u8,
    pub value: u64,
}

#[event]
pub struct ProposalFinalized {
    pub id: u64,
    pub passed: bool,
    pub quorum_met: bool,
    pub votes_for: u64,
    pub votes_against: u64,
    pub voters: u32,
    pub bond_refunded: bool,
}

// --- Errors ----------------------------------------------------------------------

#[error_code]
pub enum GovernanceError {
    #[msg("The proposal id must be the next id")]
    ProposalIdMismatch,
    #[msg("Not a governable setting")]
    UnknownParameter,
    #[msg("Value is outside the setting's fixed bounds")]
    ValueOutOfBounds,
    #[msg("This setting already has an open proposal")]
    ParameterBusy,
    #[msg("This wallet already has an open proposal")]
    ProposerBusy,
    #[msg("Voting on this proposal has closed")]
    VotingClosed,
    #[msg("Voting is still open")]
    VotingStillOpen,
    #[msg("Only wallets blessed before the proposal opened may vote on it")]
    BlessedAfterProposal,
    #[msg("The proposal is not in its voting stage")]
    NotVoting,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("The proposal has not passed")]
    NotPassed,
    #[msg("The 2-day timelock is not over yet")]
    TimelockNotOver,
    #[msg("Wrong program for this proposal's setting")]
    WrongTargetProgram,
    #[msg("The protocol is winding down: nothing more can be proposed")]
    WoundDown,
    #[msg("Missing the accounts the wind-down needs (AMM config, AMM pauser, AMM program, treasury, treasury notifier, treasury program)")]
    MissingAccounts,
}

#[cfg(test)]
mod id_tests {
    #[test]
    fn ids_match_the_other_programs() {
        // tao-amm hardcodes this program's id and signer seed for `set_fee`.
        assert_eq!(super::ID, tao_amm::TAO_GOVERNANCE_ID);
        assert_eq!(super::GOVERNANCE_AUTHORITY_SEED, tao_amm::GOVERNANCE_AUTHORITY_SEED);
    }

    #[test]
    fn setting_codes_and_bounds_match_the_owning_programs() {
        use super::rules::*;
        // tao-treasury re-checks the operator settings with the same codes and bounds.
        for p in [PARAM_KEEPER_STAKE_RATE_BPS, PARAM_INDEXER_STAKE_RATE_BPS, PARAM_KEEPER_UPTIME_BPS, PARAM_INDEXER_UPTIME_BPS] {
            assert_eq!(bounds(p), tao_treasury::stake::governed_bounds(p), "param {p}");
        }
        assert_eq!(tao_treasury::stake::PARAM_KEEPER_STAKE_RATE_BPS, PARAM_KEEPER_STAKE_RATE_BPS);
        assert_eq!(tao_treasury::stake::PARAM_INDEXER_UPTIME_BPS, PARAM_INDEXER_UPTIME_BPS);
        // tao-amm and tao-mining re-check theirs.
        assert_eq!(bounds(PARAM_AMM_FEE_BPS), Some((u64::from(tao_amm::math::MIN_FEE_BPS), u64::from(tao_amm::math::MAX_FEE_BPS))));
        assert_eq!(bounds(PARAM_ROTATION_SIZE), Some((u64::from(tao_mining::constants::MIN_ROTATION_SIZE), u64::from(tao_mining::constants::MAX_ROTATION_SIZE))));
        // Launch values sit inside the bounds.
        assert!(tao_amm::math::fee_in_bounds(tao_amm::math::DEFAULT_FEE_BPS));
        assert!((3..=11).contains(&tao_mining::constants::DEFAULT_ROTATION_SIZE));
    }
}
