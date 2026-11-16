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
    #[msg("This window hasn't been opened yet - it has no seed")]
    WindowNotOpen,
    #[msg("This draw doesn't exist")]
    NoSuchDraw,
    #[msg("This draw hasn't started yet")]
    DrawNotStarted,
    #[msg("This draw is over")]
    DrawOver,
    #[msg("This draw has no NFT slots")]
    NoSlotsInDraw,
    #[msg("Not a valid solution to this ticket's puzzle")]
    InvalidSolution,
    #[msg("The solution doesn't reach the draw's difficulty")]
    TooEasy,
    #[msg("This draw is full: it has taken 81 tickets for each of its NFT slots")]
    DrawFull,
    #[msg("The draw record holds a later draw")]
    DrawRecordAhead,
    #[msg("The draw record holds a different draw")]
    WrongDraw,
    #[msg("This draw isn't over yet")]
    DrawNotOver,
    #[msg("This draw is already closed")]
    DrawAlreadyClosed,
    #[msg("This draw hasn't been closed")]
    DrawNotClosed,
    #[msg("This roll is already captured")]
    RollAlreadyCaptured,
    #[msg("The blocks this roll needs haven't all been produced yet")]
    RollNotYet,
    #[msg("This draw's roll hasn't been captured yet")]
    NoRollYet,
    #[msg("This ticket didn't win")]
    NotAWinner,
    #[msg("This ticket won: its owner mints from it")]
    StillToMint,
    #[msg("Wrong mint number - the next NFT has a different number")]
    WrongNumber,
    #[msg("That isn't the ticket's owner")]
    NotTheOwner,
    #[msg("Wrong draw record position for this draw")]
    WrongPosition,
    #[msg("That account isn't a Core NFT")]
    NotACoreAsset,
    #[msg("Only the NFT's holder can mine with it")]
    NotTheHolder,
    #[msg("Another wallet already has this NFT's seat this window")]
    SeatTaken,
    #[msg("Each proof's counter must be higher than the last")]
    CounterTooLow,
    #[msg("Not a proof: the hash doesn't match the character's")]
    NotAProof,
    #[msg("This seat already has its 50 proofs")]
    SeatFull,
    #[msg("No proofs given")]
    NoProofs,
    #[msg("Wrong shard for this NFT and window")]
    WrongShard,
    #[msg("This window isn't over yet")]
    WindowNotOver,
    #[msg("This window is already closed")]
    WindowAlreadyClosed,
    #[msg("This window hasn't been closed")]
    WindowNotClosed,
    #[msg("Settle this NFT's last seat first")]
    SettleFirst,
    #[msg("This NFT has no seat to settle")]
    NoSeat,
    #[msg("This seat is already settled")]
    AlreadySettled,
    #[msg("The final claim period is over")]
    ClaimsOver,
    #[msg("The final claim period isn't over yet")]
    ClaimsStillOpen,
    #[msg("This draw hasn't been opened yet")]
    DrawNotOpen,
    #[msg("This draw is already open")]
    DrawAlreadyOpen,
    #[msg("This NFT has been burned")]
    NftBurned,
    #[msg("This NFT still exists: there is no burn to count")]
    NotBurned,
    #[msg("This NFT's seat is in a window not yet closed: its burn counts once that window closes")]
    SeatStillOpen,
    #[msg("This NFT's chapter isn't complete yet: it can be transmuted once its last character is revealed")]
    ChapterNotComplete,
    #[msg("This NFT is already transmuted")]
    AlreadyTransmuted,
    #[msg("The seat's holder has no ZIRAN account yet: only they, or the NFT's holder now, can open it")]
    HolderHasNoZiranAccount,
    #[msg("This key isn't the holder's mining key")]
    NotTheMiningKey,
    #[msg("This wallet has already minted an NFT in this window or a later one: one a wallet a window (147A)")]
    WalletMintedThisWindow,
}
