//! Ziran Protocol: revealing the Tao Te Ching on Solana, one character a window, by
//! proof of work (ARCHITECTURE.md, decisions 76-81). One program (77A).
//!
//! Piece 1 (81A-81F): the genesis record, the clock, window seeds and the reveal.
//! Piece 2 (82A-82H): the ZIRAN mint and its locked metadata, and the NFT collection.
//! Piece 3 (83A-83K): tickets, the six draws a window, the retarget, minting the winners' NFTs.
//! Piece 4 (84A-84I): seat proofs - the character puzzle, the 50-proof cap, maturation, shards.
//! Piece 5 (85A-85J): closing windows, their rolls and lotteries, settling seats, the deadline.
//! Burns (106B-106E): an NFT burned is no longer counted in the windows after it.
#![allow(unexpected_cfgs)]

use anchor_lang::prelude::*;

pub mod constants;
pub mod draws;
pub mod errors;
pub mod instructions;
pub mod links;
pub mod rewards;
pub mod schedule;
pub mod seats;
pub mod state;
pub mod text_table;

use instructions::*;

// The program's address (121A, 154D). A build for a local chain (test or play, with `localnet`)
// has the local-test address, for which no private key is kept anywhere. The production
// build has the address of the chain it's for: `deploy/devnet.sh key` (devnet) or
// `deploy/mainnet.sh key` (mainnet) makes that chain's program key on the dev's laptop and
// writes its address on the line marked below, marked with the chain. So a test or play
// build can never run at a real chain's address, nor production at the local one.
#[cfg(feature = "localnet")]
declare_id!("71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW");
#[cfg(not(feature = "localnet"))]
declare_id!("DVmYp2c18Z7SLTetpszTGTWNT3TeJ1Y2wmCBNu89URzV"); // mainnet-address

#[program]
pub mod ziran {
    use super::*;

    /// Deploy-time, upgrade authority only: the genesis record and the almanac (81C, 81E).
    pub fn initialize(ctx: Context<Initialize>, start_time: i64, first_character: u32) -> Result<()> {
        instructions::initialize::initialize_handler(ctx, start_time, first_character)
    }

    /// Anyone, once: ZIRAN's locked token metadata (82B).
    pub fn write_token_metadata(ctx: Context<WriteTokenMetadata>) -> Result<()> {
        instructions::write_token_metadata::write_token_metadata_handler(ctx)
    }

    /// Anyone, once a window's time has come: record its seed (79D, 81B).
    pub fn open_window(ctx: Context<OpenWindow>, window: u32) -> Result<()> {
        instructions::open_window::open_window_handler(ctx, window)
    }

    /// Anyone, once a draw's time has come: its seed, difficulty and record (102A).
    pub fn open_draw(ctx: Context<OpenDraw>, window: u32, draw: u8, position: u8) -> Result<()> {
        instructions::open_draw::open_draw_handler(ctx, window, draw, position)
    }

    /// A wallet enters an open draw with a drillx solution (83A).
    pub fn submit_ticket(
        ctx: Context<SubmitTicket>,
        window: u32,
        draw: u8,
        position: u8,
        nonce: [u8; 8],
        digest: [u8; 16],
    ) -> Result<()> {
        instructions::submit_ticket::submit_ticket_handler(ctx, window, draw, position, nonce, digest)
    }

    /// Anyone, after a draw ends: record the slot it closes in (83D).
    pub fn close_draw(ctx: Context<DrawStep>, window: u32, draw: u8, position: u8) -> Result<()> {
        instructions::draw_roll::close_draw_handler(ctx, window, draw, position)
    }

    /// Anyone, 32 produced slots later: the draw's roll (83D).
    pub fn capture_draw_roll(ctx: Context<DrawStep>, window: u32, draw: u8, position: u8) -> Result<()> {
        instructions::draw_roll::capture_draw_roll_handler(ctx, window, draw, position)
    }

    /// The holder's mining key enters a draw for them (126H, 140A): the ticket the holder's,
    /// its rent the key's (141B).
    pub fn submit_ticket_by_key(
        ctx: Context<SubmitTicketByKey>,
        window: u32,
        draw: u8,
        position: u8,
        nonce: [u8; 8],
        digest: [u8; 16],
    ) -> Result<()> {
        instructions::submit_ticket::submit_ticket_by_key_handler(ctx, window, draw, position, nonce, digest)
    }

    /// The holder's mining key mints a winning ticket of theirs, the NFT to the holder (140A, 140B).
    pub fn mint_nft_by_key(ctx: Context<MintNftByKey>, window: u32, draw: u8, position: u8, number: u32) -> Result<()> {
        instructions::mint_nft::mint_nft_by_key_handler(ctx, window, draw, position, number)
    }

    /// The holder's mining key sends proofs for the holder's NFT, while it's still theirs (140A, 140C).
    pub fn submit_proofs_by_key(
        ctx: Context<SubmitProofsByKey>,
        window: u32,
        number: u32,
        ring: u8,
        part: u8,
        counters: Vec<u64>,
    ) -> Result<()> {
        instructions::submit_proofs::submit_proofs_by_key_handler(ctx, window, number, ring, part, counters)
    }

    /// The holder names their mining key, replacing any before (140C, 140G).
    pub fn set_mining_key(ctx: Context<SetMiningKey>, key: Pubkey) -> Result<()> {
        instructions::mining_key::set_mining_key_handler(ctx, key)
    }

    /// The holder removes their mining key (140C).
    pub fn clear_mining_key(ctx: Context<ClearMiningKey>) -> Result<()> {
        instructions::mining_key::clear_mining_key_handler(ctx)
    }

    /// A winning ticket's owner mints their NFT (83F).
    pub fn mint_nft(ctx: Context<MintNft>, window: u32, draw: u8, position: u8, number: u32) -> Result<()> {
        instructions::mint_nft::mint_nft_handler(ctx, window, draw, position, number)
    }

    /// An NFT's holder submits proofs for its seat in the open window (84A).
    pub fn submit_proofs(
        ctx: Context<SubmitProofs>,
        window: u32,
        number: u32,
        ring: u8,
        part: u8,
        counters: Vec<u64>,
    ) -> Result<()> {
        instructions::submit_proofs::submit_proofs_handler(ctx, window, number, ring, part, counters)
    }

    /// Anyone, after a window ends: record its NFT count and add up its shards (85A).
    pub fn close_window<'info>(ctx: Context<'_, '_, 'info, 'info, WindowStep<'info>>, window: u32) -> Result<()> {
        instructions::window_close::close_window_handler(ctx, window)
    }

    /// Anyone, 32 produced slots later: the window's roll byte and lottery seat (85B, 85D).
    pub fn capture_window_roll<'info>(ctx: Context<'_, '_, 'info, 'info, WindowStep<'info>>, window: u32) -> Result<()> {
        instructions::window_close::capture_window_roll_handler(ctx, window)
    }

    /// Anyone: pay an NFT's last seat to its holder (85F).
    pub fn settle(ctx: Context<Settle>, number: u32) -> Result<()> {
        instructions::settle::settle_handler(ctx, number)
    }

    /// The holder burns their NFT; every window closed afterwards counts one fewer (106C).
    pub fn burn_nft(ctx: Context<BurnNft>, number: u32) -> Result<()> {
        instructions::burn::burn_nft_handler(ctx, number)
    }

    /// The holder transmutes their NFT to its chapter's opened art once the chapter is
    /// complete, burning ZIRAN for it (116A-116F). No effect on mining or pay.
    pub fn transmute(ctx: Context<Transmute>, number: u32) -> Result<()> {
        instructions::transmute::transmute_handler(ctx, number)
    }

    /// Anyone: count an NFT burned from its holder's wallet (106D).
    pub fn record_burn(ctx: Context<RecordBurn>, number: u32) -> Result<()> {
        instructions::burn::record_burn_handler(ctx, number)
    }

    /// Anyone, after the final claim period: remove ZIRAN's mint authority for good (85H).
    pub fn retire_mint(ctx: Context<RetireMint>) -> Result<()> {
        instructions::retire_mint::retire_mint_handler(ctx)
    }

    /// Anyone: a ticket that can no longer mint, its rent to its owner (83G, 83H).
    pub fn close_ticket(ctx: Context<CloseTicket>) -> Result<()> {
        instructions::close_ticket::close_ticket_handler(ctx)
    }
}

#[cfg(test)]
mod tests {
    use crate::constants::*;
    use crate::text_table::{CHAPTER_LENGTHS, TEXT, TEXT_SHA256};

    #[test]
    fn the_text_matches_chapters_json() {
        let json = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../data/chapters.json")).unwrap();
        let start = json.find("\"full_text\": \"").unwrap() + "\"full_text\": \"".len();
        let end = start + json[start..].find('"').unwrap();
        assert_eq!(&json[start..end], TEXT);
        assert_eq!(TEXT.chars().count(), TOTAL_CHARACTERS as usize);
        assert!(TEXT.chars().all(|c| c.len_utf8() == 3));
        assert_eq!(solana_sha256_hasher::hash(TEXT.as_bytes()).to_bytes(), TEXT_SHA256);
        assert_eq!(&TEXT[0..3], "道");
    }

    #[test]
    fn nft_slots_sum_to_the_ceiling() {
        let mut total: u32 = 0;
        for (c, &len) in CHAPTER_LENGTHS.iter().enumerate() {
            total += u32::from(len) * u32::from(nft_slots_for_chapter(c as u8 + 1));
        }
        assert_eq!(total, 215_859, "76B / 77K");
        assert_eq!(nft_slots_for_chapter(1), 81);
        assert_eq!(nft_slots_for_chapter(81), 1);
    }

    #[test]
    fn reward_per_character_times_characters_is_the_ceiling() {
        let units = SUPPLY_CEILING_UNITS as u128;
        let per = units * REWARD_NUMERATOR as u128 / (REWARD_DENOMINATOR as u128 * 100_000_000);
        assert_eq!(per * TOTAL_CHARACTERS as u128 / 1_000_000_000, 99_999_999); // rounding down only
        assert_eq!(PAY_SPLIT_BPS.iter().map(|&b| b as u32).sum::<u32>(), 10_000);
    }

    #[test]
    fn a_windows_tickets_fit_its_two_bytes() {
        // 103E: the most a window can take is its slots (81 at most) x 81 tickets a slot.
        let most = u32::from(nft_slots_for_chapter(1)) * TICKETS_PER_SLOT_CAP;
        assert_eq!(most, 6_561);
        assert!(most <= u32::from(u16::MAX));
        let e = crate::state::WindowEntry { tickets: 6_561u16.to_le_bytes(), ..Default::default() };
        assert_eq!(e.window_tickets(), 6_561);
    }

    #[test]
    fn one_nft_a_wallet_a_window() {
        // 147A: a wallet that has never minted may mint in any window, window 0 included; after a
        // mint in window 5 only later windows - not 5 again, nor a win kept back from 4 (147B).
        use crate::state::WalletRecord;
        let none = WalletRecord { wallet: Default::default(), last_window: 0, minted: 0, bump: 0 };
        assert!(none.may_mint_in(0) && none.may_mint_in(5_287));
        let r = WalletRecord { wallet: anchor_lang::prelude::Pubkey::new_unique(), last_window: 5, minted: 1, bump: 0 };
        assert!(!r.may_mint_in(5), "the same window");
        assert!(!r.may_mint_in(4), "an older win");
        assert!(r.may_mint_in(6));
        let first = WalletRecord { last_window: 0, ..r };
        assert!(!first.may_mint_in(0), "minted in window 0: not again there");
    }

    #[test]
    fn the_almanac_size() {
        // 5,288 entries of 88 bytes: about 465 KB (81C, 85J; 120J added the matches).
        assert_eq!(core::mem::size_of::<crate::state::WindowEntry>(), 88);
        assert_eq!(crate::state::Almanac::SPACE, 8 + 5_288 * 88);
    }
}
