#!/usr/bin/env bash
# Builds the operator download (decisions 11T, 11V): one file holding the keeper and
# indexer daemons already built, their own copy of the Node runtime, the installer and
# the `ziran-operator` command - so someone who wants to run an operator needs no compiler
# and no GitHub account. The site serves it from download/, with its checksum.
#
#   deploy/package.sh            # run from the code's folder, after `npm ci` in app/
#
# update.sh runs it on every update. Linux x86_64 only for now (11U).
set -euo pipefail
cd "$(dirname "$0")/.."
ESBUILD=app/node_modules/.bin/esbuild
[ -x $ESBUILD ] || { echo "the bundler isn't installed yet (run: npm ci --prefix app)"; exit 1; }
NODE=$(command -v node)
NAME=ziran-operator-linux-x64.tar.gz
VERSION="${ZIRAN_PACKAGE_VERSION:-}"; [ -n "$VERSION" ] || VERSION="$(git rev-parse --short=12 HEAD 2>/dev/null || echo unknown)$(git diff --quiet HEAD 2>/dev/null || echo +)"

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
P=$stage/ziran-operator
mkdir -p $P/bin $P/lib $P/idl $P/node_modules

# The daemons and the command's own steps, each as one file (the one module that can't be
# folded in - the database's, which has a compiled part - is copied beside them).
$ESBUILD daemons/src/keeper.ts daemons/src/indexer.ts daemons/scripts/operator.ts \
  --bundle --platform=node --target=node22 --outdir=$P/lib --entry-names=[name] --external:better-sqlite3 --log-level=warning
cp daemons/idl/*.json $P/idl/
for m in better-sqlite3 bindings file-uri-to-path; do
  mkdir -p $P/node_modules/$m
  (cd node_modules/$m && cp -r package.json $([ -d lib ] && echo lib) $(ls *.js 2>/dev/null) $stage/ziran-operator/node_modules/$m/)
done
mkdir -p $P/node_modules/better-sqlite3/build/Release
cp node_modules/better-sqlite3/build/Release/better_sqlite3.node $P/node_modules/better-sqlite3/build/Release/
cp "$(readlink -f "$NODE")" $P/bin/node
cp deploy/package/install.sh deploy/package/ziran-operator deploy/package/alert.sh $P/
cp -r deploy/package/systemd $P/
chmod +x $P/bin/node $P/install.sh $P/ziran-operator $P/alert.sh
echo "$VERSION" > $P/VERSION

# It must run as packed: the daemons load, with the packed runtime and nothing else.
(cd $P && env -i bin/node -e 'require("better-sqlite3"); for (const f of ["keeper","indexer","operator"]) require("fs").accessSync("lib/"+f+".js")' ) || { echo "the package doesn't load"; exit 1; }
ran=$(cd $P && env -i bin/node lib/operator.js nothing 2>&1 || true)
grep -q "usage:" <<<"$ran" || { echo "the packed command doesn't run: $ran"; exit 1; }

mkdir -p download
tar czf download/$NAME.tmp -C $stage --owner=0 --group=0 ziran-operator
mv download/$NAME.tmp download/$NAME
SUM=$(sha256sum download/$NAME | cut -d' ' -f1)
cat > download/manifest.json <<JSON
{ "file": "$NAME", "bytes": $(stat -c %s download/$NAME), "sha256": "$SUM", "version": "$VERSION", "builtAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)" }
JSON
echo "operator download built: download/$NAME ($(du -h download/$NAME | cut -f1), version $VERSION)"
echo "sha256 $SUM"
