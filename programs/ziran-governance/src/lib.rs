//! ziran-governance (step 4d, ARCHITECTURE.md §1.10 and §1.18).
//!
//! Step 4d-i: parameter proposals and time-weighted voting by blessed wallets.
//! - Any blessed wallet may propose ONE change to ONE governable setting, within its
//!   fixed bounds (rules.rs), with a 2 SOL bond. One open proposal per wallet and one
//!   per setting at a time (decisions WWW, XXX) - but upgrades can be open side by
//!   side (39S). A passed proposal not applied within 30 days can be closed (39R).
//! - Voting runs 7 days. Each blessed wallet votes once, finally, with 1-5 votes by
//!   time since blessing plus recent mining (RRR, UUU). Only wallets blessed before
//!   the proposal opened may vote on it (YYY).
//! - Passes with a quorum of 5% of blessed wallets and a simple majority of weighted
//!   votes (SSS). A passed change is applied after a 2-day timelock by a
//!   permissionless crank (TTT, ZZZ; 4d-i-b), through the owning program's setter.
//! - The bond comes back with quorum and >= 25% FOR; otherwise it goes to the
//!   treasury's pending SOL. Account rent is always refunded (WWW).
//!
//! Step 4d-ii-a: a wind-down is a proposal too (code 6; not in the first 12 months after
//! Genesis starts, 39U): one wallet, one vote, passes
//! when wallets FOR reach 60% of all eligible wallets, no timelock; applied through
//! ziran-mining. Once winding down, only code changes can be proposed (TTTT), so a bug
//! in the wind-down or burn-to-claim stays fixable.
//!
//! No admin keys: `initialize` stores nothing with power, and every instruction here
//! is either a blessed wallet acting for itself or a permissionless crank.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

pub mod loader;
pub mod rules;
use anchor_lang::solana_program::program::invoke_signed;
use rules::*;

declare_id!("6h75Ljftre2Sg7PRmvFF38g5KVoQye1HjrLScQHBGkxt");

// 41B: a devnet build has production timing; a test timing on top of it would be a
// test build that looks deployable.
#[cfg(all(feature = "devnet", any(feature = "test-timing", feature = "sim-timing")))]
compile_error!("the `devnet` build has production timing: build it without `test-timing` or `sim-timing`");

pub const CONFIG_SEED: &[u8] = b"governance";
pub const PROPOSAL_SEED: &[u8] = b"proposal";
pub const PROPOSER_SEED: &[u8] = b"proposer";
pub const VOTE_SEED: &[u8] = b"vote";
/// The signer PDA that the owning programs accept for governed changes: ziran-amm's
/// `set_fee`, ziran-treasury's `set_governed_param`, ziran-mining's `set_rotation_size`.
pub const GOVERNANCE_AUTHORITY_SEED: &[u8] = b"governance_authority";

#[program]
pub mod ziran_governance {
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
    ///
    /// Code changes (step 4d-iii-b) pass remaining accounts:
    /// - upgrade / emergency upgrade (value = program index): the buffer holding the
    ///   new program (writable), whose write authority must still be the proposer's own:
    ///   governance takes it here, with the proposer signing (39Q) - so from here on
    ///   nobody but governance can change or close it, and the vote is on exactly those
    ///   bytes; then the target program's ProgramData account, whose upgrade authority
    ///   must be governance's signer PDA; then the loader program, and governance's
    ///   signer PDA (the upload's new authority);
    /// - freeze: nothing extra.
    /// An emergency upgrade is only accepted while the protocol is stopped - a keeper
    /// pause, or a wind-down - within 12 months of Genesis (SSSS, TTTT). Normal upgrades
    /// and the freeze also need at least 100 wallets voting (UUUU).
    pub fn create_proposal<'info>(ctx: Context<'_, '_, 'info, 'info, CreateProposal<'info>>, proposal_id: u64, param: u8, value: u64) -> Result<()> {
        let remaining = ctx.remaining_accounts;
        let a = ctx.accounts;
        // Once winding down, only code changes can be proposed (FFFF, amended by TTTT).
        let winding_down = a.mining_config.wound_down_at != 0;
        require!(!winding_down || allowed_while_winding_down(param), GovernanceError::WoundDown);
        require_eq!(proposal_id, a.config.next_proposal_id, GovernanceError::ProposalIdMismatch);
        let (lo, hi) = bounds(param).ok_or(GovernanceError::UnknownParameter)?;
        require!((lo..=hi).contains(&value), GovernanceError::ValueOutOfBounds);
        // 39S: one open proposal per setting, but upgrades can be open side by side.
        require!(!one_at_a_time(param) || a.config.open_by_param[param as usize] == 0, GovernanceError::ParameterBusy);
        require!(a.proposer_state.open_proposal == 0, GovernanceError::ProposerBusy);

        let clock = Clock::get()?;
        // 39U (D1): no wind-down vote in the first 12 months after Genesis starts.
        if param == PARAM_WIND_DOWN {
            require!(wind_down_allowed(a.mining_config.genesis_starts_at, clock.unix_timestamp), GovernanceError::FirstYear);
        }
        let (mut buffer, mut buffer_len) = (Pubkey::default(), 0u64);
        if is_code_change(param) {
            require!(!a.config.frozen, GovernanceError::Frozen);
        }
        if param == PARAM_EMERGENCY_UPGRADE {
            require!(emergency_stop_in_force(a.mining_config.paused, winding_down), GovernanceError::NotPausedForEmergency);
            require!(emergency_lane_open(a.mining_config.genesis_starts_at, clock.unix_timestamp), GovernanceError::EmergencyLaneClosed);
        }
        if param == PARAM_UPGRADE || param == PARAM_EMERGENCY_UPGRADE {
            require!(remaining.len() >= 4, GovernanceError::MissingAccounts);
            let (buf, pd, loader_program, gov) = (&remaining[0], &remaining[1], &remaining[2], &remaining[3]);
            let authority = Pubkey::find_program_address(&[GOVERNANCE_AUTHORITY_SEED], &crate::ID).0;
            let program = loader::PROGRAM_IDS[value as usize];
            require_keys_eq!(pd.key(), loader::programdata_address(&program), GovernanceError::NotUpgradeable);
            require_keys_eq!(*pd.owner, loader::LOADER_ID, GovernanceError::NotUpgradeable);
            require!(loader::programdata_authority(&pd.try_borrow_data()?) == Some(Some(authority)), GovernanceError::NotUpgradeable);
            require_keys_eq!(loader_program.key(), loader::LOADER_ID, GovernanceError::WrongTargetProgram);
            require_keys_eq!(gov.key(), authority, GovernanceError::MissingAccounts);
            // 39Q: the upload must still be the proposer's own; governance takes its
            // write authority here, with the proposer signing. So an upload is pinned
            // once, only by whoever uploaded it, and nobody can change or close it
            // until governance installs it or returns it.
            require_keys_eq!(*buf.owner, loader::LOADER_ID, GovernanceError::NotYourUpload);
            require!(loader::buffer_authority(&buf.try_borrow_data()?) == Some(Some(a.proposer.key())), GovernanceError::NotYourUpload);
            anchor_lang::solana_program::program::invoke(
                &loader::set_buffer_authority_ix(buf.key(), a.proposer.key(), authority),
                &[buf.clone(), a.proposer.to_account_info(), gov.clone(), loader_program.clone()],
            )?;
            let data = buf.try_borrow_data()?;
            require!(loader::buffer_authority(&data) == Some(Some(authority)), GovernanceError::BufferNotPinned);
            buffer = buf.key();
            buffer_len = (data.len() - loader::BUFFER_METADATA_LEN) as u64;
        }

        system_program::transfer(
            CpiContext::new(
                a.system_program.to_account_info(),
                system_program::Transfer { from: a.proposer.to_account_info(), to: a.proposal.to_account_info() },
            ),
            PROPOSAL_BOND_LAMPORTS,
        )?;

        let p = &mut a.proposal;
        p.id = proposal_id;
        p.proposer = a.proposer.key();
        p.param = param;
        p.value = value;
        p.created_at = clock.unix_timestamp;
        p.created_slot = clock.slot;
        p.voting_ends_at = clock.unix_timestamp.checked_add(voting_secs(param)).ok_or(GovernanceError::Overflow)?;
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
        p.buffer = buffer;
        p.buffer_len = buffer_len;

        let s = &mut a.proposer_state;
        s.wallet = a.proposer.key();
        s.open_proposal = proposal_id;
        s.bump = ctx.bumps.proposer_state;

        if one_at_a_time(param) {
            a.config.open_by_param[param as usize] = proposal_id;
        }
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
    /// A forfeited bond goes to ziran-treasury's pending SOL either way.
    ///
    /// A rejected upgrade also closes its buffer, returning the uploader's SOL to the
    /// proposer: pass the buffer and the loader program as remaining accounts.
    pub fn finalize_proposal<'info>(ctx: Context<'_, '_, 'info, 'info, FinalizeProposal<'info>>, proposal_id: u64) -> Result<()> {
        let remaining = ctx.remaining_accounts;
        let a = ctx.accounts;
        let now = Clock::get()?.unix_timestamp;
        require!(a.proposal.status == ProposalStatus::Voting, GovernanceError::NotVoting);
        require!(now >= a.proposal.voting_ends_at, GovernanceError::VotingStillOpen);

        let (vf, va) = (a.proposal.votes_for, a.proposal.votes_against);
        let param = a.proposal.param;
        let quorum = quorum_for(param, a.proposal.voters, a.proposal.eligible_wallets);
        let passed = if param == PARAM_WIND_DOWN {
            wind_down_passes(vf, a.proposal.eligible_wallets)
        } else if is_code_change(param) {
            code_change_passes(vf, va, quorum)
        } else {
            passes(vf, va, quorum)
        };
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
            // No timelock for a wind-down (its 7-day LP withdrawal period is the time to
            // react, DDDD); 1 day in the emergency lane (SSSS); 2 days otherwise.
            a.proposal.executable_at =
                a.proposal.voting_ends_at.checked_add(timelock_secs(param)).ok_or(GovernanceError::Overflow)?;
            msg!("Proposal {} passed ({} for / {} against); executable at {}", proposal_id, vf, va, a.proposal.executable_at);
        } else {
            a.proposal.status = ProposalStatus::Rejected;
            free_slot(&mut a.config, a.proposal.param, proposal_id);
            let proposer = a.proposer.to_account_info();
            if a.proposal.buffer != Pubkey::default() {
                require!(remaining.len() >= 2, GovernanceError::MissingAccounts);
                require_keys_eq!(remaining[0].key(), a.proposal.buffer, GovernanceError::WrongBuffer);
                require_keys_eq!(remaining[1].key(), loader::LOADER_ID, GovernanceError::WrongTargetProgram);
                let seeds: &[&[u8]] = &[GOVERNANCE_AUTHORITY_SEED, &[a.config.authority_bump]];
                invoke_signed(
                    &loader::close_buffer_ix(a.proposal.buffer, proposer.key(), a.governance_authority.key()),
                    &[remaining[0].clone(), proposer.clone(), a.governance_authority.to_account_info(), remaining[1].clone()],
                    &[seeds],
                )?;
            }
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
    /// changes - ziran-amm's config (fee), ziran-treasury's treasury (stake rates, uptime
    /// thresholds) or ziran-mining's config (rotation size). The owning program checks
    /// the account itself.
    ///
    /// A passed wind-down goes to ziran-mining's `wind_down_by_governance` (target =
    /// ziran-mining's config), with these remaining accounts, in order: ziran-amm's config,
    /// ziran-mining's `amm_pauser` PDA, ziran-amm's program, ziran-treasury's record,
    /// ziran-mining's `treasury_notifier` PDA, ziran-treasury's program (step 4d-ii).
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
                require_keys_eq!(program, ziran_amm::ID, GovernanceError::WrongTargetProgram);
                ziran_amm::cpi::set_fee(
                    CpiContext::new_with_signer(
                        program_info,
                        ziran_amm::cpi::accounts::SetFee { governance_authority: authority, config: target },
                        &[signer_seeds],
                    ),
                    u16::try_from(value).map_err(|_| GovernanceError::ValueOutOfBounds)?,
                )?;
            }
            PARAM_UPGRADE | PARAM_EMERGENCY_UPGRADE => {
                // 39T: an emergency upgrade installs only while the protocol is still
                // stopped and the lane still open; otherwise it waits, or expires (39R).
                if param == PARAM_EMERGENCY_UPGRADE {
                    let m = &a.mining_config;
                    require!(emergency_stop_in_force(m.paused, m.wound_down_at != 0), GovernanceError::NotPausedForEmergency);
                    require!(emergency_lane_open(m.genesis_starts_at, now), GovernanceError::EmergencyLaneClosed);
                }
                // target = the program's ProgramData; remaining: the program, the pinned
                // buffer, the rent and clock sysvars. Leftover buffer SOL goes to the
                // proposer (who paid for the upload).
                require_keys_eq!(program, loader::LOADER_ID, GovernanceError::WrongTargetProgram);
                let program_id = loader::PROGRAM_IDS[value as usize];
                require_keys_eq!(target.key(), loader::programdata_address(&program_id), GovernanceError::NotUpgradeable);
                require!(remaining.len() >= 4, GovernanceError::MissingAccounts);
                require_keys_eq!(remaining[0].key(), program_id, GovernanceError::NotUpgradeable);
                require_keys_eq!(remaining[1].key(), a.proposal.buffer, GovernanceError::WrongBuffer);
                let proposer = a.proposer.to_account_info();
                invoke_signed(
                    &loader::upgrade_ix(target.key(), program_id, a.proposal.buffer, proposer.key(), authority.key()),
                    &[target.clone(), remaining[0].clone(), remaining[1].clone(), proposer, remaining[2].clone(), remaining[3].clone(), authority.clone(), program_info.clone()],
                    &[signer_seeds],
                )?;
                msg!("Program {} upgraded from buffer {} ({} bytes)", program_id, a.proposal.buffer, a.proposal.buffer_len);
            }
            PARAM_FREEZE => {
                // The six ProgramData accounts, in PROGRAM_IDS order, as remaining
                // accounts (target: any of them). Each loses its upgrade key for good.
                require_keys_eq!(program, loader::LOADER_ID, GovernanceError::WrongTargetProgram);
                require!(remaining.len() >= 6, GovernanceError::MissingAccounts);
                for (i, pd) in remaining.iter().take(6).enumerate() {
                    require_keys_eq!(pd.key(), loader::programdata_address(&loader::PROGRAM_IDS[i]), GovernanceError::NotUpgradeable);
                    invoke_signed(&loader::freeze_ix(pd.key(), authority.key()), &[pd.clone(), authority.clone(), program_info.clone()], &[signer_seeds])?;
                }
                a.config.frozen = true;
                msg!("All six programs frozen: no upgrade is possible ever again");
            }
            PARAM_WIND_DOWN => {
                require_keys_eq!(program, ziran_mining::ID, GovernanceError::WrongTargetProgram);
                // If the keepers (or an expired pause) already began the wind-down, the
                // vote's aim is met: close the proposal without calling ziran-mining, so
                // its bond isn't stuck.
                require_keys_eq!(*target.owner, ziran_mining::ID, GovernanceError::WrongTargetProgram);
                let already = {
                    let data = target.try_borrow_data()?;
                    ziran_mining::state::ProtocolConfig::try_deserialize(&mut &data[..])?.wound_down_at != 0
                };
                if already {
                    msg!("Already winding down; closing the proposal");
                } else {
                    require!(remaining.len() >= 6, GovernanceError::MissingAccounts);
                    ziran_mining::cpi::wind_down_by_governance(CpiContext::new_with_signer(
                        program_info,
                        ziran_mining::cpi::accounts::WindDownByGovernance {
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
                require_keys_eq!(program, ziran_mining::ID, GovernanceError::WrongTargetProgram);
                ziran_mining::cpi::set_rotation_size(
                    CpiContext::new_with_signer(
                        program_info,
                        ziran_mining::cpi::accounts::SetRotationSize { config: target, governance_authority: authority },
                        &[signer_seeds],
                    ),
                    u8::try_from(value).map_err(|_| GovernanceError::ValueOutOfBounds)?,
                )?;
            }
            _ => {
                require_keys_eq!(program, ziran_treasury::ID, GovernanceError::WrongTargetProgram);
                ziran_treasury::cpi::set_governed_param(
                    CpiContext::new_with_signer(
                        program_info,
                        ziran_treasury::cpi::accounts::SetGovernedParam { treasury: target, governance_authority: authority },
                        &[signer_seeds],
                    ),
                    param,
                    value,
                )?;
            }
        }

        a.proposal.status = ProposalStatus::Executed;
        free_slot(&mut a.config, param, proposal_id);
        emit!(ProposalExecuted { id: proposal_id, param, value });
        let proposer = a.proposer.to_account_info();
        a.proposer_state.close(proposer.clone())?;
        a.proposal.close(proposer)?;
        msg!("Proposal {} applied: setting {} = {}", proposal_id, param, value);
        Ok(())
    }

    /// Once voting has ended, anyone may close a vote receipt; its rent always goes
    /// back to the voter (decision LLLLLL, dev 2026-09-28 - keepers close them all, so
    /// no voter's deposit stays locked). The receipt only exists to stop a second vote
    /// while voting is open.
    pub fn close_vote(ctx: Context<CloseVote>, _proposal_id: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now >= ctx.accounts.vote_record.voting_ends_at, GovernanceError::VotingStillOpen);
        Ok(())
    }

    /// Permissionless (39R, amends AAAA): a passed proposal not applied within
    /// EXECUTION_WINDOW_SECS (30 days) after its timelock ended - one that can't be
    /// applied any more, say an upgrade after the freeze, or an emergency upgrade after
    /// the pause lifted - is closed: its setting is free again, bond and rent go back
    /// to the proposer, and an upgrade's upload is returned to it (pass the buffer and
    /// the loader program as remaining accounts).
    pub fn expire_proposal<'info>(ctx: Context<'_, '_, 'info, 'info, ExpireProposal<'info>>, proposal_id: u64) -> Result<()> {
        let remaining = ctx.remaining_accounts;
        let a = ctx.accounts;
        require!(a.proposal.status == ProposalStatus::Passed, GovernanceError::NotPassed);
        require!(expired(a.proposal.executable_at, Clock::get()?.unix_timestamp), GovernanceError::NotExpired);
        let proposer = a.proposer.to_account_info();
        if a.proposal.buffer != Pubkey::default() {
            require!(remaining.len() >= 2, GovernanceError::MissingAccounts);
            require_keys_eq!(remaining[0].key(), a.proposal.buffer, GovernanceError::WrongBuffer);
            require_keys_eq!(remaining[1].key(), loader::LOADER_ID, GovernanceError::WrongTargetProgram);
            let seeds: &[&[u8]] = &[GOVERNANCE_AUTHORITY_SEED, &[a.config.authority_bump]];
            invoke_signed(
                &loader::close_buffer_ix(a.proposal.buffer, proposer.key(), a.governance_authority.key()),
                &[remaining[0].clone(), proposer.clone(), a.governance_authority.to_account_info(), remaining[1].clone()],
                &[seeds],
            )?;
        }
        free_slot(&mut a.config, a.proposal.param, proposal_id);
        a.proposer_state.close(proposer.clone())?;
        a.proposal.close(proposer)?;
        msg!("Proposal {} expired unapplied: closed, bond and rent back to the proposer", proposal_id);
        Ok(())
    }
}

/// Frees a setting's "open proposal" slot if this proposal holds it (39S: upgrades
/// never do).
fn free_slot(config: &mut GovernanceConfig, param: u8, proposal_id: u64) {
    if config.open_by_param[param as usize] == proposal_id {
        config.open_by_param[param as usize] = 0;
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
    /// Proof the proposer is blessed: its ziran-mining blessing record must exist.
    #[account(
        seeds = [b"blessing", proposer.key().as_ref()],
        bump = blessing_record.bump,
        seeds::program = ziran_mining::ID,
    )]
    pub blessing_record: Account<'info, ziran_mining::state::BlessingRecord>,
    /// ziran-mining's config, for the blessed-wallet count (the quorum's base).
    #[account(seeds = [b"config"], bump = mining_config.bump, seeds::program = ziran_mining::ID)]
    pub mining_config: Box<Account<'info, ziran_mining::state::ProtocolConfig>>,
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
    /// The voter's ziran-mining blessing record: proof it's blessed, when, and when it
    /// last mined.
    #[account(
        seeds = [b"blessing", voter.key().as_ref()],
        bump = blessing_record.bump,
        seeds::program = ziran_mining::ID,
    )]
    pub blessing_record: Account<'info, ziran_mining::state::BlessingRecord>,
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
    /// ziran-treasury's pending SOL, where a forfeited bond goes (WWW-c).
    #[account(mut, seeds = [ziran_treasury::PENDING_SOL_SEED], bump, seeds::program = ziran_treasury::ID)]
    pub pending_sol: SystemAccount<'info>,
    /// CHECK: this program's signer PDA (no data); closes a rejected upgrade's buffer.
    #[account(seeds = [GOVERNANCE_AUTHORITY_SEED], bump = config.authority_bump)]
    pub governance_authority: UncheckedAccount<'info>,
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
    /// ziran-mining's config: an emergency upgrade installs only while the protocol is
    /// still stopped (39T).
    #[account(seeds = [b"config"], bump = mining_config.bump, seeds::program = ziran_mining::ID)]
    pub mining_config: Box<Account<'info, ziran_mining::state::ProtocolConfig>>,
}

#[derive(Accounts)]
#[instruction(proposal_id: u64)]
pub struct ExpireProposal<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, GovernanceConfig>,
    #[account(mut, seeds = [PROPOSAL_SEED, proposal_id.to_le_bytes().as_ref()], bump = proposal.bump)]
    pub proposal: Account<'info, Proposal>,
    #[account(mut, seeds = [PROPOSER_SEED, proposal.proposer.as_ref()], bump = proposer_state.bump)]
    pub proposer_state: Account<'info, ProposerState>,
    /// Receives the bond, the rent and any upload's SOL.
    /// CHECK: must be the proposal's proposer; only ever credited.
    #[account(mut, address = proposal.proposer)]
    pub proposer: UncheckedAccount<'info>,
    /// CHECK: this program's signer PDA (no data); returns an upgrade's upload.
    #[account(seeds = [GOVERNANCE_AUTHORITY_SEED], bump = config.authority_bump)]
    pub governance_authority: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(proposal_id: u64)]
pub struct CloseVote<'info> {
    /// CHECK: the wallet that cast the vote; receives the receipt's rent. It needn't
    /// sign (LLLLLL) - the address must be the receipt's own voter.
    #[account(mut, address = vote_record.voter)]
    pub voter: UncheckedAccount<'info>,
    #[account(
        mut,
        close = voter,
        seeds = [VOTE_SEED, proposal_id.to_le_bytes().as_ref(), vote_record.voter.as_ref()],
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
    /// Set by a passed freeze (RRRR): no code change can ever be proposed again.
    pub frozen: bool,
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
    /// An upgrade's pinned buffer (governance holds its write authority, so its bytes
    /// can't change) and the length of the program in it; default otherwise.
    pub buffer: Pubkey,
    pub buffer_len: u64,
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
    #[msg("The protocol is winding down: only code changes can be proposed")]
    WoundDown,
    #[msg("Missing accounts for this proposal (see the instruction's notes)")]
    MissingAccounts,
    #[msg("The programs are frozen: no code change can be proposed")]
    Frozen,
    #[msg("That program isn't upgradeable by governance (wrong ProgramData, or its upgrade key isn't governance's)")]
    NotUpgradeable,
    #[msg("The buffer's write authority must be governance's signer PDA, so its bytes can't change")]
    BufferNotPinned,
    #[msg("Not the proposal's buffer")]
    WrongBuffer,
    #[msg("The emergency lane is only open while the keepers have the protocol paused")]
    NotPausedForEmergency,
    #[msg("The emergency lane closed 12 months after Genesis")]
    EmergencyLaneClosed,
    #[msg("No wind-down vote in the first 12 months after Genesis starts (D1, 39U)")]
    FirstYear,
    #[msg("The upload must still be yours: its write authority must be the proposer, who hands it to governance by proposing (39Q)")]
    NotYourUpload,
    #[msg("Not expired: a passed proposal can be closed unapplied only 30 days after its timelock ended (39R)")]
    NotExpired,
}

#[cfg(test)]
mod id_tests {
    #[test]
    fn ids_match_the_other_programs() {
        // ziran-amm hardcodes this program's id and signer seed for `set_fee`.
        assert_eq!(super::ID, ziran_amm::ZIRAN_GOVERNANCE_ID);
        assert_eq!(super::GOVERNANCE_AUTHORITY_SEED, ziran_amm::GOVERNANCE_AUTHORITY_SEED);
    }

    /// ziran-treasury counts three of this program's steps as keeper chores (32B) and
    /// knows them only by these hardcoded tags.
    #[test]
    fn the_treasury_knows_the_steps_keepers_crank_here() {
        use anchor_lang::Discriminator;
        use ziran_treasury::payouts::*;
        assert_eq!(super::ID, ZIRAN_GOVERNANCE_ID);
        assert_eq!(super::instruction::FinalizeProposal::DISCRIMINATOR, GOV_FINALIZE_PROPOSAL);
        assert_eq!(super::instruction::ExecuteProposal::DISCRIMINATOR, GOV_EXECUTE_PROPOSAL);
        assert_eq!(super::instruction::CloseVote::DISCRIMINATOR, GOV_CLOSE_VOTE);
        for d in [GOV_FINALIZE_PROPOSAL, GOV_EXECUTE_PROPOSAL, GOV_CLOSE_VOTE] {
            assert_eq!(ziran_treasury::chore_kind(&super::ID, &d), Some(true));
        }
        assert_eq!(ziran_treasury::chore_kind(&super::ID, super::instruction::CastVote::DISCRIMINATOR), None);
    }

    #[test]
    fn setting_codes_and_bounds_match_the_owning_programs() {
        use super::rules::*;
        // ziran-treasury re-checks the operator settings with the same codes and bounds.
        for p in [PARAM_KEEPER_STAKE_RATE_BPS, PARAM_INDEXER_STAKE_RATE_BPS, PARAM_KEEPER_UPTIME_BPS, PARAM_INDEXER_UPTIME_BPS, PARAM_KEEPER_REFUND_LAMPORTS] {
            assert_eq!(bounds(p), ziran_treasury::stake::governed_bounds(p), "param {p}");
        }
        assert_eq!(ziran_treasury::stake::PARAM_KEEPER_STAKE_RATE_BPS, PARAM_KEEPER_STAKE_RATE_BPS);
        assert_eq!(ziran_treasury::stake::PARAM_INDEXER_UPTIME_BPS, PARAM_INDEXER_UPTIME_BPS);
        // ziran-amm and ziran-mining re-check theirs.
        assert_eq!(bounds(PARAM_AMM_FEE_BPS), Some((u64::from(ziran_amm::math::MIN_FEE_BPS), u64::from(ziran_amm::math::MAX_FEE_BPS))));
        assert_eq!(bounds(PARAM_ROTATION_SIZE), Some((u64::from(ziran_mining::constants::MIN_ROTATION_SIZE), u64::from(ziran_mining::constants::MAX_ROTATION_SIZE))));
        // Launch values sit inside the bounds.
        assert!(ziran_amm::math::fee_in_bounds(ziran_amm::math::DEFAULT_FEE_BPS));
        assert!((3..=11).contains(&ziran_mining::constants::DEFAULT_ROTATION_SIZE));
    }
}
