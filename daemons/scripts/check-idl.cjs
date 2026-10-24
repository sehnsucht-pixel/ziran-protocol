#!/usr/bin/env node
// 48B (dev, 2026-10-16): stops an update when the program interface copies in daemons/idl
// don't match what `anchor build` just produced, or don't name the Anchor.toml addresses.
// Everything off the chain (the setup, the daemons, the sim, the site, the operator
// download) finds the programs through these copies. On 2026-10-16 a patch put back
// copies from before the Oct 14 address change: the build was right, the copies pointed
// at the old addresses, and the fresh chain's setup failed with "Attempt to load a program
// that does not exist". Same check as tests/daemons-idl.ts, run on every update.
//
//   node daemons/scripts/check-idl.cjs        (from the repo's top folder, after anchor build)
// Fix a failure on the laptop:  anchor build, then daemons/scripts/sync-idl.sh, then commit.
const fs = require("fs");
const path = require("path");
const { isDeepStrictEqual } = require("util");

const root = path.join(__dirname, "..", "..");
const toml = fs.readFileSync(path.join(root, "Anchor.toml"), "utf8");
const section = toml.split("[programs.localnet]")[1].split(/^\[/m)[0];
const addresses = {};
for (const m of section.matchAll(/^(ziran_\w+)\s*=\s*"(\w+)"/gm)) addresses[m[1]] = m[2];

const problems = [];
for (const [name, address] of Object.entries(addresses)) {
  const copyFile = path.join(root, "daemons", "idl", `${name}.json`);
  const builtFile = path.join(root, "target", "idl", `${name}.json`);
  if (!fs.existsSync(copyFile)) { problems.push(`daemons/idl/${name}.json is missing`); continue; }
  const copy = JSON.parse(fs.readFileSync(copyFile, "utf8"));
  if (copy.address !== address) {
    problems.push(`daemons/idl/${name}.json names ${copy.address}, but Anchor.toml says ${address}`);
  }
  if (fs.existsSync(builtFile)) {
    const built = JSON.parse(fs.readFileSync(builtFile, "utf8"));
    if (!isDeepStrictEqual(copy, built)) problems.push(`daemons/idl/${name}.json doesn't match this build (target/idl/${name}.json)`);
  } else {
    problems.push(`target/idl/${name}.json is missing - the build didn't produce it`);
  }
}

if (problems.length) {
  console.log("INTERFACE FILES OUT OF DATE (48B) - nothing past the build was changed:");
  for (const p of problems) console.log(`  - ${p}`);
  console.log("Fix on the laptop: anchor build, then daemons/scripts/sync-idl.sh, then commit and push.");
  process.exit(1);
}
console.log(`interface files match the build (${Object.keys(addresses).length} programs)`);
