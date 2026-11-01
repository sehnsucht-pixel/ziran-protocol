use anchor_lang::prelude::*;

use crate::constants::MAX_FACT_VOTES;


/// Global protocol state. Singleton PDA at seeds = [b"config"].
#[account]
#[derive(InitSpace)]
pub struct ProtocolConfig {
    /// Whoever paid to initialize the protocol. Kept only for provenance in logs -
    /// per ARCHITECTURE.md's "no admin keys" philosophy this key has no special
    /// authority over any instruction in this program.
    pub initializer: Pubkey,

    /// Characters revealed so far (0..=TOTAL_CHARACTERS).
    pub characters_revealed: u32,

    /// Wallets blessed so far (0..=MAX_BLESSED_WALLETS).
    pub blessed_wallet_count: u32,

    /// Next mining window index to be opened. Window i mines character i, so during
    /// Genesis this always equals `characters_revealed` whenever no window is open.
    pub next_window_index: u64,

    /// Protocol phase (ARCHITECTURE.md §1.8).
    pub phase: ProtocolPhase,
    /// When Genesis mining may begin: set by `start_genesis` to now + the 24h
    /// countdown. 0 until then.
    pub genesis_starts_at: i64,
    /// True while a mining window is open. Only one window is ever open at a time.
    pub window_open: bool,
    /// Earliest on-chain timestamp at which the next window may be opened: the end of
    /// the Genesis countdown, the close of the previous window, or - after a chapter's
    /// last character - the end of the 12h meditation.
    pub next_window_earliest_at: i64,

    /// The durations this program was built with (constants.rs), recorded at
    /// `initialize` so any deployment's timing is publicly verifiable on-chain - and
    /// so a mistaken `test-timing` build is impossible to miss.
    /// Total blessing SOL (lamports) paid into the liquidity vault. Public running
    /// total; the vault's own balance is the authoritative figure.
    pub blessing_lamports_collected: u64,
    /// Total acceleration SOL (lamports) paid into the same liquidity vault.
    pub acceleration_lamports_collected: u64,

    /// The ZIRAN SPL mint (classic SPL Token, 9 decimals). Its mint authority is the
    /// `mint_authority` PDA - only this program can mint - and is destroyed once all
    /// 5,288 windows are settled.
    pub ziran_mint: Pubkey,
    /// The ZIRAN waiting room (PDA `[b"treasury_ziran"]`): protocol ZIRAN waiting to be
    /// paired into the AMM pools (step 4c) - not a reserve. Its token authority is
    /// ziran-treasury's `authority` PDA (step 4a, decision Q): this program can mint
    /// into it but can never move ZIRAN out of it; only ziran-treasury could.
    pub treasury_ziran: Pubkey,
    /// Public running totals of the ZIRAN minted to the treasury, by source (step 4a,
    /// decision S). They always sum to the ZIRAN this program has sent the treasury.
    /// The treasury account's own balance remains the authoritative figure.
    /// The fixed 10% of every character's reward.
    pub treasury_ziran_allocation: u64,
    /// The unmatured part of wallets' payouts (maturation below 100%).
    pub treasury_ziran_unmatured: u64,
    /// Pools with nobody eligible to receive them (e.g. no participants at all), and the
    /// matured share of a wallet whose ZIRAN account belongs to someone else (39H).
    pub treasury_ziran_unclaimed: u64,
    /// Rounding remainders, so each window mints exactly its reward.
    pub treasury_ziran_dust: u64,
    /// Total ZIRAN (base units) ever minted. Can never exceed ZIRAN_TOTAL_SUPPLY_UNITS.
    pub ziran_minted: u64,
    /// Windows whose rewards are fully paid out.
    pub windows_settled: u32,

    // --- Emergency pause (ARCHITECTURE.md §1.9 J). ---
    /// While true: no windows open, no blessings, no fact reports, no accelerations.
    /// Closing, resolving, finalizing and paying out already-running windows go on.
    pub paused: bool,
    pub paused_at: i64,
    /// Bumped every time the pause state flips, so signals for the previous flip
    /// stop counting.
    pub pause_epoch: u32,
    /// Keepers who have signalled for the next flip (pause or resume) this epoch.
    pub pause_signals: u32,

    /// FACT_REPORTING_GRACE_SLOTS and OUTCOME_ROLL_SLOTS as built (public, like the
    /// durations below; decisions KKKKK-MMMMM).
    pub reporting_grace_slots: u64,
    pub outcome_roll_slots: u64,
    pub window_duration_secs: i64,
    pub meditation_duration_secs: i64,
    pub genesis_countdown_secs: i64,

    pub bump: u8,
    /// Keepers drawn per window: 7 at launch, governable 3-11 (step 4d-i-b, decision
    /// TTT). Only ziran-governance's signer PDA can change it (`set_rotation_size`);
    /// a change applies from the next rotation drawn.
    pub rotation_size: u8,

    /// Wind-down (step 4d-ii-a): when it began (0 = running) and why - one of the
    /// WIND_DOWN_* reasons in wind_down.rs. Final: nothing ever clears it. From then on
    /// no blessing, acceleration, new window, pause round or resume; the AMM stays
    /// paused (no swaps or new liquidity; withdrawals always work). The window already
    /// open still closes, settles and pays.
    pub wound_down_at: i64,
    pub wind_down_reason: u8,
    /// Keepers' emergency wind-down signals in the current pause (reset whenever the
    /// pause state flips).
    pub wind_down_signals: u32,

    /// Genesis windows (the first 5,288) fully settled. The mint authority is destroyed
    /// when this reaches 5,288 - counted apart from `windows_settled`, which keeps
    /// counting ceremonial Eternal Journey windows (step 4e-i).
    pub genesis_windows_settled: u32,
    /// When the Eternal Journey began (the 5,288th window's close); 0 before.
    pub eternal_journey_at: i64,
    /// Challenges of facts not yet closed (28C, 37C). Keepers read this record every
    /// round anyway, so this is how they learn there is a challenge to judge - without
    /// looking for one while there is none.
    pub open_challenges: u32,
    /// 39K: the round pause/resume signals count in, and when its first signal came. A
    /// round ends when the state flips or SIGNAL_ROUND_SECS after its first signal; a
    /// keeper signals at most once a round.
    pub pause_round: u32,
    pub pause_round_started_at: i64,
    /// 39K: the same for the emergency wind-down's signals (always within one pause).
    pub wind_down_round: u32,
    pub wind_down_round_started_at: i64,

    /// 66A-66H / 67F: the first window confirmed one wallet at a time (`submit_tallies`)
    /// instead of one transaction at a time (`submit_facts`). 0 in devnet and mainnet
    /// builds - every window, from the first. A practice-chain build starts at u64::MAX
    /// (the per-transaction way) and `start_tallies` sets it once, to a future window.
    pub tally_from_window: u64,
}

/// 39U (D1): within the first 12 months after Genesis starts, or before it: no wind-down.
pub fn in_first_year(genesis_starts_at: i64, now: i64) -> bool {
    genesis_starts_at == 0 || now < genesis_starts_at.saturating_add(crate::constants::FIRST_YEAR_SECS)
}

/// 39K: a signal round is over (or never started): the next signal starts a new one.
pub fn round_over(signals: u32, started_at: i64, now: i64, round_secs: i64) -> bool {
    signals == 0 || now >= started_at.saturating_add(round_secs)
}

/// ARCHITECTURE.md §1.8. The countdown is `Genesis` with `now < genesis_starts_at`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum ProtocolPhase {
    /// Before `start_genesis`: no windows, no mining.
    PreGenesis,
    /// Active mining, one character per window (countdown first).
    Genesis,
    /// All 5,288 characters revealed. No new ZIRAN is minted. (Ceremonial mining and
    /// chapter-transition burns are built later.)
    EternalJourney,
}

/// Per-wallet blessing record. PDA at seeds = [b"blessing", wallet.key()].
#[account]
#[derive(InitSpace)]
pub struct BlessingRecord {
    pub wallet: Pubkey,
    /// Slot at which this wallet was blessed. submit_facts uses it: only transactions
    /// that landed strictly after this slot are mining attempts.
    pub blessed_at_slot: u64,
    /// On-chain timestamp (to the second) of the blessing. Maturation (ARCHITECTURE.md
    /// §1.7: 50% -> 100% over 70 days) is computed from this.
    pub blessed_at: i64,
    /// The window whose blessing slot this wallet took.
    pub blessed_in_window: u64,
    /// Number of acceleration purchases applied (0..=7, ARCHITECTURE.md §1.7).
    pub accelerations: u8,
    /// Timestamp of the most recent acceleration (0 if none) - the 3-day cooldown
    /// runs from here.
    pub last_acceleration_at: i64,
    pub bump: u8,
    /// On-chain timestamp of this wallet's latest mining attempt to reach keeper
    /// consensus (won or lost); 0 if none yet. ziran-governance reads it for the +1
    /// activity vote: mined in the last 30 days (step 4d-i, decision RRR).
    pub last_mined_at: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum WindowStatus {
    /// Mining (ARCHITECTURE.md §1.8).
    Open,
    /// Character revealed; keepers may still report facts during the grace period.
    Closed,
    /// Rewards locked in; waiting for the lottery's future slot.
    Finalized,
    /// Lottery drawn; per-wallet payouts going out.
    Distributing,
    /// Every participant paid; the window's full reward is minted.
    Settled,
}

/// A mining window. PDA at seeds = [b"window", window_index.to_le_bytes()].
///
/// Windows exist to batch fact submission/consensus; they do NOT themselves decide
/// mining outcomes (ARCHITECTURE.md §1.2 - keepers/indexers are observers/reporters
/// of facts, never deciders of outcomes).
#[account]
#[derive(InitSpace)]
pub struct MiningWindow {
    pub window_index: u64,
    pub status: WindowStatus,
    /// An Eternal Journey window (step 4e-i, XXXX): the character is mined
    /// ceremonially - facts and outcomes are still recorded, but nothing is minted or
    /// paid, and nobody can be blessed.
    pub ceremonial: bool,

    /// Chapter (1..=81) of `target_character_index`.
    pub chapter: u8,

    /// Slot and timestamp at which `open_window` ran. Only transactions that landed
    /// strictly after `opened_at_slot` count for this window (a transaction in the
    /// same slot can't be ordered against the open).
    pub opened_at_slot: u64,
    pub opened_at: i64,
    /// Earliest timestamp at which `close_window` may run (opened_at + 3h).
    pub closes_at: i64,

    // --- Keeper duty (ARCHITECTURE.md §1.9, decisions B-D, K). ---
    /// The keepers on duty when this window opened: the previous window's on-duty
    /// keepers, who stay on until this window's own rotation is drawn and then pass
    /// the mantle (dev, 2026-09-22). Empty for window 0.
    pub inherited_rotation: [Pubkey; MAX_FACT_VOTES],
    pub inherited_len: u8,
    /// This window's own rotation (up to 7 keepers), drawn by `draw_rotation` from the
    /// first produced slot at or after `rotation_target_slot`.
    pub rotation: [Pubkey; MAX_FACT_VOTES],
    pub rotation_len: u8,
    pub rotation_drawn: bool,
    pub rotation_target_slot: u64,
    /// ziran-keeper's duty-list version when this window opened, or when its draw last
    /// re-armed (39G). The rotation is drawn only from a list still at this version.
    pub list_version: u64,

    // --- Running tallies, updated as facts reach consensus and resolve (§1.6). ---
    /// Distinct wallets with at least one consensus-confirmed attempt. Each gets a
    /// participant index (0..participants) for the lottery draw.
    pub participants: u32,
    /// Distinct wallets with at least one matching attempt.
    pub hash_winners: u32,
    /// Sum of attempts^0.7 (Q32) over participants that have NOT matched.
    pub total_score: u128,

    // --- Settlement, set by finalize_window / draw_lottery / distribute_reward. ---
    /// This window's character reward and its split (rewards.rs).
    pub reward_total: u64,
    pub hash_pool: u64,
    pub participation_pool: u64,
    pub lottery_pool: u64,
    /// ZIRAN minted so far for this window (treasury + payouts); reaches reward_total
    /// exactly at settlement, with rounding dust going to the treasury.
    pub minted: u64,
    /// Participants paid so far.
    pub participants_paid: u32,
    /// The lottery is drawn from the first produced slot at or after this one.
    pub lottery_target_slot: u64,
    /// The slot whose hash drew the lottery, and the winning participant index.
    pub lottery_draw_slot: u64,
    pub lottery_winner_index: u32,

    /// Blessing slots this window opened (82 - chapter; ARCHITECTURE.md §1.5) and how
    /// many were taken. Untaken slots are gone forever when the window closes.
    pub blessing_slots: u8,
    pub blessings_used: u8,
    /// Slot and timestamp at which `close_window` ran (0 while open). Only
    /// transactions that landed strictly before `closed_at_slot` count.
    pub closed_at_slot: u64,
    pub closed_at: i64,

    // --- The window's outcome roll (decisions KKKKK-MMMMM, constants.rs). ---
    /// Consensus-confirmed facts, and how many of them have been resolved.
    /// `finalize_window` waits until every confirmed fact is resolved.
    pub facts_confirmed: u32,
    pub facts_resolved: u32,
    /// The roll uses the first OUTCOME_ROLL_SLOTS produced slots at or after this one:
    /// the slot after the reporting deadline (set by `close_window`; moved later only
    /// if nobody captured the roll before SlotHashes forgot those slots).
    pub roll_target_slot: u64,
    /// The first slot actually used, and the roll itself (valid once captured).
    pub roll_first_slot: u64,
    pub roll: [u8; 32],
    pub roll_captured: bool,

    /// The character this window is mining for, fixed at `open_window` time as a
    /// snapshot of `ProtocolConfig.characters_revealed`. Facts in this window are
    /// checked against `CHARACTER_HEX[target_character_index]`
    /// (ZIRAN-Technical-Architecture-v2.md's `get_expected_hex()`), not against
    /// whatever the live counter happens to read when each fact resolves - the
    /// target must not move mid-window just because attempts resolve at different
    /// times.
    pub target_character_index: u32,

    pub bump: u8,
    /// Who paid this record's deposit and gets it back when the record is retired
    /// (decisions 33A, 33B, dev 2026-10-11): the treasury's deposit float, or - when the
    /// float couldn't cover it - the keeper that opened the window.
    pub rent_payer: Pubkey,
    /// Fact records of this window still open. The window's record can't be retired
    /// until they are all closed: closing a fact needs its window.
    pub facts_open: u32,
    /// Payout (participation) records of this window still open, counted or not (the
    /// program review, 2026-10-12): one that never reached consensus is closed by
    /// `distribute_reward` once the window has settled, and the window can't be retired
    /// before - closing one needs its window, so it would otherwise hold its deposit for good.
    pub participations_open: u32,

    /// 66A: this window is confirmed one wallet at a time (WalletTally records), not one
    /// transaction at a time. Fixed when it opens, from `ProtocolConfig.tally_from_window`.
    pub tallies: bool,
    /// 67D: the slot the outcome roll was captured in. Winners are proven against the
    /// roll for its proof time after it (PROOF_GRACE_SLOTS, longer in a big tally window - 72B);
    /// the window can't be finalized before then.
    pub roll_captured_at_slot: u64,
    /// Wallet tallies created for this window and not yet closed (like `facts_open`;
    /// the window's own record can't be retired while any is open).
    pub tallies_open: u32,
    /// 72A-72D (dev 2026-10-31): the last slot this window accepts votes in, fixed at close -
    /// in a tally window it grows with the wallets blessed then. 0 = closed before 72 (its
    /// deadline is the flat one). Its own field because the roll's slot can move later.
    pub reporting_deadline_slot: u64,
}

/// One wallet's counted attempts in one window, as keepers vote on them (66A, 67A).
/// PDA at seeds = [b"tally", window_index.to_le_bytes(), tally_seed(...)]: the address
/// comes from the wallet and every detail voted on, so a false version can't take the
/// true one's place (as facts, 39I). At 2/3 of its committee it confirms the wallet's
/// attempt count into the wallet's Participation record, which pays out as before.
#[account]
#[derive(InitSpace)]
pub struct WalletTally {
    pub initialized: bool,
    pub window_index: u64,
    pub wallet: Pubkey,
    /// Attempts that count: the wallet's first transactions in the window by slot order,
    /// at most MAX_ATTEMPTS_PER_WINDOW (49A).
    pub attempts: u32,
    /// Merkle root (merkle.rs) of those attempts, each (signature, landing slot), in
    /// slot order (67A).
    pub root: [u8; 32],
    /// The first and last of those attempts' landing slots. The program checks both
    /// against the window and the wallet's blessing; every proven entry is checked too.
    pub first_slot: u64,
    pub last_slot: u64,
    #[max_len(MAX_FACT_VOTES)]
    pub votes: Vec<Pubkey>,
    pub consensus_finalized: bool,
    pub committee: Committee,
    /// Who paid this record's rent; refunded by `close_tallies` after settlement.
    pub rent_payer: Pubkey,
    pub bump: u8,
}

pub fn tally_seed(wallet: &Pubkey, attempts: u32, root: &[u8; 32], first_slot: u64, last_slot: u64) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[
        wallet.as_ref(),
        &attempts.to_le_bytes(),
        root,
        &first_slot.to_le_bytes(),
        &last_slot.to_le_bytes(),
    ])
    .to_bytes()
}

/// The fact record's seed (39I): sha256(signature || wallet || landing slot, little-endian).
pub fn fact_seed(tx_signature: &[u8; 64], wallet: &Pubkey, landing_slot: u64) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[tx_signature, wallet.as_ref(), &landing_slot.to_le_bytes()]).to_bytes()
}

/// A single reported mining fact awaiting/holding keeper consensus, and - once
/// consensus is reached - the on-chain-computed outcome.
///
/// PDA at seeds = [b"fact", window_index.to_le_bytes(), fact_seed(...)]: the hash of the
/// signature, the wallet and the landing slot together (39I). A version with other
/// details sits at another address, so the first report can't fix false details at the
/// only address a transaction has; only the version 2/3 of the keepers agree with is
/// confirmed, and a keeper that votes for two versions is slashable (`slash_double_report`).
///
/// CRITICAL (ARCHITECTURE.md §1.3): the payload keepers vote on is strictly the fact
/// `(wallet, signature, landing_slot)`. No indexer or keeper ever submits or votes on
/// a win/loss result or a precomputed outcome hash - the program computes the outcome
/// itself, after consensus, by reading SlotHashes directly. This split is the entire
/// point of the anti-grinding fix; do not collapse it for convenience.
#[account]
#[derive(InitSpace)]
pub struct MiningFact {
    /// True once the first keeper vote has populated this account's fields. Needed
    /// because `init_if_needed` means this account may exist-but-empty; without an
    /// explicit flag, a legitimate all-zero `wallet`/`tx_signature` (astronomically
    /// unlikely but not impossible to construct adversarially) could be confused
    /// with "not yet initialized."
    pub initialized: bool,
    pub window_index: u64,
    pub wallet: Pubkey,
    /// Solana transaction signatures are 64 bytes.
    pub tx_signature: [u8; 64],
    pub landing_slot: u64,

    /// Keepers who have voted that this fact is accurate. Consensus is reached at 2/3
    /// of the active keepers in ziran-keeper's registry at vote time (ARCHITECTURE.md
    /// §1.2/§1.3; becomes 2/3 of the window's rotation in step 3b).
    #[max_len(MAX_FACT_VOTES)]
    pub votes: Vec<Pubkey>,

    pub consensus_finalized: bool,

    /// Set once `resolve_outcomes` runs.
    pub outcome_resolved: bool,
    /// True if this attempt's computed nibble matched the window's target
    /// character's expected hex value (ARCHITECTURE.md / ZIRAN-Technical-Architecture-
    /// v2.md "Hash Matching Algorithm" - 1/16 odds). This makes the wallet a **hash
    /// winner candidate** for the window, not an immediate, standalone reveal:
    /// per ZIRAN-Technical-Architecture-v2.md's `mining_phase()`, a window can have
    /// multiple hash winners who split the 54% hash pool, and exactly one character
    /// is revealed per window regardless of how many wallets matched. Aggregating
    /// all of a window's facts into that reward split and the single character
    /// advance is a separate, not-yet-built `finalize_window` instruction - see
    /// ARCHITECTURE.md open items. This program does not advance
    /// `ProtocolConfig.characters_revealed` on its own.
    pub won: bool,
    /// The first slot of the window roll that resolved this fact (the window's
    /// `roll_first_slot`), recorded so anyone can re-derive the outcome. Zero until
    /// `outcome_resolved`.
    pub outcome_slot: u64,
    /// The character index this fact was mining for (copy of the parent window's
    /// `target_character_index`, kept here for convenient per-fact auditing).
    pub target_character_index: u32,

    /// The keeper group whose votes decide this fact (see Committee).
    pub committee: Committee,

    /// Who paid this account's rent (the first reporting keeper's fee payer). Refunded
    /// by `close_facts` once the window is settled.
    pub rent_payer: Pubkey,

    pub bump: u8,
}

/// One wallet's participation in one window. PDA at seeds =
/// [b"participation", window_index.to_le_bytes(), wallet]. Created by the first keeper
/// vote on any of the wallet's facts in the window; closed at payout, with its rent
/// returned to whoever paid for it.
#[account]
#[derive(InitSpace)]
pub struct Participation {
    pub wallet: Pubkey,
    pub window_index: u64,
    /// True once one of the wallet's facts reached consensus - only then is it a
    /// participant (counted, indexed for the lottery, eligible for rewards).
    pub counted: bool,
    pub participant_index: u32,
    /// Consensus-confirmed attempts (transactions) in this window.
    pub attempts: u32,
    /// True once any of the wallet's attempts matched.
    pub won: bool,
    /// The wallet's maturation (1e9 = 100%) as of its most recent confirmed attempt
    /// in this window - what its payout is scaled by. Measured at mining time, so an
    /// acceleration bought after the window can't raise this window's payout.
    pub maturation: u64,
    /// Who paid this account's rent (refunded when it's closed at payout).
    pub rent_payer: Pubkey,
    pub bump: u8,
}

/// Which keeper group judges a fact: the one on duty when its first vote arrived.
/// A fact started before the handover is finished by the inherited keepers; one
/// started after it by the newly drawn rotation - so no fact's votes are ever split
/// between two groups.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum Committee {
    Inherited,
    Drawn,
}

impl MiningWindow {
    pub fn committee(&self, which: Committee) -> &[Pubkey] {
        match which {
            Committee::Inherited => &self.inherited_rotation[..self.inherited_len as usize],
            Committee::Drawn => &self.rotation[..self.rotation_len as usize],
        }
    }

    /// The keepers on duty right now: the drawn rotation once it exists, the
    /// inherited keepers until then.
    pub fn on_duty(&self) -> &[Pubkey] {
        if self.rotation_drawn {
            self.committee(Committee::Drawn)
        } else {
            self.committee(Committee::Inherited)
        }
    }
}

/// A report an indexer signed, put on the chain as false by a keeper on duty
/// (decisions 13K, 15B-15E). PDA at seeds = [b"accusation", indexer, sha256(report)].
/// The keepers on duty when it was opened judge it; at 2/3 the indexer takes a strike.
#[account]
#[derive(InitSpace)]
pub struct Accusation {
    /// The accused indexer's signing key.
    pub indexer: Pubkey,
    /// The keeper who opened it and paid its deposit (returned when it is closed).
    pub accuser: Pubkey,
    /// The report: the window it is about, the wallet, the transaction's signature and
    /// the slot it was said to have landed in.
    pub window_index: u64,
    pub wallet: Pubkey,
    pub tx_signature: [u8; 64],
    pub landing_slot: u64,
    /// The newest window when it was opened: it lapses ACCUSATION_OPEN_WINDOWS later.
    pub opened_in_window: u64,
    /// When it was opened: it also lapses JUDGING_MAX_SECS later (39L).
    pub opened_at: i64,
    /// The keepers who judge it (those on duty when it was opened).
    pub committee: [Pubkey; MAX_FACT_VOTES],
    pub committee_len: u8,
    /// The keepers who found the report false, the accuser first.
    #[max_len(MAX_FACT_VOTES)]
    pub votes: Vec<Pubkey>,
    /// 2/3 found it false: the strike has been given.
    pub upheld: bool,
    pub bump: u8,
}

/// A confirmed fact challenged as false (28C, 36A-36I). PDA at seeds = [b"challenge",
/// fact record]. It carries what the fact said and who vouched for it, so it stands on
/// its own once the fact's record is closed. It also holds the challenger's bond.
#[account]
#[derive(InitSpace)]
pub struct Challenge {
    pub fact: Pubkey,
    /// Who opened it: paid the record's deposit and the bond.
    pub challenger: Pubkey,
    /// What the fact said.
    pub window_index: u64,
    pub wallet: Pubkey,
    pub tx_signature: [u8; 64],
    pub landing_slot: u64,
    /// The newest window when it was opened: it lapses CHALLENGE_OPEN_WINDOWS later.
    pub opened_in_window: u64,
    /// When it was opened: it also lapses JUDGING_MAX_SECS later (39L).
    pub opened_at: i64,
    /// The keepers who vouched for the fact - who lose their stake if it is upheld.
    pub vouchers: [Pubkey; MAX_FACT_VOTES],
    pub vouchers_len: u8,
    /// One bit per keeper in `vouchers`: dealt with (slashed, or found already gone).
    pub handled: u16,
    /// How many keepers judge it: the seasoned keepers when it was opened, less the vouchers.
    pub jury: u32,
    /// How many of them have found the fact false.
    pub votes: u32,
    /// 2/3 of the jury found it false.
    pub upheld: bool,
    /// The bond still held in this record (0 once returned or forfeited).
    pub bond: u64,
    pub bump: u8,
}

/// One juror's vote on a challenge: its existence is what stops a second vote. PDA at
/// seeds = [b"jury_vote", challenge, keeper]. The juror closes it afterwards.
#[account]
#[derive(InitSpace)]
pub struct JuryVote {
    pub challenge: Pubkey,
    pub keeper: Pubkey,
    pub bump: u8,
}

/// One keeper's pause/resume signal. PDA at seeds = [b"pause_signal", keeper].
/// A signal counts only for the epoch it was cast in (see ProtocolConfig).
#[account]
#[derive(InitSpace)]
pub struct PauseSignal {
    pub keeper: Pubkey,
    /// The `pause_round` signalled in (0 = never signalled; 39K).
    pub signalled_epoch_plus_one: u32,
    pub bump: u8,
}

/// A keeper's emergency wind-down signal (step 4d-ii-a). PDA `[b"wind_down_signal",
/// keeper]`. Counts only within the pause it was given in.
#[account]
#[derive(InitSpace)]
pub struct WindDownSignal {
    pub keeper: Pubkey,
    /// The `wind_down_round` signalled in (0 = never signalled; 39K).
    pub signalled_pause_plus_one: u32,
    pub bump: u8,
}

/// The genesis record (step 4d-iii-a, decision QQQQ). PDA `[b"genesis"]`, created
/// once by `record_genesis`; no instruction ever writes to it again. See
/// instructions/genesis_record.rs for what it does and doesn't guarantee.
#[account]
#[derive(InitSpace)]
pub struct GenesisRecord {
    pub version: u8,
    pub created_at: i64,
    /// True for any build that isn't mainnet's - test timing, 10x sim timing or devnet
    /// (41B). A mainnet genesis record must say false.
    pub test_timing_build: bool,
    pub total_supply_units: u64,
    pub ziran_decimals: u8,
    pub total_characters: u32,
    pub total_chapters: u16,
    /// Flat reward per character = numerator / denominator ZIRAN (12,500,000 / 661).
    pub reward_numerator: u64,
    pub reward_denominator: u64,
    /// Treasury, hash winners, participation, lottery (bps).
    pub reward_split_bps: [u16; 4],
    pub blessing_cost_lamports: u64,
    pub max_blessed_wallets: u32,
    pub maturation_start: u64,
    pub maturation_one: u64,
    pub maturation_period_secs: i64,
    pub acceleration_bonus: u64,
    pub acceleration_base_cost_lamports: u64,
    /// Each acceleration costs numerator / denominator times the one before (3 / 2; 40B).
    pub acceleration_cost_step_numerator: u64,
    pub acceleration_cost_step_denominator: u64,
    pub max_accelerations: u8,
    pub acceleration_cooldown_secs: i64,
    /// 16: one nibble in sixteen matches.
    pub mining_odds_denominator: u8,
    /// 49B: the most of a wallet's transactions that count in one window (version 2 on).
    pub max_attempts_per_window: u32,
    pub reporting_grace_slots: u64,
    pub outcome_roll_slots: u64,
    pub window_duration_secs: i64,
    pub meditation_duration_secs: i64,
    pub genesis_countdown_secs: i64,
    pub burn_floor_units: u64,
    /// SHA-256 of the full chapter text, and of the per-character hex table the
    /// program mines against (computed on-chain when the record is written).
    pub text_sha256: [u8; 32],
    pub character_hex_sha256: [u8; 32],
    pub bump: u8,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_signal_round_ends_when_the_state_flips_or_a_round_length_after_its_first_signal() {
        // 39K: no signals yet (or the state just flipped): the next signal starts a round.
        assert!(round_over(0, 0, 1_000, 100));
        // Signals in a round that started at 1_000 count until 1_099.
        assert!(!round_over(3, 1_000, 1_099, 100));
        // From 1_100 they no longer do: the next signal starts a new round.
        assert!(round_over(3, 1_000, 1_100, 100));
    }

    #[test]
    fn no_wind_down_in_the_first_year() {
        // 39U: before Genesis, and for 12 months after it starts.
        let year = crate::constants::FIRST_YEAR_SECS;
        assert!(in_first_year(0, 5_000));
        assert!(in_first_year(1_000, 1_000 + year - 1));
        assert!(!in_first_year(1_000, 1_000 + year));
    }
}
