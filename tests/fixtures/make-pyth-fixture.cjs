// Writes tests/fixtures/pyth-sol-usd.json: a LOCAL-TEST stand-in for Pyth's sponsored
// SOL/USD PriceUpdateV2 account, loaded into the local validator at the real address
// (7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE), owned by the Pyth receiver program.
// SOL = $150.00000000 (exponent -8), confidence $0.05, fully verified. Its publish
// time is set far in the future (year 2096) so the 60-second freshness check passes
// on any machine; the freshness check itself is unit-tested in ziran-treasury's pyth.rs.
// Regenerate with:  node tests/fixtures/make-pyth-fixture.cjs
const fs = require("fs");
const path = require("path");
const disc = Buffer.from([34, 241, 35, 99, 157, 126, 244, 205]); // sha256("account:PriceUpdateV2")[..8]
const feed = Buffer.from("ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", "hex");
const i64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const price = 15_000_000_000, conf = 5_000_000, publish = 4_000_000_000;
const data = Buffer.concat([
  disc,
  Buffer.alloc(32, 7), // write authority
  Buffer.from([1]), // VerificationLevel::Full
  feed, i64(price), i64(conf), i32(-8), i64(publish), i64(publish - 1), i64(price), i64(conf),
  i64(123), // posted_slot
]);
const out = {
  pubkey: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
  account: {
    lamports: 2_000_000,
    data: [data.toString("base64"), "base64"],
    owner: "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ",
    executable: false,
    rentEpoch: 0,
    space: data.length,
  },
};
fs.writeFileSync(path.join(__dirname, "pyth-sol-usd.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`wrote pyth-sol-usd.json (${data.length} bytes)`);
