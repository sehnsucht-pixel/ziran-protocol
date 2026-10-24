//! The upgradeable BPF loader, as governance uses it (step 4d-iii-b, decisions NNNN,
//! RRRR). No SDK dependency: the loader's account layouts and instruction encodings
//! are small and fixed (bincode; see solana-loader-v3-interface's state.rs and
//! instruction.rs), and are unit-tested below.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};

/// The upgradeable BPF loader (BPFLoaderUpgradeab1e11111111111111111111111).
pub const LOADER_ID: Pubkey = pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");

/// The six programs governance can upgrade or freeze, by index (a proposal's value).
pub const PROGRAM_IDS: [Pubkey; 6] = [
    ziran_mining::ID,
    pubkey!("6F5D9eJAt1vRCxEwKUoby9YmXjzWztfqAsP9CPeUZwCY"), // ziran-keeper
    pubkey!("BjkRYNzoRsG1sp6tiS9zSjHrQJzQTHcYBWzLDjX31xLE"), // ziran-indexer
    ziran_treasury::ID,
    ziran_amm::ID,
    crate::ID,
];

pub fn programdata_address(program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[program.as_ref()], &LOADER_ID).0
}

/// Buffer layout: u32 tag 1, then Option<Pubkey> authority (1 + 32 bytes); the
/// program bytes follow from offset 37.
pub const BUFFER_METADATA_LEN: usize = 37;
/// ProgramData layout: u32 tag 3, u64 slot, Option<Pubkey> authority (1 + 32).
pub const PROGRAMDATA_METADATA_LEN: usize = 45;

fn option_pubkey(data: &[u8]) -> Option<Option<Pubkey>> {
    match data.first()? {
        0 => Some(None),
        1 => Some(Some(Pubkey::new_from_array(data.get(1..33)?.try_into().ok()?))),
        _ => None,
    }
}

/// A buffer's write authority, or None if `data` isn't a buffer.
pub fn buffer_authority(data: &[u8]) -> Option<Option<Pubkey>> {
    if data.len() < BUFFER_METADATA_LEN || data[0..4] != [1, 0, 0, 0] {
        return None;
    }
    option_pubkey(&data[4..])
}

/// A program's upgrade authority, or None if `data` isn't a ProgramData account.
pub fn programdata_authority(data: &[u8]) -> Option<Option<Pubkey>> {
    if data.len() < PROGRAMDATA_METADATA_LEN || data[0..4] != [3, 0, 0, 0] {
        return None;
    }
    option_pubkey(&data[12..])
}

/// Loader `Upgrade` (instruction 3).
pub fn upgrade_ix(programdata: Pubkey, program: Pubkey, buffer: Pubkey, spill: Pubkey, authority: Pubkey) -> Instruction {
    Instruction {
        program_id: LOADER_ID,
        accounts: vec![
            AccountMeta::new(programdata, false),
            AccountMeta::new(program, false),
            AccountMeta::new(buffer, false),
            AccountMeta::new(spill, false),
            AccountMeta::new_readonly(anchor_lang::solana_program::sysvar::rent::ID, false),
            AccountMeta::new_readonly(anchor_lang::solana_program::sysvar::clock::ID, false),
            AccountMeta::new_readonly(authority, true),
        ],
        data: vec![3, 0, 0, 0],
    }
}

/// Loader `SetAuthority` (instruction 4) with no new authority: the program can never
/// be upgraded again.
pub fn freeze_ix(programdata: Pubkey, authority: Pubkey) -> Instruction {
    Instruction {
        program_id: LOADER_ID,
        accounts: vec![AccountMeta::new(programdata, false), AccountMeta::new_readonly(authority, true)],
        data: vec![4, 0, 0, 0],
    }
}

/// Loader `SetAuthority` (instruction 4) on a buffer: `current` (signing) hands its
/// write authority to `new` (39Q: governance pins an upload itself).
pub fn set_buffer_authority_ix(buffer: Pubkey, current: Pubkey, new: Pubkey) -> Instruction {
    Instruction {
        program_id: LOADER_ID,
        accounts: vec![
            AccountMeta::new(buffer, false),
            AccountMeta::new_readonly(current, true),
            AccountMeta::new_readonly(new, false),
        ],
        data: vec![4, 0, 0, 0],
    }
}

/// Loader `Close` (instruction 5) on a buffer: its lamports go to `recipient`.
pub fn close_buffer_ix(buffer: Pubkey, recipient: Pubkey, authority: Pubkey) -> Instruction {
    Instruction {
        program_id: LOADER_ID,
        accounts: vec![
            AccountMeta::new(buffer, false),
            AccountMeta::new(recipient, false),
            AccountMeta::new_readonly(authority, true),
        ],
        data: vec![5, 0, 0, 0],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_match_anchor_toml() {
        let toml = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../Anchor.toml")).unwrap();
        for (name, id) in ["ziran_mining", "ziran_keeper", "ziran_indexer", "ziran_treasury", "ziran_amm", "ziran_governance"].iter().zip(PROGRAM_IDS) {
            assert!(toml.contains(&format!("{name} = \"{id}\"")), "{name}");
        }
        assert_eq!(LOADER_ID.to_string(), "BPFLoaderUpgradeab1e11111111111111111111111");
    }

    #[test]
    fn layouts() {
        let who = Pubkey::new_unique();
        let mut buf = vec![1u8, 0, 0, 0, 1];
        buf.extend_from_slice(who.as_ref());
        buf.extend_from_slice(&[0xAA; 10]);
        assert_eq!(buffer_authority(&buf), Some(Some(who)));
        let mut none = vec![1u8, 0, 0, 0, 0];
        none.extend_from_slice(&[0; 32]);
        assert_eq!(buffer_authority(&none), Some(None));
        assert_eq!(buffer_authority(&[3, 0, 0, 0]), None);

        let mut pd = vec![3u8, 0, 0, 0];
        pd.extend_from_slice(&42u64.to_le_bytes());
        pd.push(1);
        pd.extend_from_slice(who.as_ref());
        assert_eq!(programdata_authority(&pd), Some(Some(who)));
        assert_eq!(programdata_authority(&buf), None);
    }
}
