#!/usr/bin/env bash
# Installs the Tao Protocol daemons on this machine (step 5e; decisions MMMMMM-UUUUUU and
# AAAAAAA-FFFFFFF). Safe to run again: every step checks what's already there.
#
#   sudo bash install.sh
#
# What it does:
#   1. system packages; a `tao` system account that can't log in;
#      folders: /opt/tao (code and tools), /var/lib/tao (daemon data), /etc/tao (settings)
#   2. a read-only "deploy key" so this machine can download the (private) repo from
#      GitHub - the first run stops and shows you the key to add on GitHub
#   3. the exact tool versions the tests use, inside /opt/tao/tools (nothing system-wide)
#   4. the code from GitHub (main branch only - UUUUUU) and a build of it
#   5. the services (systemd), the log size cap, and the settings file with your
#      phone-alert channel
# Then: sudo /opt/tao/tao-protocol/deploy/setup-chain.sh
set -euo pipefail

NODE_VERSION=22.22.2
SOLANA_VERSION=2.3.0
ANCHOR_VERSION=0.32.1
PLATFORM_TOOLS=v1.56
RUST_VERSION=1.95.0
REPO=git@github.com:sehnsucht-pixel/tao-protocol.git
# GitHub's published SSH host key (fingerprint SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU),
# pinned so this machine only ever talks to the real GitHub.
GITHUB_HOST_KEY="github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"

BASE=/opt/tao
TOOLS=$BASE/tools
CODE=$BASE/tao-protocol
DATA=/var/lib/tao
ETC=/etc/tao
KEY=$BASE/.ssh/tao_deploy

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
TAO_PATH="$TOOLS/node/bin:$TOOLS/bin:$TOOLS/solana-release/bin:$TOOLS/cargo/bin:/usr/local/bin:/usr/bin:/bin"
as_tao() { runuser -u tao -- env HOME=$BASE PATH="$TAO_PATH" CARGO_HOME=$TOOLS/cargo RUSTUP_HOME=$TOOLS/rustup \
  GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o UserKnownHostsFile=$BASE/.ssh/known_hosts -o StrictHostKeyChecking=yes" \
  bash -c "set -euo pipefail; cd $BASE; $1"; }

[ "$(id -u)" = 0 ] || die "run it with sudo:  sudo bash install.sh"
[ "$(uname -m)" = x86_64 ] || die "this script is for x86_64 machines"
SYSTEMD_VERSION=$(systemctl --version | head -1 | awk '{print $2}')
[ "${SYSTEMD_VERSION:-0}" -ge 250 ] || die "systemd 250 or newer is needed for encrypted keys (found $SYSTEMD_VERSION)"

say "1/5 system packages, the tao account, folders"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates bzip2 xz-utils build-essential pkg-config libssl-dev libudev-dev python3 openssh-client >/dev/null
id tao >/dev/null 2>&1 || useradd --system --home-dir $BASE --shell /usr/sbin/nologin --user-group tao
mkdir -p $BASE $TOOLS/bin $DATA $ETC /etc/credstore.encrypted
chown tao:tao $BASE $TOOLS $TOOLS/bin
chown tao:tao $DATA && chmod 700 $DATA
chown root:tao $ETC && chmod 750 $ETC
chmod 700 /etc/credstore.encrypted
echo "account 'tao' and folders ready"

say "2/5 read-only access to the GitHub repo (deploy key)"
if [ ! -f $KEY ]; then
  as_tao "mkdir -p -m 700 $BASE/.ssh && ssh-keygen -q -t ed25519 -N '' -C 'tao-tower-deploy (read-only)' -f $KEY"
fi
echo "$GITHUB_HOST_KEY" > $BASE/.ssh/known_hosts && chown tao:tao $BASE/.ssh/known_hosts
if ! as_tao "git ls-remote $REPO HEAD >/dev/null 2>&1"; then
  cat <<MSG

This machine can't read the repo yet. Give it read-only access, once:
  1. On GitHub, open the repo:  Settings -> Deploy keys -> Add deploy key
  2. Title:  tao tower
  3. Key:    paste this ONE line:

$(cat $KEY.pub)

  4. Leave "Allow write access" UNCHECKED, then click "Add key".
  5. Run this script again:  sudo bash install.sh
MSG
  exit 2
fi
echo "GitHub access works (read-only)"

say "3/5 tools (inside $TOOLS only)"
if [ "$(as_tao 'node -v 2>/dev/null || true')" != "v$NODE_VERSION" ]; then
  as_tao "cd /tmp && rm -rf node-dl && mkdir node-dl && cd node-dl \
    && curl -fsSLO https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz \
    && curl -fsSLO https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt \
    && grep ' node-v$NODE_VERSION-linux-x64.tar.xz\$' SHASUMS256.txt | sha256sum -c - \
    && rm -rf $TOOLS/node && mkdir $TOOLS/node && tar xJf node-v$NODE_VERSION-linux-x64.tar.xz -C $TOOLS/node --strip-components 1 \
    && cd /tmp && rm -rf node-dl"
fi
echo "node $(as_tao 'node -v')"
if ! as_tao "solana --version 2>/dev/null | grep -q ' $SOLANA_VERSION '"; then
  as_tao "cd $TOOLS && curl -fsSL -o solana.tar.bz2 https://github.com/anza-xyz/agave/releases/download/v$SOLANA_VERSION/solana-release-x86_64-unknown-linux-gnu.tar.bz2 \
    && rm -rf solana-release && tar xjf solana.tar.bz2 && rm solana.tar.bz2"
fi
echo "$(as_tao 'solana --version')"
if ! as_tao "anchor --version 2>/dev/null | grep -q '$ANCHOR_VERSION'"; then
  # GitHub's download sometimes hands back an error page instead of the program: retry until it's a real program.
  as_tao "for i in 1 2 3 4 5; do curl -fsSL -o $TOOLS/bin/anchor https://github.com/solana-foundation/anchor/releases/download/v$ANCHOR_VERSION/anchor-$ANCHOR_VERSION-x86_64-unknown-linux-gnu \
    && [ \"\$(head -c 4 $TOOLS/bin/anchor | od -An -c | tr -d ' ')\" = '177ELF' ] && break; sleep 3; done; chmod +x $TOOLS/bin/anchor"
fi
echo "$(as_tao 'anchor --version')"
if [ ! -x $BASE/.cache/solana/$PLATFORM_TOOLS/platform-tools/rust/bin/rustc ]; then
  as_tao "mkdir -p $BASE/.cache/solana/$PLATFORM_TOOLS/platform-tools \
    && curl -fsSL https://github.com/anza-xyz/platform-tools/releases/download/$PLATFORM_TOOLS/platform-tools-linux-x86_64.tar.bz2 \
       | tar xj -C $BASE/.cache/solana/$PLATFORM_TOOLS/platform-tools"
fi
echo "solana platform tools $PLATFORM_TOOLS"
if ! as_tao "rustc --version 2>/dev/null | grep -q '$RUST_VERSION'"; then
  as_tao "curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --no-modify-path --profile minimal --default-toolchain $RUST_VERSION"
fi
echo "$(as_tao 'rustc --version')"
[ -f $BASE/.config/solana/id.json ] || as_tao "mkdir -p $BASE/.config/solana && solana-keygen new -s --no-bip39-passphrase -o $BASE/.config/solana/id.json >/dev/null"
echo "practice-chain wallet $(as_tao "solana-keygen pubkey $BASE/.config/solana/id.json")"

say "4/5 the code (GitHub main) and a build"
if [ ! -d $CODE/.git ]; then
  as_tao "git clone -q $REPO $CODE"
fi
# Settings file (created once; your edits are kept on later runs).
if [ ! -f $ETC/tao.env ]; then
  CHANNEL="tao-$(head -c 32 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 24)"
  cat > $ETC/tao.env <<ENV
# Tao Protocol daemon settings (read by every Tao Protocol service). After editing:  sudo systemctl restart tao.target
TAO_HOME=$DATA
TAO_RPC=http://127.0.0.1:8899
# The system log keeps the daemons' lines (capped); no separate log files.
TAO_LOG_FILES=0
# Program build: test-timing (fast practice, 60 s windows) | sim-timing (10x, 18-minute windows) | empty for production timing
TAO_BUILD_FEATURES=test-timing
# Phone alerts: your private ntfy channel (subscribe to it in the ntfy app)
TAO_ALERT_URL=https://ntfy.sh/$CHANNEL
ENV
fi
chown root:tao $ETC/tao.env && chmod 640 $ETC/tao.env
bash $CODE/deploy/update.sh --no-restart

say "5/5 services, log cap, settings"
install -m 644 $CODE/deploy/systemd/tao.target $CODE/deploy/systemd/*.service /etc/systemd/system/
mkdir -p /etc/systemd/journald.conf.d
install -m 644 $CODE/deploy/systemd/journald-tao.conf /etc/systemd/journald.conf.d/tao.conf
systemctl daemon-reload
systemctl restart systemd-journald
systemctl enable -q tao.target
echo "services installed"

CHANNEL_URL=$(grep '^TAO_ALERT_URL=' $ETC/tao.env | cut -d= -f2-)
cat <<DONE

INSTALL DONE.

Phone alerts: install the free "ntfy" app, tap "+", and subscribe to this channel:
    ${CHANNEL_URL#https://ntfy.sh/}
(server: ntfy.sh - the default). Treat the name like a password: anyone who has it
can read your alerts.

Next:  sudo $CODE/deploy/setup-chain.sh
DONE
