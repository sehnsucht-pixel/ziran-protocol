use anchor_lang::prelude::*;

#[error_code]
pub enum MiningError {
    #[msg("All character slots have already been revealed.")]
    AllCharactersRevealed,

    #[msg("Maximum blessed wallet count has been reached.")]
    BlessedWalletCapReached,

    #[msg("This wallet has already been blessed.")]
    AlreadyBlessed,

    #[msg("Signer is not a registered keeper.")]
    NotAKeeper,

    #[msg("This keeper has already voted on this fact for this window.")]
    DuplicateVote,

    #[msg("This fact has already reached consensus and is finalized.")]
    FactAlreadyFinalized,

    #[msg("This fact has not yet reached 2/3 keeper consensus.")]
    ConsensusNotReached,

    #[msg("The resolution delay (landing_slot + RESOLUTION_DELAY_SLOTS) has not yet elapsed.")]
    ResolutionNotYetDue,

    #[msg("The target slot has aged out of the SlotHashes sysvar; this fact cannot be resolved and must be treated as expired.")]
    SlotHashExpired,

    #[msg("This fact's outcome has already been resolved.")]
    OutcomeAlreadyResolved,

    #[msg("The mining window referenced by this fact does not match the fact's window account.")]
    WindowMismatch,

    #[msg("Arithmetic overflow.")]
    Overflow,

    #[msg("The keeper set is full.")]
    KeeperSetFull,

    #[msg("fact_seed does not match sha256(tx_signature).")]
    InvalidFactSeed,
}
