#!/usr/bin/env bash
# Installs the Ziran Protocol daemons on this machine (step 5e; decisions MMMMMM-UUUUUU and
# AAAAAAA-FFFFFFF). Safe to run again: every step checks what's already there.
#
#   sudo bash install.sh
#
# What it does:
#   1. system packages; a `ziran` system account that can't log in;
#      folders: /opt/ziran (code and tools), /var/lib/ziran (daemon data), /etc/ziran (settings)
#   2. a read-only "deploy key" so this machine can download the (private) repo from
#      GitHub - the first run stops and shows you the key to add on GitHub
#   3. the exact tool versions the tests use, inside /opt/ziran/tools (nothing system-wide)
#   4. the code from GitHub (main branch only - UUUUUU) and a build of it
#   5. the services (systemd), the log size cap, and the settings file with your
#      phone-alert channel
# Then: sudo /opt/ziran/ziran-protocol/deploy/setup-chain.sh
set -euo pipefail

NODE_VERSION=22.22.2
SOLANA_VERSION=2.3.0
ANCHOR_VERSION=0.32.1
PLATFORM_TOOLS=v1.56
RUST_VERSION=1.95.0
REPO=git@github.com:sehnsucht-pixel/ziran-protocol.git
# GitHub's published SSH host key (fingerprint SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU),
# pinned so this machine only ever talks to the real GitHub.
GITHUB_HOST_KEY="github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"

BASE=/opt/ziran
TOOLS=$BASE/tools
CODE=$BASE/ziran-protocol
DATA=/var/lib/ziran
ETC=/etc/ziran
KEY=$BASE/.ssh/ziran_deploy

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
ZIRAN_PATH="$TOOLS/node/bin:$TOOLS/bin:$TOOLS/solana-release/bin:$TOOLS/cargo/bin:/usr/local/bin:/usr/bin:/bin"
as_ziran() { runuser -u ziran -- env HOME=$BASE PATH="$ZIRAN_PATH" CARGO_HOME=$TOOLS/cargo RUSTUP_HOME=$TOOLS/rustup \
  GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o UserKnownHostsFile=$BASE/.ssh/known_hosts -o StrictHostKeyChecking=yes" \
  bash -c "set -euo pipefail; cd $BASE; $1"; }

[ "$(id -u)" = 0 ] || die "run it with sudo:  sudo bash install.sh"
[ "$(uname -m)" = x86_64 ] || die "this script is for x86_64 machines"
SYSTEMD_VERSION=$(systemctl --version | head -1 | awk '{print $2}')
[ "${SYSTEMD_VERSION:-0}" -ge 250 ] || die "systemd 250 or newer is needed for encrypted keys (found $SYSTEMD_VERSION)"

say "1/5 system packages, the ziran account, folders"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates bzip2 xz-utils build-essential pkg-config libssl-dev libudev-dev python3 openssh-client >/dev/null
id ziran >/dev/null 2>&1 || useradd --system --home-dir $BASE --shell /usr/sbin/nologin --user-group ziran
mkdir -p $BASE $TOOLS/bin $DATA $ETC /etc/credstore.encrypted
chown ziran:ziran $BASE $TOOLS $TOOLS/bin
chown ziran:ziran $DATA && chmod 700 $DATA
chown root:ziran $ETC && chmod 750 $ETC
chmod 700 /etc/credstore.encrypted
echo "account 'ziran' and folders ready"

say "2/5 read-only access to the GitHub repo (deploy key)"
if [ ! -f $KEY ]; then
  as_ziran "mkdir -p -m 700 $BASE/.ssh && ssh-keygen -q -t ed25519 -N '' -C 'ziran-tower-deploy (read-only)' -f $KEY"
fi
echo "$GITHUB_HOST_KEY" > $BASE/.ssh/known_hosts && chown ziran:ziran $BASE/.ssh/known_hosts
if ! as_ziran "git ls-remote $REPO HEAD >/dev/null 2>&1"; then
  cat <<MSG

This machine can't read the repo yet. Give it read-only access, once:
  1. On GitHub, open the repo:  Settings -> Deploy keys -> Add deploy key
  2. Title:  ziran tower
  3. Key:    paste this ONE line:

$(cat $KEY.pub)

  4. Leave "Allow write access" UNCHECKED, then click "Add key".
  5. Run this script again:  sudo bash install.sh
MSG
  exit 2
fi
echo "GitHub access works (read-only)"

say "3/5 tools (inside $TOOLS only)"
if [ "$(as_ziran 'node -v 2>/dev/null || true')" != "v$NODE_VERSION" ]; then
  as_ziran "cd /tmp && rm -rf node-dl && mkdir node-dl && cd node-dl \
    && curl -fsSLO https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz \
    && curl -fsSLO https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt \
    && grep ' node-v$NODE_VERSION-linux-x64.tar.xz\$' SHASUMS256.txt | sha256sum -c - \
    && rm -rf $TOOLS/node && mkdir $TOOLS/node && tar xJf node-v$NODE_VERSION-linux-x64.tar.xz -C $TOOLS/node --strip-components 1 \
    && cd /tmp && rm -rf node-dl"
fi
echo "node $(as_ziran 'node -v')"
if ! as_ziran "solana --version 2>/dev/null | grep -q ' $SOLANA_VERSION '"; then
  as_ziran "cd $TOOLS && curl -fsSL -o solana.tar.bz2 https://github.com/anza-xyz/agave/releases/download/v$SOLANA_VERSION/solana-release-x86_64-unknown-linux-gnu.tar.bz2 \
    && rm -rf solana-release && tar xjf solana.tar.bz2 && rm solana.tar.bz2"
fi
echo "$(as_ziran 'solana --version')"
if ! as_ziran "anchor --version 2>/dev/null | grep -q '$ANCHOR_VERSION'"; then
  # GitHub's download sometimes hands back an error page instead of the program: retry until it's a real program.
  as_ziran "for i in 1 2 3 4 5; do curl -fsSL -o $TOOLS/bin/anchor https://github.com/solana-foundation/anchor/releases/download/v$ANCHOR_VERSION/anchor-$ANCHOR_VERSION-x86_64-unknown-linux-gnu \
    && [ \"\$(head -c 4 $TOOLS/bin/anchor | od -An -c | tr -d ' ')\" = '177ELF' ] && break; sleep 3; done; chmod +x $TOOLS/bin/anchor"
fi
echo "$(as_ziran 'anchor --version')"
if [ ! -x $BASE/.cache/solana/$PLATFORM_TOOLS/platform-tools/rust/bin/rustc ]; then
  as_ziran "mkdir -p $BASE/.cache/solana/$PLATFORM_TOOLS/platform-tools \
    && curl -fsSL https://github.com/anza-xyz/platform-tools/releases/download/$PLATFORM_TOOLS/platform-tools-linux-x86_64.tar.bz2 \
       | tar xj -C $BASE/.cache/solana/$PLATFORM_TOOLS/platform-tools"
fi
echo "solana platform tools $PLATFORM_TOOLS"
if ! as_ziran "rustc --version 2>/dev/null | grep -q '$RUST_VERSION'"; then
  as_ziran "curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --no-modify-path --profile minimal --default-toolchain $RUST_VERSION"
fi
echo "$(as_ziran 'rustc --version')"
[ -f $BASE/.config/solana/id.json ] || as_ziran "mkdir -p $BASE/.config/solana && solana-keygen new -s --no-bip39-passphrase -o $BASE/.config/solana/id.json >/dev/null"
echo "practice-chain wallet $(as_ziran "solana-keygen pubkey $BASE/.config/solana/id.json")"

say "4/5 the code (GitHub main) and a build"
if [ ! -d $CODE/.git ]; then
  as_ziran "git clone -q $REPO $CODE"
fi
# Settings file (created once; your edits are kept on later runs).
if [ ! -f $ETC/ziran.env ]; then
  CHANNEL="ziran-$(head -c 32 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9' | head -c 24)"
  cat > $ETC/ziran.env <<ENV
# Ziran Protocol daemon settings (read by every Ziran Protocol service). After editing:  sudo systemctl restart ziran.target
ZIRAN_HOME=$DATA
ZIRAN_RPC=http://127.0.0.1:8899
# The system log keeps the daemons' lines (capped); no separate log files.
ZIRAN_LOG_FILES=0
# Program build: test-timing (fast practice, 60 s windows) | sim-timing (10x, 18-minute windows) | empty for production timing
ZIRAN_BUILD_FEATURES=test-timing
# Phone alerts: your private ntfy channel (subscribe to it in the ntfy app)
ZIRAN_ALERT_URL=https://ntfy.sh/$CHANNEL
ENV
fi
chown root:ziran $ETC/ziran.env && chmod 640 $ETC/ziran.env
bash $CODE/deploy/update.sh --no-restart

say "5/5 services, log cap, settings"
install -m 644 $CODE/deploy/systemd/ziran.target $CODE/deploy/systemd/*.service /etc/systemd/system/
mkdir -p /etc/systemd/journald.conf.d
install -m 644 $CODE/deploy/systemd/journald-ziran.conf /etc/systemd/journald.conf.d/ziran.conf
systemctl daemon-reload
systemctl restart systemd-journald
systemctl enable -q ziran.target
echo "services installed"

CHANNEL_URL=$(grep '^ZIRAN_ALERT_URL=' $ETC/ziran.env | cut -d= -f2-)
cat <<DONE

INSTALL DONE.

Phone alerts: install the free "ntfy" app, tap "+", and subscribe to this channel:
    ${CHANNEL_URL#https://ntfy.sh/}
(server: ntfy.sh - the default). Treat the name like a password: anyone who has it
can read your alerts.

Next:  sudo $CODE/deploy/setup-chain.sh
DONE
