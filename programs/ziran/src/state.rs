use anchor_lang::prelude::*;

use crate::constants::TOTAL_CHARACTERS;

/// The genesis record (81E): written once at deploy, never changed. Everything a
/// reader needs to check the protocol's rules is here, and the program reads its
/// timing from it.
#[account]
#[derive(InitSpace)]
pub struct GenesisRecord {
    /// The upgrade authority that deployed and initialized the program (77G).
    pub deployer: Pubkey,
    /// The almanac: every window's record (81C).
    pub almanac: Pubkey,
    /// The ZIRAN mint (82A).
    pub ziran_mint: Pubkey,
    /// The NFTs' Core collection (82D).
    pub collection: Pubkey,
    /// When window `first_character` opens (77L).
    pub start_time: i64,
    /// The first window: 0 in production; later only in a test build (81F).
    pub first_character: u32,
    /// When the final meditation ends and every character is revealed (81D).
    pub genesis_ends_at: i64,
    /// When the final claim period ends and the mint is retired (80G).
    pub claims_end_at: i64,
    /// True for a test build - never on devnet or mainnet (81E).
    pub test_build: bool,

    pub window_secs: i64,
    pub meditation_secs: i64,
    pub final_claim_secs: i64,
    pub total_characters: u32,
    pub total_chapters: u8,
    /// SHA-256 of the text the protocol reveals.
    pub text_sha256: [u8; 32],

    pub nft_slot_base: u8,
    pub seat_proof_cap: u16,
    pub hash_odds: u16,
    pub seat_difficulty_bits: u8,
    pub draws_per_window: u8,
    pub ticket_target_per_slot: u16,
    /// A draw mints at most one NFT for this many tickets (93E).
    pub tickets_per_nft: u16,
    pub ticket_difficulty_start: u8,
    pub ticket_difficulty_floor: u8,
    pub shards: u8,
    /// Draw records kept in rotation (83H): clients need it to find a draw's record.
    pub draw_ring: u16,

    pub ziran_decimals: u8,
    pub supply_ceiling_units: u64,
    pub reward_numerator: u64,
    pub reward_denominator: u64,
    pub pay_split_bps: [u16; 3],
    pub maturation_start: u64,
    pub maturation_period_secs: i64,

    pub bump: u8,

    // 146C: the rest of the rules, so the record holds every one the program follows.
    /// The most tickets a draw takes per NFT slot (97C).
    pub tickets_per_slot_cap: u32,
    /// The most bits the ticket difficulty climbs after one draw (97B).
    pub retarget_max_climb: u8,
    /// Produced slots whose hashes make a roll (83D).
    pub roll_slots: u8,
    /// The first bits of a proof's win byte that must match the roll's (97E): odds 1 in 2^this.
    pub hash_match_bits: u8,
    /// NFTs a wallet may mint in a window (147A).
    pub wallet_mints_per_window: u8,
    /// ZIRAN burned to transmute an NFT, in base units (116K).
    pub transmute_cost_units: u64,
    /// NFT slots over the whole text (76B): every window's `nft_slot_base - chapter`, 215,859.
    pub total_nft_slots: u32,
    /// The least time between deploy and the start of Genesis: the public countdown (77L).
    pub min_countdown_secs: i64,
    /// Windows a shard account serves before it's reused (79I, 84G): a window closed after its
    /// shards moved on has no lottery (85I).
    pub shard_ring: u8,
}

/// One window's record in the almanac. Piece 1 fills the opening; later pieces add the
/// roll, the per-seat budget and the lottery (81C).
#[zero_copy]
#[derive(Default, Debug)]
pub struct WindowEntry {
    /// The window's seed (79D, 81B); zero until the window is opened.
    pub seed: [u8; 32],
    /// The slot the window was opened in; 0 means not opened (yet, or ever).
    pub opened_slot: u64,
    /// The time it was opened.
    pub opened_at: i64,
    /// The slot it was closed in, after its end; 0 while not closed (85A). Its roll comes
    /// from the slots after it (85B).
    pub closed_slot: u64,
    /// NFTs that existed when it was closed: each seat's budget is the reward divided by
    /// this (76M, 85A).
    pub nft_count: u32,
    /// Seats with proofs, and their proofs, added up from the 16 shards at the close.
    pub seats: u32,
    pub proofs: u32,
    /// The lottery's seat: its place within its shard, and the shard (85D).
    pub lottery_place: u32,
    pub lottery_shard: u8,
    /// The roll's byte a proof's win byte must match (79F, 85B).
    pub roll_byte: u8,
    /// 1 once the roll is captured.
    pub roll_captured: u8,
    /// `LOTTERY_*` below.
    pub lottery: u8,
    /// 1 if its roll aged out uncaptured (115A, 115C - the field 102B counted re-arms in):
    /// then no second roll is drawn; the window is settled with its hash and lottery pay void
    /// (participation is still paid; the void shares are never minted).
    pub rearms: u8,
    /// The highest difficulty any of its draws asked, and its tickets in all, added as each
    /// draw closes (103E) - kept here because draw records are reused after a day. Tickets
    /// as two little-endian bytes (`window_tickets`): at most 81 slots x 81 = 6,561.
    pub max_difficulty: u8,
    pub tickets: [u8; 2],
    /// Its proofs that won the hash, all seats, counted from the 16 shards when its roll is
    /// captured (120J): the hash-win pool is shared among these. 0 if none won, or if the
    /// hash pay is void (aged out, or closed after its shards were reused).
    pub matches: u32,
    /// The chain's pace measured when it was opened (148A): slots per 1,000 seconds, four
    /// little-endian bytes (the entry's spare room before 148, so the almanac's size is
    /// unchanged). Its rolls' fixed slots - the window's and its draws' - are counted at it.
    /// 0 for a window opened before 148, or never opened.
    pub pace: [u8; 4],
}

impl WindowEntry {
    /// Its tickets in all (103E).
    pub fn window_tickets(&self) -> u16 {
        u16::from_le_bytes(self.tickets)
    }

    /// The pace its rolls are counted at (148A): as measured at its opening, or the rule before
    /// 148 (400 ms a slot) for a window opened before it.
    pub fn roll_pace(&self) -> u32 {
        match u32::from_le_bytes(self.pace) {
            0 => crate::constants::LEGACY_PACE,
            p => p,
        }
    }
}

/// The lottery's state in a window's entry.
pub const LOTTERY_PENDING: u8 = 0;
pub const LOTTERY_DRAWN: u8 = 1;
/// No seat had proofs: nothing to draw.
pub const LOTTERY_NONE: u8 = 2;
/// The window was closed too late, after its shards had been reused: never minted (85I).
pub const LOTTERY_VOID: u8 = 3;

/// Every window's record, one entry per character (81C). Created once at deploy by the
/// deployer, who pays its rent; too big to create from inside a program, so the
/// deployer creates the account and `initialize` takes it over.
#[account(zero_copy)]
pub struct Almanac {
    pub entries: [WindowEntry; TOTAL_CHARACTERS as usize],
}

impl Almanac {
    pub const SPACE: usize = 8 + core::mem::size_of::<Almanac>();
}

/// The running ledger (83J): the current ticket difficulty and draw, and the NFT count.
#[account]
#[derive(InitSpace)]
pub struct Ledger {
    /// Leading-zero bits a ticket must reach (78B, 83I).
    pub difficulty: u8,
    /// The draw now taking tickets (its number across Genesis); `NO_DRAW` before the first.
    pub current_draw: u64,
    /// Tickets it has so far, and the number it aims for (10 per NFT slot).
    pub current_tickets: u32,
    pub current_target: u32,
    /// NFTs minted: the last mint number (82F). The next NFT is #(nft_count + 1).
    pub nft_count: u32,
    pub bump: u8,
    /// NFTs burned and counted (106B-106E). The NFTs that exist - each window's divisor at
    /// its close - are `nft_count - burned`; mint numbers and the slot limit never change.
    pub burned: u32,
    /// NFTs transmuted (116F), and the ZIRAN burned to transmute them, in base units.
    pub transmuted: u32,
    pub transmute_burned: u64,
    /// ZIRAN minted to seats over the protocol's life, in base units (120J): the 100M ceiling
    /// is checked against this, so a burn never makes room to mint again.
    pub minted: u64,
}

impl Ledger {
    /// The NFTs that exist now: minted less burned (106B).
    pub fn live_nfts(&self) -> u32 {
        self.nft_count.saturating_sub(self.burned)
    }
}

pub const NO_DRAW: u64 = u64::MAX;

/// One of the reused draw records (83H). Address: `["draw", position]`, position being
/// the draw's number modulo `DRAW_RING`. Taken over by each new draw at its position when the
/// draw is opened (102A).
#[account]
#[derive(InitSpace)]
pub struct DrawRecord {
    /// False until the record's first draw; afterwards it always holds some draw.
    pub in_use: bool,
    /// The draw it holds now. When a later draw at this position takes its first ticket,
    /// the record is reset and anything left from this one has expired (83H).
    pub draw: u64,
    pub window: u32,
    pub draw_in_window: u8,
    /// NFT slots in this draw (83C), and the difficulty its tickets had to reach.
    pub slots: u8,
    pub difficulty: u8,
    pub tickets: u32,
    /// The slot the draw was closed in, after its end; the roll comes from the slots
    /// after it (83D). 0 while not closed.
    pub closed_slot: u64,
    pub roll: [u8; 32],
    pub roll_captured: bool,
    /// How many tickets win (93E, 95C): set with the roll - the lesser of its slots and one
    /// per `TICKETS_PER_NFT` tickets.
    pub winners: u8,
    /// NFTs its winners have minted so far.
    pub minted: u8,
    pub bump: u8,
    /// The draw's own seed (102A): the newest block hash when it was opened, mixed with its
    /// number. Its tickets' puzzles use it, so no ticket can be worked on before the draw opens.
    pub seed: [u8; 32],
    /// The slot it was opened in.
    pub opened_slot: u64,
    /// 1 if its roll aged out uncaptured (115A, 115C - the field 102B counted re-arms in):
    /// then the draw has no winners and its tickets can be refunded.
    pub rearms: u8,
}

/// One ticket (79J): its own small account, its rent refunded when it is minted from or
/// closed (83F, 83G). Address: `["ticket", window, draw, owner, nonce]`, so a solution counts once.
#[account]
#[derive(InitSpace)]
pub struct Ticket {
    pub owner: Pubkey,
    pub draw: u64,
    /// Its draw record's position (the draw's number modulo `DRAW_RING`).
    pub position: u8,
    /// Its place in the draw's tickets, in the order they came in.
    pub number: u32,
    pub bump: u8,
    /// Who paid its rent, and gets it back (141B): the owner, or the owner's mining key.
    pub payer: Pubkey,
}

/// A holder's mining key (126H, 140A-140G): a key the holder names that may submit tickets,
/// mint wins and send seat proofs for them - never transfer, sell, burn or transmute, and
/// never hold what's earned (NFTs mint to the holder, pay goes to the holder). One per
/// holder; naming another replaces it. Address: `["mining_key", holder]`.
#[account]
#[derive(InitSpace)]
pub struct MiningKey {
    pub holder: Pubkey,
    pub key: Pubkey,
    pub bump: u8,
}

/// A wallet's minting record (147A-147E): the latest window it minted an NFT in. A wallet mints
/// at most one NFT a window - and only for a later window than its last, so a win kept back
/// can't be minted after a newer one (a win older than the wallet's latest mint lapses, 147B).
/// Made at the wallet's first mint, its rent paid by whoever sends that mint (the wallet, or its
/// mining key - which counts as the wallet, 147E). Address: `["wallet_record", wallet]`.
#[account]
#[derive(InitSpace)]
pub struct WalletRecord {
    pub wallet: Pubkey,
    /// The window of its latest mint.
    pub last_window: u32,
    /// NFTs it has minted in all.
    pub minted: u32,
    pub bump: u8,
}

impl WalletRecord {
    /// Whether this wallet may still mint, or enter a draw, in `window` (147A, 147C): a record
    /// not yet made (all zeros) has minted nothing.
    pub fn may_mint_in(&self, window: u32) -> bool {
        self.wallet == Pubkey::default() || window > self.last_window
    }
}

/// An NFT's record (79C): lives forever. Address: `["nft_record", number]`. Piece 4 adds
/// its seat.
#[account]
#[derive(InitSpace)]
pub struct NftRecord {
    pub asset: Pubkey,
    /// Its mint number, #1 onward (82E, 82F).
    pub number: u32,
    /// The chapter of the window it was drawn in (78C), and that window and draw.
    pub chapter: u8,
    pub window: u32,
    pub draw: u8,
    pub minted_at: i64,
    /// Who held it last as far as this program has seen, and since when (76E).
    pub last_holder: Pubkey,
    pub held_since: i64,
    pub bump: u8,
    /// Its seat: the latest window it mined (84A-84F). `NO_WINDOW` until it first mines.
    pub seat: Seat,
    /// Its record over its whole life, kept as each seat is paid (93B) - it travels with
    /// the NFT, so anyone (a buyer, say) can read what it has earned.
    pub totals: NftTotals,
    /// When its burn was counted (106C, 106D); 0 while it exists. The record stays forever.
    pub burned_at: i64,
    /// When it was transmuted to its chapter's opened art (116F); 0 if never. One-way.
    pub transmuted_at: i64,
}

/// An NFT's lifetime totals (93B), all from paid seats.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace, Debug, Default, PartialEq, Eq)]
pub struct NftTotals {
    /// ZIRAN paid for its seats, in base units.
    pub paid: u64,
    /// Seats paid: windows it mined in.
    pub seats: u32,
    /// Proofs counted in those seats.
    pub proofs: u64,
    /// Proofs that won the hash (their byte matched the window's roll).
    pub hash_wins: u32,
    /// Windows whose lottery it won.
    pub lottery_wins: u32,
}

pub const NO_WINDOW: u32 = u32::MAX;

/// An NFT's seat in one window (76G, 79C, 79F, 84A-84G).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace, Debug, PartialEq, Eq)]
pub struct Seat {
    pub window: u32,
    /// The wallet whose proofs these are, and who is paid for them (76Q, 84F).
    pub holder: Pubkey,
    pub proofs: u8,
    /// The lowest counter the next proof may use (84B).
    pub next_counter: u64,
    /// One byte of each proof's hash, in order: a proof wins the hash if its byte matches
    /// the window's roll (79F, 84C).
    pub bytes: [u8; 50],
    /// Maturation, measured at the seat's first submission in the window (84E).
    pub maturation: u64,
    /// Its shard and its place among that shard's seats this window (84G).
    pub shard: u8,
    pub place: u32,
    /// True once its pay has been minted (85F).
    pub settled: bool,
}

impl Default for Seat {
    fn default() -> Self {
        Seat {
            window: NO_WINDOW,
            holder: Pubkey::default(),
            proofs: 0,
            next_counter: 0,
            bytes: [0; 50],
            maturation: 0,
            shard: 0,
            place: 0,
            settled: false,
        }
    }
}

/// One part of a window's running totals (79I, 84G). Address: `["shard", ring, shard]`,
/// ring being the window modulo `SHARD_RING`: reused every fourth window.
#[account]
#[derive(InitSpace)]
pub struct Shard {
    pub in_use: bool,
    pub window: u32,
    /// Seats in this shard with proofs this window, and their proofs.
    pub seats: u32,
    pub proofs: u32,
    pub bump: u8,
    /// Its proofs this window by the first 6 bits of their win byte (120J): once the roll is
    /// known, the bucket of the roll byte's first 6 bits is how many of them won the hash.
    pub buckets: [u32; HASH_BUCKETS],
}

/// One bucket for each value of a win byte's first `HASH_MATCH_BITS` bits (120J).
pub const HASH_BUCKETS: usize = crate::constants::HASH_ODDS as usize;

/// The bucket a win byte falls in (120J): its first `HASH_MATCH_BITS` bits.
pub fn hash_bucket(byte: u8) -> usize {
    usize::from(byte >> (8 - crate::constants::HASH_MATCH_BITS))
}
