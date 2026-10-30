use anchor_lang::prelude::*;

#[error_code]
pub enum MiningError {
    #[msg("All character slots have already been revealed.")]
    AllCharactersRevealed,

    #[msg("Maximum blessed wallet count has been reached.")]
    BlessedWalletCapReached,

    #[msg("This wallet has already been blessed.")]
    AlreadyBlessed,

    #[msg("Signer is not an active, staked keeper.")]
    NotAKeeper,

    #[msg("This keeper has already voted on this fact for this window.")]
    DuplicateVote,

    #[msg("This fact has already reached consensus and is finalized.")]
    FactAlreadyFinalized,

    #[msg("This fact has not yet reached 2/3 keeper consensus.")]
    ConsensusNotReached,

    #[msg("This fact's outcome has already been resolved.")]
    OutcomeAlreadyResolved,

    #[msg("The mining window referenced by this fact does not match the fact's window account.")]
    WindowMismatch,

    #[msg("Arithmetic overflow.")]
    Overflow,

    #[msg("This fact already has the maximum number of keeper votes.")]
    TooManyVotes,

    #[msg("fact_seed does not match sha256(tx_signature).")]
    InvalidFactSeed,

    #[msg("The SlotHashes sysvar could not be read.")]
    SlotHashesUnavailable,

    #[msg("The wallet was not yet blessed when the reported transaction landed.")]
    NotBlessedAtLandingSlot,

    #[msg("Genesis has not been started, or the protocol is past Genesis.")]
    NotInGenesis,

    #[msg("Genesis has already been started.")]
    GenesisAlreadyStarted,

    #[msg("No keepers are active.")]
    NoKeepers,

    #[msg("At least one staked indexer must be registered before Genesis can start.")]
    NoIndexers,

    #[msg("A mining window is already open.")]
    WindowAlreadyOpen,

    #[msg("Too early to open the next window (Genesis countdown or chapter meditation still running).")]
    NextWindowNotYetDue,

    #[msg("This window's 3-hour duration has not yet elapsed.")]
    WindowStillOpen,

    #[msg("This window is not open.")]
    WindowNotOpen,

    #[msg("The reported transaction did not land while this window was open.")]
    FactOutsideWindow,

    #[msg("All of this window's blessing slots are taken.")]
    BlessingSlotsFull,

    #[msg("This wallet has already used all 7 accelerations.")]
    MaxAccelerationsReached,

    #[msg("3 days must pass between accelerations.")]
    AccelerationCooldown,

    #[msg("This wallet is already fully matured (100%).")]
    AlreadyFullyMatured,

    #[msg("The grace period for reporting this window's facts has ended.")]
    FactSubmissionClosed,

    #[msg("This window has been finalized; its facts can no longer change.")]
    WindowAlreadyFinalized,

    #[msg("This window is not closed.")]
    WindowNotClosed,

    #[msg("Too early to finalize: the fact grace period and resolution margin haven't passed.")]
    FinalizeNotYetDue,

    #[msg("This window is not waiting for its lottery draw.")]
    LotteryNotPending,

    #[msg("The lottery's future slot hasn't been produced yet.")]
    LotteryNotYetDue,

    #[msg("This window is not paying out rewards.")]
    WindowNotDistributing,

    #[msg("Minting this would exceed the 100,000,000 ZIRAN total supply.")]
    SupplyCapExceeded,

    #[msg("This window's rewards aren't fully paid out yet.")]
    WindowNotSettled,

    #[msg("This keeper isn't on duty for this window (and the liveness fallback hasn't started).")]
    NotOnDuty,

    #[msg("This keeper isn't in the group judging this fact.")]
    NotInRotation,

    #[msg("No keepers are on duty yet: this window's rotation hasn't been drawn.")]
    RotationNotDrawn,

    #[msg("This window's rotation has already been drawn.")]
    RotationAlreadyDrawn,

    #[msg("The rotation's future slot hasn't been produced yet.")]
    RotationNotYetDue,

    #[msg("Opening this window requires the previous window's account.")]
    PreviousWindowRequired,

    #[msg("The protocol is paused (emergency pause by 2/3 of keepers).")]
    ProtocolPaused,

    #[msg("The protocol isn't paused.")]
    NotPaused,

    #[msg("This keeper has already signalled this round.")]
    AlreadySignalled,

    #[msg("Not double-reporting: the two facts must be different records of the same transaction, both vouched for by this keeper.")]
    NotDoubleReport,

    #[msg("Keeper rotation size must be 3-11.")]
    RotationSizeOutOfBounds,

    #[msg("The protocol is winding down.")]
    WoundDown,

    #[msg("The pause has not lasted 14 days yet.")]
    PauseNotExpired,

    #[msg("Every opened window must be settled first.")]
    WindowsNotSettled,

    #[msg("ZIRAN minting has already ended.")]
    MintAlreadyRetired,

    #[msg("Only possible once the protocol is winding down.")]
    NotWoundDown,

    #[msg("Blessing ended with Genesis: the blessed set is fixed forever.")]
    BlessingEnded,

    #[msg("Acceleration ended with Genesis: there are no more rewards to mature.")]
    AccelerationEnded,

    #[msg("Test builds only.")]
    TestOnly,

    #[msg("Every opened window must be settled, and none open.")]
    NotAllSettled,

    #[msg("This window's outcome roll isn't available yet: it comes from the blocks after the reporting deadline.")]
    OutcomeRollNotYetDue,

    #[msg("This window's outcome roll has already been captured.")]
    OutcomeRollAlreadyCaptured,

    #[msg("Every confirmed fact in the window must be resolved against its outcome roll first.")]
    OutcomesPending,

    #[msg("A batch needs its accounts in whole groups (three per fact to vote, two to resolve or close), and no more reports than facts.")]
    BadBatch,

    #[msg("This fact has no record yet: its first vote must carry its details (signature and landing slot).")]
    FactNotReported,

    #[msg("Every fact in this batch is already closed.")]
    NothingToClose,

    #[msg("Fewer than 3 keepers are on the duty list: Genesis can't start and no new window can open until a third keeper is on it.")]
    TooFewKeepers,

    #[msg("This transaction doesn't carry the indexer's own signature over exactly this report: an indexer can only be accused of what it signed.")]
    ReportNotSigned,

    #[msg("The report's hash doesn't match the report.")]
    ReportHashMismatch,

    #[msg("This accusation is already decided.")]
    AccusationSettled,

    #[msg("This accusation wasn't decided in time and has lapsed.")]
    AccusationLapsed,

    #[msg("This accusation is still open: it can be closed once it is decided or has lapsed.")]
    AccusationStillOpen,

    #[msg("This indexer has already lost its stake.")]
    IndexerAlreadySlashed,

    #[msg("To have a step counted as a keeper's work, the keeper signs as the worker and passes its own work record - both, and its own.")]
    NotYourWorkRecord,

    #[msg("This keeper is still active: its work record is closed once it has left.")]
    StillAKeeper,

    #[msg("This keeper is still seasoning: 14 days after registering it joins the duty list, and only then can it signal.")]
    KeeperNotSeasoned,

    #[msg("This window can't be retired yet: 56 newer windows must have opened.")]
    WindowTooRecent,
    #[msg("This window still has open fact or payout records: close them first.")]
    FactsStillOpen,
    #[msg("Only a confirmed fact can be challenged.")]
    FactNotConfirmed,
    #[msg("Too few keepers besides the ones who vouched to judge a challenge: at least 3 are needed.")]
    TooFewToJudge,
    #[msg("This challenge is already upheld.")]
    ChallengeSettled,
    #[msg("This challenge wasn't upheld in time and has lapsed.")]
    ChallengeLapsed,
    #[msg("A keeper that vouched for the fact doesn't judge it.")]
    VouchedForIt,
    #[msg("This challenge hasn't been upheld.")]
    ChallengeNotUpheld,
    #[msg("This keeper didn't vouch for the challenged fact.")]
    DidNotVouch,
    #[msg("This keeper has already been dealt with for this challenge.")]
    AlreadyHandled,
    #[msg("Keepers that vouched for the false fact still have to be dealt with before the challenge closes.")]
    VouchersNotHandled,
    #[msg("This challenge is still open: it closes once it is upheld or has lapsed.")]
    ChallengeStillOpen,
    #[msg("This window's fact records can't be closed yet: they stand for one window's length after the window, so they can be challenged.")]
    FactsTooRecent,
    #[msg("Not the wallet's own ZIRAN account (its associated token account).")]
    WrongTokenAccount,
    #[msg("This report is too old to accuse: only reports about the current window or the two before can be (39N).")]
    ReportTooOld,
    #[msg("Pass the registration of every keeper who vouched for the fact, in order, each at its own address.")]
    VoucherRecordsMismatch,
    #[msg("No wind-down in the first 12 months after Genesis starts (D1, 39U).")]
    FirstYear,
    #[msg("This build has no token metadata link yet: upload it first (deploy/token/upload-metadata.ts), then build again (43B).")]
    TokenMetadataNotReady,
    #[msg("This wallet already has the most transactions that count in this window (50; 49A).")]
    AttemptCapReached,
    #[msg("This window is confirmed one wallet at a time: use submit_tallies (66A).")]
    WindowUsesTallies,
    #[msg("This window is confirmed one transaction at a time: use submit_facts.")]
    WindowUsesFacts,
    #[msg("Per-transaction voting isn't in this build: windows are confirmed one wallet at a time (67F).")]
    PerTransactionRetired,
    #[msg("Wallet votes open when the window closes (67B).")]
    TallyBeforeClose,
    #[msg("A wallet's tally must count 1 to 50 attempts, with slots in order (67A).")]
    BadTally,
    #[msg("Another version of this wallet's tally is already confirmed.")]
    TallyAlreadyConfirmed,
    #[msg("This entry isn't in the wallet's confirmed tally (67D).")]
    BadProof,
    #[msg("This attempt didn't match the window's character.")]
    NoMatch,
    #[msg("This wallet is already a hash winner in this window.")]
    AlreadyWon,
    #[msg("Winners can still be proven: the window can't be finalized yet (67D).")]
    ProofsPending,
    #[msg("Only the program's upgrade key can set where per-wallet tallies start, once, in a practice build (67F).")]
    TallyStartNotAllowed,
}
