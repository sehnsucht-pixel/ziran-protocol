pub mod accelerate;
pub mod capture_outcome_roll;
pub mod bless_wallet;
pub mod close_facts;
pub mod close_tallies;
pub mod fact_challenge;
pub mod close_window;
pub mod distribute_reward;
pub mod draw_lottery;
pub mod draw_rotation;
pub mod emergency_pause;
pub mod finalize_window;
pub mod genesis_record;
pub mod indexer_conduct;
pub mod initialize;
pub mod keeper_work;
pub mod open_window;
pub mod prove_wins;
pub mod resolve_outcome;
pub mod retire_window;
pub mod set_rotation_size;
pub mod slash_double_report;
pub mod start_genesis;
pub mod start_tallies;
pub mod submit_facts;
pub mod submit_tallies;
pub mod tally_challenge;
pub mod test_fast_forward;
pub mod token_metadata;
pub mod wind_down;

// Anchor's #[derive(Accounts)] macro emits a sibling `__client_accounts_*` module
// next to each Accounts struct, used by the #[program] macro's IDL/CPI codegen; that
// generated code expects those to be reachable via glob re-export up through this
// module and `use instructions::*` in lib.rs, so we glob-reexport everything here.
// Each module's handler fn is named uniquely (`bless_wallet_handler`, etc., not a
// shared `handler`) specifically so this glob doesn't produce name collisions.
pub use accelerate::*;
pub use token_metadata::*;
pub use capture_outcome_roll::*;
pub use bless_wallet::*;
pub use close_facts::*;
pub use close_tallies::*;
pub use fact_challenge::*;
pub use close_window::*;
pub use distribute_reward::*;
pub use draw_lottery::*;
pub use draw_rotation::*;
pub use emergency_pause::*;
pub use finalize_window::*;
pub use genesis_record::*;
pub use indexer_conduct::*;
pub use initialize::*;
pub use keeper_work::*;
pub use open_window::*;
pub use prove_wins::*;
pub use resolve_outcome::*;
pub use retire_window::*;
pub use set_rotation_size::*;
pub use slash_double_report::*;
pub use start_genesis::*;
pub use start_tallies::*;
pub use submit_facts::*;
pub use submit_tallies::*;
pub use tally_challenge::*;
pub use test_fast_forward::*;
pub use wind_down::*;
