#!/usr/bin/env bash
# Copies the program interface files produced by `anchor build` into daemons/idl/
# (decision TTTTT). Run after any program change; tests/daemons-idl.ts fails until
# the copies match the build.
set -euo pipefail
cd "$(dirname "$0")/../.."
cp target/idl/*.json daemons/idl/
echo "daemons/idl synced from target/idl"
