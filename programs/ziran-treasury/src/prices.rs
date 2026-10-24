//! The pairing price guard's memory (decision LLLLLLLL, dev 2026-10-01).
//!
//! Pairing is refused while a pool's spot price is more than 5% off its time-weighted
//! average over roughly the last 30 minutes (production). The first guard (4c-i-a)
//! averaged "since the last pairing", which in a steadily trending market is always
//! more than 5% behind spot - the stress run on the tower refused every pairing for
//! hours (1,626 refusals). A short recent average follows a steady trend but still
//! catches a sudden push just before a pairing.
//!
//! The pools keep a running sum of price x seconds (`price_cumulative_q64`); the
//! average between two moments is the difference of two readings over the seconds
//! between them. `PriceLog` keeps the last 16 readings of one pool, taken by a
//! permissionless crank (`observe_prices`) at most once per `OBS_INTERVAL_SECS`, so a
//! burst of fresh readings can never push the older ones out. The guard measures from
//! the newest reading that is at least `LOOKBACK_SECS` old - never a fresh one, so a
//! reading planted right after a price push can't vouch for it.

use anchor_lang::prelude::*;

pub const PRICE_LOG_SEED: &[u8] = b"price_log";
pub const PRICE_LOG_LEN: usize = 16;

/// At most one reading per interval: 5 minutes in production.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const OBS_INTERVAL_SECS: i64 = 5 * 60;
#[cfg(feature = "test-timing")]
pub const OBS_INTERVAL_SECS: i64 = 3;
#[cfg(feature = "sim-timing")]
pub const OBS_INTERVAL_SECS: i64 = 5 * 60 / 10;

/// How far back the guard's average reaches: 30 minutes in production.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const LOOKBACK_SECS: i64 = 30 * 60;
#[cfg(feature = "test-timing")]
pub const LOOKBACK_SECS: i64 = 12;
#[cfg(feature = "sim-timing")]
pub const LOOKBACK_SECS: i64 = 30 * 60 / 10;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Obs {
    pub at: i64,
    pub cumulative: u128,
}

/// One pool's recent price readings. PDA `[b"price_log", pool]`.
#[account]
#[derive(Default)]
pub struct PriceLog {
    pub pool: Pubkey,
    /// Readings, oldest overwritten first; `count` of them are valid.
    pub obs: [Obs; PRICE_LOG_LEN],
    pub next: u8,
    pub count: u8,
    pub bump: u8,
}

impl PriceLog {
    pub const SPACE: usize = 8 + 32 + PRICE_LOG_LEN * (8 + 16) + 1 + 1 + 1;

    fn newest(&self) -> Option<Obs> {
        if self.count == 0 {
            return None;
        }
        Some(self.obs[(self.next as usize + PRICE_LOG_LEN - 1) % PRICE_LOG_LEN])
    }

    /// Adds a reading unless the last one is less than `OBS_INTERVAL_SECS` old.
    /// Returns whether it was added.
    pub fn record(&mut self, now: i64, cumulative: u128) -> bool {
        if let Some(last) = self.newest() {
            if now - last.at < OBS_INTERVAL_SECS {
                return false;
            }
        }
        self.obs[self.next as usize] = Obs { at: now, cumulative };
        self.next = ((self.next as usize + 1) % PRICE_LOG_LEN) as u8;
        self.count = (self.count as usize + 1).min(PRICE_LOG_LEN) as u8;
        true
    }

    /// The reading the guard measures from: the newest one at least `LOOKBACK_SECS`
    /// old. If none is that old yet (a pool only just opened, or the crank only just
    /// started), the oldest reading at least one interval old; otherwise none.
    pub fn reference(&self, now: i64) -> Option<Obs> {
        let valid = || (0..self.count as usize).map(|k| self.obs[(self.next as usize + PRICE_LOG_LEN - 1 - k) % PRICE_LOG_LEN]);
        if let Some(o) = valid().find(|o| now - o.at >= LOOKBACK_SECS) {
            return Some(o);
        }
        valid().filter(|o| now - o.at >= OBS_INTERVAL_SECS).last()
    }

    /// The newest reading at least `LOOKBACK_SECS` old, and nothing younger (39A, 39D):
    /// for the moments when a price is set or a guard must have something real to
    /// compare with - the ZIRAN/USDC opening, and its pairings right after.
    pub fn settled_reference(&self, now: i64) -> Option<Obs> {
        (0..self.count as usize)
            .map(|k| self.obs[(self.next as usize + PRICE_LOG_LEN - 1 - k) % PRICE_LOG_LEN])
            .find(|o| now - o.at >= LOOKBACK_SECS)
    }
}

/// A pool's time-weighted price (Q64.64 quote units per ZIRAN unit) from the log's
/// settled reference to `now` (39A, 39E). None if the log has no reading that old yet.
pub fn settled_average(pool: &ziran_amm::Pool, log: &PriceLog, now: i64) -> Option<u128> {
    let o = log.settled_reference(now)?;
    let span = now - o.at;
    if span <= 0 {
        return None;
    }
    let cum_now = cumulative_now(pool, now)?;
    Some(cum_now.wrapping_sub(o.cumulative) / span as u128)
}

/// The pool's running price sum brought up to `now` (as the AMM would at its next update).
pub fn cumulative_now(pool: &ziran_amm::Pool, now: i64) -> Option<u128> {
    let spot = ziran_amm::math::price_q64(pool.quote_reserve, pool.ziran_reserve)?;
    Some(pool.price_cumulative_q64.wrapping_add(spot.wrapping_mul((now - pool.last_update).max(0) as u128)))
}

/// Reads a price log from a (possibly not yet created) account at its PDA. An account
/// that doesn't exist yet - no readings taken - reads as an empty log.
pub fn load(info: &AccountInfo, program_id: &Pubkey) -> Result<PriceLog> {
    if info.owner != program_id || info.data_is_empty() {
        return Ok(PriceLog::default());
    }
    let data = info.try_borrow_data()?;
    PriceLog::try_deserialize(&mut &data[..])
}

#[cfg(test)]
mod tests {
    use super::*;

    const Q: u128 = 1 << 64;

    /// A log fed by a price path: price(t) in Q64.64, one reading every `every` seconds.
    fn feed(log: &mut PriceLog, from: i64, to: i64, every: i64, price: impl Fn(i64) -> u128) -> u128 {
        let mut cum: u128 = 0;
        let mut t = from;
        while t <= to {
            log.record(t, cum);
            cum += price(t) * every as u128;
            t += every;
        }
        cum
    }

    fn twap(log: &PriceLog, now: i64, cum_now: u128) -> Option<u128> {
        log.reference(now).map(|o| (cum_now - o.cumulative) / (now - o.at) as u128)
    }

    #[test]
    fn readings_are_rate_limited_so_old_ones_cannot_be_pushed_out() {
        let mut log = PriceLog::default();
        assert!(log.record(1_000, 1));
        // A burst within the interval adds nothing.
        for k in 1..50 {
            assert!(!log.record(1_000 + k % OBS_INTERVAL_SECS.max(1), 2));
        }
        assert_eq!(log.count, 1);
        assert!(log.record(1_000 + OBS_INTERVAL_SECS, 3));
        assert_eq!(log.count, 2);
        // Filling past 16 overwrites the oldest first.
        for k in 2..20 {
            log.record(1_000 + k * OBS_INTERVAL_SECS, k as u128);
        }
        assert_eq!(log.count as usize, PRICE_LOG_LEN);
        assert_eq!(log.newest().unwrap().at, 1_000 + 19 * OBS_INTERVAL_SECS);
    }

    #[test]
    fn the_reference_is_never_a_fresh_reading() {
        let mut log = PriceLog::default();
        let now = 100_000;
        log.record(now - 10 * OBS_INTERVAL_SECS - LOOKBACK_SECS, 0);
        log.record(now - LOOKBACK_SECS - OBS_INTERVAL_SECS, 0);
        log.record(now - OBS_INTERVAL_SECS, 0); // planted just now (one interval ago)
        let r = log.reference(now).unwrap();
        assert!(now - r.at >= LOOKBACK_SECS, "measured from a reading at least the lookback old");
        assert_eq!(r.at, now - LOOKBACK_SECS - OBS_INTERVAL_SECS, "the newest such reading");
        // Nothing yet: no reference (the guard passes - nothing to compare with).
        assert_eq!(PriceLog::default().reference(now), None);
        // Only a reading younger than one interval: still nothing.
        let mut young = PriceLog::default();
        young.record(now - 1, 0);
        assert_eq!(young.reference(now), None);
    }

    #[test]
    fn a_steady_climb_passes_where_the_old_since_last_pairing_average_refused() {
        // The tower's stress run: price climbing steadily, about 6x over 8 hours.
        let step = OBS_INTERVAL_SECS;
        let start = 0i64;
        let hours8 = 8 * 3600 * LOOKBACK_SECS / 1800; // scaled to this build's lookback
        let price = |t: i64| Q / 50 + (Q / 50) * 5 * (t - start) as u128 / hours8 as u128;
        let mut log = PriceLog::default();
        let now = start + hours8;
        let cum_now = feed(&mut log, start, now - step, step, price);
        let spot = price(now);
        let recent = twap(&log, now, cum_now).unwrap();
        assert!(crate::within_deviation(spot, recent), "the recent average follows a steady trend");
        // The old guard: the average since the last pairing (8 hours ago here).
        let since_last_pairing = cum_now / (now - start) as u128;
        assert!(!crate::within_deviation(spot, since_last_pairing), "the old guard refuses the same moment");
    }

    #[test]
    fn the_settled_reference_is_never_younger_than_the_lookback() {
        // 39A, 39D: unlike `reference`, no fallback to a merely interval-old reading.
        let now = 100_000;
        let mut young = PriceLog::default();
        young.record(now - LOOKBACK_SECS + 1, 0);
        young.record(now - OBS_INTERVAL_SECS, 0);
        assert!(young.reference(now).is_some(), "the guard's reference falls back to a young reading");
        assert_eq!(young.settled_reference(now), None, "the settled one doesn't");
        let mut old = PriceLog::default();
        old.record(now - LOOKBACK_SECS - 2 * OBS_INTERVAL_SECS, 1);
        old.record(now - LOOKBACK_SECS, 2);
        old.record(now - OBS_INTERVAL_SECS, 3);
        assert_eq!(old.settled_reference(now).unwrap().at, now - LOOKBACK_SECS, "the newest one at least the lookback old");
        assert_eq!(PriceLog::default().settled_reference(now), None);
    }

    #[test]
    fn a_sudden_push_just_before_pairing_is_refused() {
        let step = OBS_INTERVAL_SECS;
        let mut log = PriceLog::default();
        let now = 20 * LOOKBACK_SECS;
        let cum_now = feed(&mut log, 0, now - step, step, |_| Q / 100);
        // Someone buys hard right before the crank: spot jumps 10%.
        let spot = Q / 100 + Q / 1000;
        let recent = twap(&log, now, cum_now).unwrap();
        assert!(!crate::within_deviation(spot, recent));
        // And a reading planted after the push doesn't help: the guard measures from an older one.
        log.record(now, cum_now);
        let later = now + 1;
        let cum_later = cum_now + spot;
        assert!(!crate::within_deviation(spot, twap(&log, later, cum_later).unwrap()));
    }
}
