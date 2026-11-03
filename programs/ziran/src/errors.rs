use anchor_lang::prelude::*;

#[error_code]
pub enum ZiranError {
    #[msg("Only the program's upgrade authority can initialize it")]
    NotUpgradeAuthority,
    #[msg("Genesis must start at least the countdown after deploy")]
    StartTooSoon,
    #[msg("Starting partway through the text is for test builds only")]
    TestBuildOnly,
    #[msg("That character is past the end of the text")]
    PastTheText,
    #[msg("The almanac account is the wrong size")]
    AlmanacWrongSize,
    #[msg("This window doesn't exist")]
    NoSuchWindow,
    #[msg("This window hasn't started yet")]
    WindowNotStarted,
    #[msg("This window is over")]
    WindowOver,
    #[msg("This window is already open")]
    WindowAlreadyOpen,
    #[msg("The recent block hashes couldn't be read")]
    SlotHashesUnavailable,
    #[msg("A link this build needs is still empty (deploy/token or deploy/nft)")]
    LinkNotReady,
}
