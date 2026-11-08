//! Names and links for ZIRAN, the collection and the NFTs (82B, 82D, 82E, 82H).
//! The links are fixed when the program is built: each is read from a file under
//! `deploy/` that holds one Arweave link, filled once the files are uploaded.

use crate::constants::TEST_BUILD;

/// ZIRAN's name and ticker (43D, 24F): 自然.
pub const TOKEN_NAME: &str = "Ziran Protocol";
pub const TOKEN_SYMBOL: &str = "ZIRAN";
/// The collection's name (82D).
pub const COLLECTION_NAME: &str = "Ziran Protocol";

const TOKEN_URI_FILE: &str = include_str!("../../../deploy/token/metadata-uri.txt");
const COLLECTION_URI_FILE: &str = include_str!("../../../deploy/nft/collection-uri.txt");
const CHAPTERS_URI_FILE: &str = include_str!("../../../deploy/nft/chapters-uri.txt");
const TRANSMUTED_URI_FILE: &str = include_str!("../../../deploy/nft/transmuted-uri.txt");

/// Stand-ins a test build uses while the real links are empty (82H).
const TEST_COLLECTION_URI: &str = "https://arweave.net/ziran-test-collection.json";
const TEST_CHAPTERS_URI: &str = "https://arweave.net/ziran-test-chapters";
const TEST_TRANSMUTED_URI: &str = "https://arweave.net/ziran-test-transmuted";

/// ZIRAN's link; empty until uploaded (the token-metadata step then refuses).
pub fn token_uri() -> &'static str {
    TOKEN_URI_FILE.trim()
}

/// The collection's link: the file's, or the test stand-in in a test build. `None` in a
/// production build while the file is empty, so it can't be initialized without one.
pub fn collection_uri() -> Option<&'static str> {
    pick(COLLECTION_URI_FILE.trim(), TEST_COLLECTION_URI)
}

/// The folder of chapter files, as for the collection's link.
pub fn chapters_uri() -> Option<&'static str> {
    pick(CHAPTERS_URI_FILE.trim(), TEST_CHAPTERS_URI)
}

/// The folder of transmuted chapter files (116I), as for the collection's link. Its
/// files are named as the chapters folder's: `<chapter>.json`.
pub fn transmuted_uri() -> Option<&'static str> {
    pick(TRANSMUTED_URI_FILE.trim(), TEST_TRANSMUTED_URI)
}

fn pick(real: &'static str, test: &'static str) -> Option<&'static str> {
    if !real.is_empty() {
        Some(real)
    } else if TEST_BUILD {
        Some(test)
    } else {
        None
    }
}

/// An NFT's name: its chapter and its place in mint order across the collection (82E).
pub fn nft_name(chapter: u8, number: u32) -> String {
    format!("Ziran · Chapter {} · #{}", chapter, number)
}

/// An NFT's link: its chapter's file in the chapters folder (82E).
pub fn nft_uri(chapters: &str, chapter: u8) -> String {
    format!("{}/{}.json", chapters.trim_end_matches('/'), chapter)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_links_fit_metaplex_limits() {
        // Token Metadata: name at most 32 bytes, symbol 10, link 200.
        assert!(TOKEN_NAME.len() <= 32 && TOKEN_SYMBOL.len() <= 10 && token_uri().len() <= 200);
        assert_eq!((TOKEN_NAME, TOKEN_SYMBOL), ("Ziran Protocol", "ZIRAN"));
        // The longest NFT name: chapter 81, the last of 215,859.
        assert_eq!(nft_name(81, 215_859), "Ziran · Chapter 81 · #215859");
        assert!(nft_name(81, 215_859).len() <= 32);
    }

    #[test]
    fn links_are_permanent_arweave_links() {
        for uri in [token_uri(), COLLECTION_URI_FILE.trim(), CHAPTERS_URI_FILE.trim(), TRANSMUTED_URI_FILE.trim()] {
            assert!(uri.is_empty() || (uri.starts_with("https://arweave.net/") && !uri.contains(char::is_whitespace)));
        }
    }

    #[test]
    fn chapter_links() {
        assert_eq!(nft_uri("https://arweave.net/abc", 12), "https://arweave.net/abc/12.json");
        assert_eq!(nft_uri("https://arweave.net/abc/", 1), "https://arweave.net/abc/1.json");
    }

    #[test]
    fn a_production_build_needs_real_links() {
        assert_eq!(pick("https://arweave.net/x", "t"), Some("https://arweave.net/x"));
        assert_eq!(pick("", "t"), if TEST_BUILD { Some("t") } else { None });
    }
}
