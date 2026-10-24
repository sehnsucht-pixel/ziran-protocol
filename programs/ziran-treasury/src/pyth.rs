//! Reading Pyth's SOL/USD price (step 4c-i-b, decisions AAA, BBB, CCC).
//!
//! The account is Pyth's sponsored SOL/USD `PriceUpdateV2`, read directly from its
//! bytes rather than through Pyth's SDK crate (which supports Anchor only up to
//! 0.31). Layout, from pyth-network/pyth-crosschain (pyth_solana_receiver_sdk
//! price_update.rs and pythnet_sdk messages.rs), Borsh-encoded after Anchor's
//! 8-byte discriminator:
//!   write_authority: Pubkey (32)
//!   verification_level: enum { Partial { num_signatures: u8 } = 0, Full = 1 }
//!   price_message: feed_id [u8;32], price i64, conf u64, exponent i32,
//!                  publish_time i64, prev_publish_time i64, ema_price i64, ema_conf u64
//!   posted_slot: u64

use anchor_lang::prelude::*;

/// Pyth Solana Receiver program (owner of every price update account).
pub const PYTH_RECEIVER_ID: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
/// Pyth Price Feed (push oracle) program, which keeps the sponsored feeds updated.
pub const PYTH_PUSH_ORACLE_ID: Pubkey = pubkey!("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
/// Crypto.SOL/USD feed id (confirmed against Pyth's Hermes API, 2026-09-24).
pub const SOL_USD_FEED_ID: [u8; 32] = [
    239, 13, 139, 111, 218, 44, 235, 164, 29, 161, 93, 64, 149, 209, 218, 57, 42, 13, 47, 142, 208, 198, 199, 188, 15,
    76, 250, 200, 194, 128, 181, 109,
];
/// The sponsored SOL/USD price account: PDA [shard 0 (u16 LE), feed id] under the
/// push oracle program (derivation re-checked against Pyth's published address).
pub const SOL_USD_PRICE_ACCOUNT: Pubkey = pubkey!("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
/// sha256("account:PriceUpdateV2")[..8].
pub const PRICE_UPDATE_V2_DISCRIMINATOR: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];

/// Decision BBB: refuse prices older than 60 seconds...
pub const MAX_PRICE_AGE_SECS: i64 = 60;
/// ...or whose confidence band is wider than 1% of the price.
pub const MAX_CONF_BPS: u128 = 100;
/// Decision AAA: the keeper must deliver at least 99% of the SOL's USD value.
pub const MIN_OUT_BPS: u128 = 9_900;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct PythPrice {
    pub price: i64,
    pub conf: u64,
    pub exponent: i32,
    pub publish_time: i64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PriceRefusal {
    Malformed,
    NotFullyVerified,
    WrongFeed,
    Stale,
    NotPositive,
    TooUncertain,
    BadExponent,
}

fn i64_at(d: &[u8], o: usize) -> Option<i64> {
    Some(i64::from_le_bytes(d.get(o..o + 8)?.try_into().ok()?))
}

/// The fields of a PriceUpdateV2 that passed the structural checks: the right
/// account type, fully verified, the SOL/USD feed, no older than 60 s, a sane
/// exponent.
struct Fields {
    price: i64,
    conf: u64,
    exponent: i32,
    publish_time: i64,
    ema_price: i64,
    ema_conf: u64,
}

fn parse(data: &[u8], now: i64) -> std::result::Result<Fields, PriceRefusal> {
    if data.len() < 8 + 32 + 1 || data[..8] != PRICE_UPDATE_V2_DISCRIMINATOR {
        return Err(PriceRefusal::Malformed);
    }
    let msg = match data[40] {
        1 => 41, // Full
        0 => return Err(PriceRefusal::NotFullyVerified),
        _ => return Err(PriceRefusal::Malformed),
    };
    let feed = data.get(msg..msg + 32).ok_or(PriceRefusal::Malformed)?;
    if feed != SOL_USD_FEED_ID {
        return Err(PriceRefusal::WrongFeed);
    }
    let f = Fields {
        price: i64_at(data, msg + 32).ok_or(PriceRefusal::Malformed)?,
        conf: i64_at(data, msg + 40).ok_or(PriceRefusal::Malformed)? as u64,
        exponent: i32::from_le_bytes(data.get(msg + 48..msg + 52).ok_or(PriceRefusal::Malformed)?.try_into().unwrap()),
        publish_time: i64_at(data, msg + 52).ok_or(PriceRefusal::Malformed)?,
        ema_price: i64_at(data, msg + 68).ok_or(PriceRefusal::Malformed)?,
        ema_conf: i64_at(data, msg + 76).ok_or(PriceRefusal::Malformed)? as u64,
    };
    if f.publish_time.saturating_add(MAX_PRICE_AGE_SECS) < now {
        return Err(PriceRefusal::Stale);
    }
    if !(-18..=0).contains(&f.exponent) {
        return Err(PriceRefusal::BadExponent);
    }
    Ok(f)
}

/// A positive price whose confidence band is within 1%.
fn checked(price: i64, conf: u64, f: &Fields) -> std::result::Result<PythPrice, PriceRefusal> {
    if price <= 0 {
        return Err(PriceRefusal::NotPositive);
    }
    if u128::from(conf) * 10_000 > (price as u128) * MAX_CONF_BPS {
        return Err(PriceRefusal::TooUncertain);
    }
    Ok(PythPrice { price, conf, exponent: f.exponent, publish_time: f.publish_time })
}

/// Pyth's current SOL/USD price (decision BBB): fully verified, SOL/USD, no older
/// than 60 s, positive, confidence within 1%, a sane exponent.
pub fn read_sol_usd(data: &[u8], now: i64) -> std::result::Result<PythPrice, PriceRefusal> {
    let f = parse(data, now)?;
    checked(f.price, f.conf, &f)
}

/// Pyth's averaged (EMA) SOL/USD price (decision KKK), with the same checks.
pub fn read_sol_usd_ema(data: &[u8], now: i64) -> std::result::Result<PythPrice, PriceRefusal> {
    let f = parse(data, now)?;
    checked(f.ema_price, f.ema_conf, &f)
}

/// SOL's price in micro-USDC per SOL (6 decimals) from a Pyth price.
pub fn micro_usdc_per_sol(p: &PythPrice) -> Option<u128> {
    let shift = 6 + p.exponent; // exponent in -18..=0
    let price = p.price as u128;
    if shift >= 0 {
        price.checked_mul(10u128.checked_pow(shift as u32)?)
    } else {
        Some(price / 10u128.checked_pow((-shift) as u32)?)
    }
}

/// Minimum USDC units (6 decimals) the keeper must deliver for `lamports` of SOL
/// (9 decimals): value at the Pyth price x 99%, rounded down.
/// usdc = lamports x price x 10^exponent x 10^6 / 10^9 x 0.99
pub fn min_usdc_for(lamports: u64, p: &PythPrice) -> Option<u64> {
    // lamports x price / 10^(3 - exponent), exponent in -18..=0.
    let denom = 10u128.checked_pow(u32::try_from(3 - p.exponent).ok()?)?;
    let value = ziran_amm::math::mul_div(u128::from(lamports), p.price as u128, denom)?;
    u64::try_from(value * MIN_OUT_BPS / 10_000).ok()
}

/// Decision FFF: the ZIRAN/USDC opening price, in Q64.64 USDC units per ZIRAN unit,
/// from the ZIRAN/SOL price (Q64.64 lamports per ZIRAN unit) and Pyth's SOL/USD.
/// USDC units per lamport = price x 10^exponent x 10^6 / 10^9 = price / 10^(3 - exponent).
pub fn usdc_per_ziran_q64(sol_per_ziran_q64: u128, p: &PythPrice) -> Option<u128> {
    let denom = 10u128.checked_pow(u32::try_from(3 - p.exponent).ok()?)?;
    ziran_amm::math::mul_div(sol_per_ziran_q64, p.price as u128, denom)
}

/// The largest (ZIRAN, USDC) deposit out of what's available that sits at `price_q64`
/// (USDC units per ZIRAN unit, Q64.64), rounded down. The other side's remainder
/// waits for later pairings.
pub fn amounts_at_price(ziran: u64, usdc: u64, price_q64: u128) -> Option<(u64, u64)> {
    if price_q64 == 0 {
        return None;
    }
    let one = 1u128 << 64;
    let ziran_for_all_usdc = ziran_amm::math::mul_div(u128::from(usdc), one, price_q64)?;
    if ziran_for_all_usdc <= u128::from(ziran) {
        Some((ziran_for_all_usdc as u64, usdc))
    } else {
        let usdc_for_all_ziran = ziran_amm::math::mul_div(u128::from(ziran), price_q64, one)?;
        Some((ziran, u64::try_from(usdc_for_all_ziran).ok()?))
    }
}

#[cfg(test)]
pub(crate) fn encode(price: i64, conf: u64, exponent: i32, publish_time: i64, full: bool, feed: [u8; 32]) -> Vec<u8> {
    let mut d = PRICE_UPDATE_V2_DISCRIMINATOR.to_vec();
    d.extend([7u8; 32]); // write authority
    if full {
        d.push(1);
    } else {
        d.extend([0u8, 5]);
    }
    d.extend(feed);
    d.extend(price.to_le_bytes());
    d.extend(conf.to_le_bytes());
    d.extend(exponent.to_le_bytes());
    d.extend(publish_time.to_le_bytes());
    d.extend((publish_time - 1).to_le_bytes()); // prev_publish_time
    d.extend(price.to_le_bytes()); // ema_price
    d.extend(conf.to_le_bytes()); // ema_conf
    d.extend(123u64.to_le_bytes()); // posted_slot
    d
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_790_000_000;
    // SOL at $150.00000000 (Pyth publishes SOL/USD with exponent -8).
    fn good() -> Vec<u8> {
        encode(15_000_000_000, 5_000_000, -8, NOW - 5, true, SOL_USD_FEED_ID)
    }

    #[test]
    fn sponsored_account_address_is_the_documented_pda() {
        let (pda, _) = Pubkey::find_program_address(&[&0u16.to_le_bytes(), &SOL_USD_FEED_ID], &PYTH_PUSH_ORACLE_ID);
        assert_eq!(pda, SOL_USD_PRICE_ACCOUNT);
    }

    #[test]
    fn reads_a_good_price() {
        let p = read_sol_usd(&good(), NOW).unwrap();
        assert_eq!((p.price, p.exponent), (15_000_000_000, -8));
    }

    #[test]
    fn refuses_bad_prices() {
        assert!(read_sol_usd(&good(), NOW + 55).is_ok()); // exactly 60 s old: still fine
        assert_eq!(read_sol_usd(&good(), NOW + 56), Err(PriceRefusal::Stale)); // 61 s old
        let partial = encode(15_000_000_000, 1, -8, NOW, false, SOL_USD_FEED_ID);
        assert_eq!(read_sol_usd(&partial, NOW), Err(PriceRefusal::NotFullyVerified));
        let other = encode(15_000_000_000, 1, -8, NOW, true, [9; 32]);
        assert_eq!(read_sol_usd(&other, NOW), Err(PriceRefusal::WrongFeed));
        let wide = encode(15_000_000_000, 150_000_001, -8, NOW, true, SOL_USD_FEED_ID); // conf > 1%
        assert_eq!(read_sol_usd(&wide, NOW), Err(PriceRefusal::TooUncertain));
        let edge = encode(15_000_000_000, 150_000_000, -8, NOW, true, SOL_USD_FEED_ID); // exactly 1%
        assert!(read_sol_usd(&edge, NOW).is_ok());
        let neg = encode(-1, 0, -8, NOW, true, SOL_USD_FEED_ID);
        assert_eq!(read_sol_usd(&neg, NOW), Err(PriceRefusal::NotPositive));
        let mut bad = good();
        bad[0] ^= 1;
        assert_eq!(read_sol_usd(&bad, NOW), Err(PriceRefusal::Malformed));
        assert_eq!(read_sol_usd(&good()[..60], NOW), Err(PriceRefusal::Malformed));
    }

    #[test]
    fn opening_price_is_the_sol_price_times_pyth() {
        let p = read_sol_usd(&good(), NOW).unwrap(); // $150
        // ZIRAN at 0.001 SOL = 1_000_000 lamports per 1e9 ZIRAN units -> $0.15 per ZIRAN
        // = 150_000 USDC units per 1e9 ZIRAN units.
        let sol_per_ziran = (1u128 << 64) / 1_000; // 0.001 lamports per ZIRAN unit
        let target = usdc_per_ziran_q64(sol_per_ziran, &p).unwrap();
        let usdc_per_1e9_ziran = (target * 1_000_000_000) >> 64;
        assert!((149_999..=150_000).contains(&(usdc_per_1e9_ziran as u64)), "{usdc_per_1e9_ziran}");
        // 10,000 ZIRAN and 500 USDC queued at $0.15: only 3,333.33 ZIRAN fits; USDC all in.
        let (t, u) = amounts_at_price(10_000_000_000_000, 500_000_000, target).unwrap();
        assert_eq!(u, 500_000_000);
        assert!((3_333_333_333_000..=3_333_333_340_000).contains(&t), "{t}");
        // 1,000 ZIRAN and 500 USDC: all the ZIRAN fits, only $150 of the USDC.
        let (t, u) = amounts_at_price(1_000_000_000_000, 500_000_000, target).unwrap();
        assert_eq!(t, 1_000_000_000_000);
        assert!((149_999_000..=150_000_000).contains(&u), "{u}");
        assert_eq!(amounts_at_price(1, 1, 0), None);
    }

    #[test]
    fn ema_price_is_read_and_checked() {
        let d = good();
        let ema = read_sol_usd_ema(&d, NOW).unwrap();
        assert_eq!((ema.price, ema.exponent), (15_000_000_000, -8)); // fixture: EMA = spot
        assert_eq!(micro_usdc_per_sol(&ema), Some(150_000_000));
        // Stale is still refused.
        assert_eq!(read_sol_usd_ema(&d, NOW + 56), Err(PriceRefusal::Stale));
    }

    #[test]
    fn minimum_is_99_percent_of_value() {
        let p = read_sol_usd(&good(), NOW).unwrap();
        // 1 SOL at $150 -> $148.50 minimum.
        assert_eq!(min_usdc_for(1_000_000_000, &p), Some(148_500_000));
        // 3.372 SOL -> $505.80 x 0.99 = $500.742
        assert_eq!(min_usdc_for(3_372_000_000, &p), Some(500_742_000));
        // Mainnet-scale: 100,000 SOL.
        assert_eq!(min_usdc_for(100_000_000_000_000, &p), Some(14_850_000_000_000));
        assert_eq!(min_usdc_for(0, &p), Some(0));
    }
}
