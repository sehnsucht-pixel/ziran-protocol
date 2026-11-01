# Running the Ziran Protocol practice chain on the tower (step 5e)

*Last updated 2026-10-25.*

> **This tower today (54E).** On the tower, the practice chain, the simulator, the practice
> site (port 8780) and the practice operators still run the code from before the rename, as
> the `tao-*` services under `/opt/tao`, `/etc/tao` and `/var/lib/tao`, with the old operator
> command. They are updated from the repo's `practice` branch (563c7c1, the code from before
> the rename, plus only the changes made to measure on the practice chain - 58A-58C so far),
> with a copy of the retired update script pointed at that branch (the migration kept the
> old script as `/opt/tao/tao-protocol/deploy/update.sh.retired`). Nothing on `main` reaches
> them.
>
> The `/opt/ziran/...` commands below describe a tower installed fresh on the renamed code.
> On this tower the devnet site is the only part on it, and it updates with
> `sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh update`. `/opt/ziran/.../update.sh`,
> `setup-chain.sh` and `sim-start.sh` refuse while the old practice chain runs (59K), so they
> can't start a second practice chain beside it. If the practice chain is wanted on the new
> code later, it is set up fresh then.

Everything ZIRAN runs on the tower lives in its own space, separate from anything else
on that machine:

| What | Where |
|---|---|
| Code (a clone of GitHub's `main`) and tools | `/opt/ziran` |
| Data: the practice chain, the site's database, simulations | `/var/lib/ziran` |
| Settings (including your phone-alert channel) | `/etc/ziran/ziran.env` |
| Operators installed from the download: software, data, settings | `/opt/ziran-operator`, `/var/lib/ziran-operator`, `/etc/ziran-operator/operator.env` |
| Operators' signing keys, encrypted and locked to the machine's TPM chip | `/etc/credstore.encrypted/ziran-operator-*.cred` |

The chain and the site run under a `ziran` system account that can't log in. The services:
`ziran-localnet` (the practice chain), `ziran-dashboard` (the site) and, during a simulation,
`ziran-sim@…`, grouped under `ziran.target`.
Since 2026-10-07 the chain has **no operators of its own** (decisions 13P, 19A-19C): keepers and
indexers are people's, joined from the site's Keepers page with the operator download
(`ziran-operator-keeper@…`, `ziran-operator-indexer@…` services, under their own
`ziran-operator` account) - on the tower or on any other machine. Once 3 keepers are active
and an indexer answers them, the keepers start Genesis themselves. The practice chain's
node listens on every address the tower has (ports 8899, 8900 and the faucet's 9900; see
"Operators on another machine" below), as does the site (8780): the tower's firewall,
and behind it the router, decide who reaches them.

## The results view

Open **`http://<tower-address>:8780`** in a browser on the home network
(`check-tower.sh` prints the exact address). It updates itself every few seconds: the current
window and its countdown, ZIRAN supply, pools, treasury, every keeper's uptime and
watcher, settled windows, governance, and alerts, with charts over the whole run.

The alerts list holds the site's own alerts and, since 23L, every operator's: each
operator sends its alerts to the site inside the signed reading it sends once a minute,
wherever it runs, and the site lists each one once, named by operator. (A crash of an
operator's service goes to its owner's phone only: the operator isn't running to send it.)
The watcher column still comes from the site's own folder, so it shows a dash for
operators installed from the download.
The cost figures do cover them: each operator sends its counters to the site once a
minute, signed with its key.

Since step 6b-i that address opens the **app**: Home (the unveiling) and the other pages,
reading the same live numbers. The results view is the last entry in the menu (the
**道 Ziran Protocol** button, top left), or go straight to `http://<tower-address>:8780/#/results`.
The **Wallet** button (top right) opens your practice wallet and **Watch another wallet**,
which fills the "your wallet" parts of the pages with any wallet's numbers; during a
simulation it lists the simulated users by type.

**Your practice wallet** (the same button, since step 6b-ii-a): create one, press **Get 5 practice SOL**,
then **Mining → Blessing → Receive your blessing**. On **Swap** it buys and sells ZIRAN (since
step 6b-ii-b), and on **Liquidity** it adds to a pool and withdraws (6b-ii-c); once blessed,
each of these is also a mining attempt. A blessed wallet can also **accelerate** (Mining →
Blessing) and **vote** on proposals made after its blessing (Governance), since 6b-ii-d, and **make a
proposal** there (6b-ii-e; the 2 SOL bond takes one press of "Get 5 practice SOL"). Its key stays in that browser; **Back up**
saves it as a file, and **Restore** on another device gives both the same wallet. It is
labeled "Practice" everywhere and exists only on a practice chain. It gets USDC only by
selling ZIRAN in the ZIRAN/USDC pool: the practice exchange that sells stand-in USDC (below)
has no page in the app.

**USDC on a practice chain.** Real USDC doesn't exist there. A seventh program, the
practice exchange (practice chains and devnet only, never mainnet), is the only maker of
stand-in USDC: it sells it for SOL at Pyth's price less 0.30%, and the SOL it takes never
comes back out. Nobody is handed any. Keepers convert the treasury's SOL through it in
the middle of a transaction, as they will through Jupiter on mainnet (not built yet), and
the simulated users buy theirs there.

The server holds no keys. Its views only read. Three routes do more: on a practice chain, one passes on a transaction your browser already signed (only the actions built so
far - blessing, swapping, liquidity, acceleration, voting, making a proposal, sending SOL, an
operator's owner leaving and withdrawing - for the wallet that signed; on devnet too, 51C), and another (practice chains only) asks the practice chain's faucet for practice
SOL (5 a press, none for a wallet holding 25 or more - enough for one wallet to fund
a full set of operators, 19F); the third takes each operator's cost counters, accepted
only when signed by a registered operator's key (21A). If the page
doesn't load from the laptop but `check-tower.sh` says the view is answering, the
tower's firewall is blocking it; `check-tower.sh` prints the one command that opens
port 8780 to the home network only.

## First install

**Before you start:** the tower is up to date and rebooted, and the free **ntfy** app
is on your phone.

1. **Copy the install script to the tower** (from WSL on the laptop):
   ```bash
   scp -P <ssh-port> ~/ziran-protocol/deploy/install.sh <you>@<tower-address>:~/
   ```
2. **On the tower, run it:**
   ```bash
   sudo bash ~/install.sh
   ```
   The first run stops at step 2 and shows a **deploy key**: one line starting with
   `ssh-ed25519`. On GitHub open the repo → **Settings → Deploy keys → Add deploy key**,
   title `ziran tower`, paste the line, leave **"Allow write access" unchecked**, click
   **Add key**. Then run `sudo bash ~/install.sh` again. It downloads the tools, the
   code, and builds (10–20 minutes the first time).
3. **Subscribe on your phone:** the install ends by printing your alert channel's name.
   In ntfy tap **+**, enter that name (server: ntfy.sh), subscribe. Treat the name like a
   password.
4. **Start a practice chain** (no operators on it yet - the script says how to join yours):
   ```bash
   sudo /opt/ziran/ziran-protocol/deploy/setup-chain.sh
   ```
   Type `yes` when asked (or add `--yes` to skip the question). About a minute. The devnet
   site's data (`/var/lib/ziran/devnet-site`) is never wiped (59K).
5. **Wait 2–3 minutes, then check everything:**
   ```bash
   sudo /opt/ziran/ziran-protocol/deploy/check-tower.sh
   ```
   Every line should say `PASS` or `INFO`, ending in `ALL CHECKS PASSED`, and a test alert should
   appear on your phone. Before your operators have joined it says so (`INFO  Genesis not
   started yet: 0 of 3 keepers active …`), and an operator installed here that still waits
   for its owner's SOL shows as `INFO`, not as a failure.

## Everyday commands

| To… | Run |
|---|---|
| See what's running | `systemctl list-units 'ziran*'` |
| Watch one of your keepers (Ctrl-C to stop watching) | `sudo ziran-operator logs keeper-1` |
| How your operators stand (including their node lookups) | `sudo ziran-operator status` |
| Stop / start / restart the chain, the site and a simulation | `sudo systemctl stop ziran.target` (or `start`, `restart`) |
| Stop / start / restart the operators installed here (not part of `ziran.target`) | `sudo systemctl stop 'ziran-operator-*'` (or `start`, `restart`) |
| Get the latest code from GitHub and rebuild (programs, the site, the operator download, and the service files) | `sudo /opt/ziran/ziran-protocol/deploy/update.sh` |
| Start over with a fresh practice chain (your operators keep their keys; each waits for SOL and registers again; the devnet site's data is kept) | `sudo /opt/ziran/ziran-protocol/deploy/setup-chain.sh` |
| Write a readout of the run so far, with the site's alerts taken apart (then open `http://<tower>:8780/api/report`) | `sudo /opt/ziran/ziran-protocol/deploy/report.sh` |
| Send yourself a test alert | `sudo -u ziran bash -c 'set -a; . /etc/ziran/ziran.env; /opt/ziran/ziran-protocol/deploy/alert.sh test'` |
| Get phone alerts about proposals that wait for *your* vote (6c) | `echo "ZIRAN_MY_WALLET=<your practice wallet's address>" \| sudo tee -a /etc/ziran/ziran.env`, then `sudo /opt/ziran/ziran-protocol/deploy/update.sh` |

**Speeds:** `ZIRAN_BUILD_FEATURES` in `/etc/ziran/ziran.env` picks the program build: `test-timing`
(60-second windows, for quick checks), `sim-timing` (10x: 18-minute windows, for long
simulation runs), or empty for production timing. After changing it, run `update.sh`
and then `setup-chain.sh` (a new speed needs a fresh practice chain).
A fresh practice chain counts mining attempts one wallet at a time from its first window
(74A, 2026-11-01), as devnet and mainnet do; the per-transaction way lives on only in the
older windows of a chain upgraded in place (the tower's, 73A-73J).

After `update.sh`: if it says **the programs changed**, the practice chain still runs the
old ones — start a fresh chain with `setup-chain.sh`. **A fresh chain stops the simulated users and does not start them again:** if a simulation was running, use `sim-start.sh <scenario>` instead, which does all of it (update, fresh chain, users). The operators installed on this
machine from the download are brought up to the new download by `update.sh` and
`setup-chain.sh` themselves (23K); on any other machine, run `sudo ziran-operator update`
there.
If the practice chain's own settings changed (how much history it keeps, for example),
`update.sh` restarts the chain once; it resumes where it was and nothing is wiped.

**History:** the practice chain keeps about 2 days of transactions at 10x (up to about
125 GB of disk), so a problem found hours later can still be looked into.

## Becoming an operator (the operator download)

How someone who finds the site becomes a keeper or an indexer. It is built for a stranger:
nothing below needs this repo, a compiler, or a GitHub account - only the site.

**Who does what.** Your *wallet*, on the site, sends the operator its SOL and later
leaves and withdraws; it is the only key that can take the stake back out, and the stake
returns to it. The *machine* gets one command with your wallet's **address** in it; it
makes the operator's own signing key, locks it to the machine, and runs the service. No
wallet key is ever typed into the machine, and the machine asks nothing about money.

**On the site:** open the **Keepers** page and press **Become a keeper** (or **Become an
indexer**). It shows the three steps below with everything filled in - the site's address,
the checksum, your wallet's address - and does the funding. What follows is the same thing
in words.

**1. Download and check** (Linux, x86_64):

```bash
curl -fsSLO http://<the site>/download/ziran-operator-linux-x64.tar.gz
echo "<the checksum the site shows>  ziran-operator-linux-x64.tar.gz" | sha256sum -c -
tar xzf ziran-operator-linux-x64.tar.gz
sudo ./ziran-operator/install.sh --site http://<the site>
```

The download (about 45 MB) holds the keeper and indexer daemons already built and their
own copy of the runtime. The installer makes an account `ziran-operator` that can't log in,
and uses `/opt/ziran-operator` (software), `/var/lib/ziran-operator` (data) and
`/etc/ziran-operator` (settings). It takes the Solana node's address from the site; give
your own with `--rpc https://…`. It starts nothing.

**2. Set up the operator**

```bash
sudo ziran-operator join keeper --owner <your wallet's address>      # or: join indexer
```

It makes the signing key, locks it to the machine (no readable copy is kept), starts the
service, and prints the operator's **signing address**. The operator is now running and
waiting.

**An indexer also needs an address the keepers can reach.** Keepers read an indexer's
reports over the network, at the address the indexer records in its own record on the
chain. The first time an indexer is set up on a machine, the command asks once for that
machine's address (a name or an IP address) and offers the one it finds; give it up front
with `--address <address>`, change it later with `sudo ziran-operator address <address>`.
The indexer's port (8765 for the first, 8766 for the next) must be open to that address:
for keepers on the same home network, the machine's own firewall must let it in; for
keepers out on the internet, the router must also forward it to the machine. An indexer that can't be
reached still runs and heartbeats, but no keeper reads it - `sudo ziran-operator status`
says `NOT BEING READ BY KEEPERS` with the reason, and so does the Keepers page. It isn't
paid for those periods either: a period counts for pay only once more than half of the
keepers on duty have reached the indexer in it (`status` shows `reached`). And an indexer
signs what it reports: three reports that 2/3 of the keepers on duty find false, within 56
periods, cost its whole stake (`status` shows `STRIKES`). When every
keeper runs on the same machine or network (a practice chain), the machine's own address
is enough.

**3. Fund it from your wallet.** On the Keepers page, paste the signing address into step
3 and press the send button. It sends what that role takes: the stake required today, the deposits Solana holds for its records,
running money for fees, and for a keeper working money (a keeper pays the deposits for
mining records when the protocol's own float is short, and gets them back as they close).
The operator registers itself
within seconds of the SOL arriving, naming your wallet as the withdrawal address, and goes
to work. The page then lists it under "Your keepers", with a **Send it more SOL** button;
`sudo ziran-operator status` on the machine shows the same.

**4. Leaving.** On the Keepers page, **Leave** on your operator's card (it asks twice);
after the protocol's wait (7 days; 16.8 hours at 10x; 5 seconds on the test build),
**Withdraw stake**. The stake and the record's
deposit return to your wallet. Then, on the machine:

```bash
sudo ziran-operator remove keeper-1
```

sends what the signing key still holds to your wallet and destroys the key. It refuses
while the operator is still on the chain, and while any mining record the key paid a
deposit for is still open (those deposits return to the key as the records close): run it
again later.

| To… | Run |
|---|---|
| See how your operators stand | `sudo ziran-operator status` |
| Read an operator's log | `sudo ziran-operator logs keeper-1` |
| See or change the address keepers read this machine's indexers at | `sudo ziran-operator address [<address>]` |
| Inside WSL: print the Windows commands for this machine's indexers again | `sudo ziran-operator windows` |
| Get the newest software from the site (and restart the operators on it) | `sudo ziran-operator update` |
| Phone alerts: show the channel, set one (a test alert is sent), or turn them off | `sudo ziran-operator alerts [https://ntfy.sh/<a name only you know> \| off]` |
| See the installed version | `ziran-operator version` |

**What `status` shows**, per operator: whether it is registered and active, its stake
(and what is required today) and its balance, its heartbeat, whether it is on duty; for a keeper, the transactions of protocol work
counted for it today and the day before (their fees are refunded each day, straight to its signing key); for an
indexer, where keepers read it (or `NOT BEING READ BY KEEPERS` and why), whether the
keepers on duty `reached` it this period and the last, and any `STRIKES`. For both, a
`node lookups` line: requests to the Solana node in the last 24 hours and what that comes
to in a month (scaled up, and saying so, in its first day), plus transactions sent. A
`NODE REFUSALS` line appears if the node refused requests for being over its plan's limit;
five refusals in ten minutes also log `THE NODE IS REFUSING REQUESTS` and send an alert,
at most once an hour. Each operator also sends these counters to its site once a minute,
signed with its key, for the site's cost figures.

**Phone alerts for operators** (23L): `sudo ziran-operator alerts https://ntfy.sh/<a name
only you know>` sets the channel for every operator on the machine, restarts them on it
and sends a test alert; `sudo ziran-operator alerts` shows it, `... alerts off` turns them
off. Skipping it is allowed - the installer says how to turn them on. On a machine that
already has a Ziran Protocol alert channel (the tower, `/etc/ziran/ziran.env`), operators use that one
unless they have their own. An operator's service that keeps crashing (5 times in 10
minutes) sends an urgent alert through the same channel. Whatever the phone gets, the
site's alert list gets too (not the crash alerts: the operator isn't running to send them).

**On the tower** the download is rebuilt by `update.sh` on every update and served by the
site. The tower's operators are installed from the site like anyone's, in their own
account and folders, and share nothing with the chain or the site.

**An operator on a different machine from the site** works on a practice chain once the
home network can reach the tower ("Operators on another machine", below). Each
indexer publishes its own address in its record on the chain, and keepers read it there.

**The checksum** the site shows guards against a damaged download. It is the site vouching
for its own file: when the code is public the same file will also be published on GitHub,
built from the public source, as an independent check.

## Simulations (5f)

```bash
sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh grassroots     # 10x speed, a fresh chain with nobody running it, then the users
sudo /opt/ziran/ziran-protocol/deploy/sim-stop.sh                 # stop the users; the chain keeps running
journalctl -fu ziran-sim@grassroots                             # watch the users
```

`sim-start.sh` wipes the current practice chain (a simulation always starts at window 0).
The previous simulation's records are kept first, in `/var/lib/ziran-runs/<date>-<scenario>/`.
The simulated users then wait: **nobody runs the protocol until you join operators**.
From your practice wallet, fund 3 keepers and an indexer on the Keepers page (operators
already installed restart by themselves and wait for SOL; `sudo ziran-operator status`
lists them). The keepers start Genesis, and the users bless when the first window opens
(2.4 hours later at 10x). Details: `sim/README.md`.

**The stress run:**
```bash
sudo /opt/ziran/ziran-protocol/deploy/sim-stop.sh                 # stop whatever run is going
sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh stress         # fresh chain, then the stress users
journalctl -fu ziran-sim@stress                                 # watch it
sudo python3 -m json.tool /var/lib/ziran/sim/stress-summary.json   # the summary, once it has stopped itself
```
It stops itself (an alert tells you) once the keepers or the indexer fall behind, or after
18 mining windows (about 6 hours at 10x). Like any run, it needs your operators joined
first; how many keepers and indexers you run, and on which machines, is part of what it
measures.

## What sends a phone alert

**From the tower's own services** (the channel in `/etc/ziran/ziran.env`, set up at install):

- **urgent**: the chain, the site or a simulation crashed 5 times in 10 minutes and
  systemd stopped restarting it.
- **high**: a simulation's user-level check failed (during simulations only).
- **default**: a stress run finished; its summary is ready.
- a proposal opened for voting, and a reminder near its end, unless your wallet
  (`ZIRAN_MY_WALLET`) has voted.

**From operators** - on the phone where the operator's machine has an alert channel
(`sudo ziran-operator alerts`; on the tower, the tower's own), and on the site's alert list
always:

- **urgent**: an operator's service crashed 5 times in 10 minutes and systemd stopped
  restarting it (phone only).

- **urgent**: a keeper signalled a **pause** (a person must investigate, then signal
  resume — nothing resumes on its own).
- **urgent**: **mining is waiting for a keeper** - fewer than 3 keepers are active, so no
  new window opens until another joins.
- **urgent**: an indexer got a **strike** for a false report, or was **slashed** (the
  third strike within 56 periods).
- **high**: a keeper or indexer **challenged a false fact** (a confirmed fact that isn't on
  the chain as recorded; 0.05 SOL bond from its signing key), or found one and **can't
  afford the bond** (anyone can still challenge it for one window); a challenge it raised
  or judged was **upheld** (the keepers that vouched lose their stakes); or a challenge is
  of a fact that is **true** - no honest keeper votes for it, and it may be an attempt on
  honest keepers' stakes.
- **high**: a keeper's watcher sees an **impossible state** (each keeper that sees it
  sends its own).
- **high**: the **protocol stalled** — a window overdue to close or open, a closed window
  not settling, or pairing waiting more than a window. Usually a keeper is out of SOL or
  offline: check the keepers' balances (on the practice chain, send them more from your
  practice wallet). Each keeper sends its own; a stall never pauses anything.
- **high**: the **deposit float is short** — the treasury's float couldn't cover some
  records' rent, so keepers paid for them (and get those refunds back). It refills at the
  next pairing and grows towards three times the busiest window (half of each pairing at most). Repeated alerts mean pairing
  isn't happening: check for a stall alert too.
- **high**: a keeper found that **an indexer reported something false** and accused it.
- **high**: **the node is refusing requests** (five refusals for being over its plan's
  limit within ten minutes; at most once an hour).
- **default**: **Genesis has started** (from the keeper that started it).
- **default**: a keeper can reach **no indexer**, or is **down to one** of several.
- **default**: a signing key is **low on SOL** for fees (below 0.02 SOL).

The same alert repeats at most once every 10 minutes, unless said otherwise above.

## Operators on another machine (a laptop)

```bash
sudo /opt/ziran/ziran-protocol/deploy/open-chain.sh            # --close undoes it, --status shows it
```

**How it really stands** (measured 2026-10-07; this file said otherwise before): Solana's
practice node listens on *every* address the tower has - ports 8899, 8900 and its
faucet's 9900 - whatever it is told. It has no setting for that. So who reaches it is
decided by the tower's firewall (`ufw`), and behind that by the router:

- **Firewall on:** nobody outside the tower reaches the node until a rule lets them.
  `open-chain.sh` makes the rules - the home network (for example `192.168.0.0/24`) and
  nothing else may reach the node (8899, 8900), the site (8780) and indexers living on
  the tower (8765-8799). Never the faucet's port. `--close` takes them away again.
- **Firewall off:** the whole home network reaches the node already, with the faucet and
  everything else the tower serves; only the router keeps the internet out. The script
  can't narrow that. It says so, and says how to turn the firewall on without locking
  yourself out (allow your SSH port first). It does not turn a firewall on by itself.

It refuses on a machine whose network isn't a private range, restarts nothing, and never
touches the router: the practice chain doesn't leave the house.

On the other machine, the site's Keepers page gives the install command as before. The
site now hands the installer the node's address as *that* machine reaches it (the
tower's, not `127.0.0.1`), and the installer checks the node answers before it sets
anything up.

**A laptop running Linux inside Windows (WSL):** keepers there only call out and need
nothing more. An **indexer** there has to be reachable by the tower's keepers, and Windows
stands in between: when an indexer is set up, `ziran-operator` prints the two commands to
paste into PowerShell *as administrator* (pass the port on to the Linux inside; let the
home network in), and gives the Windows machine's address as the one for keepers.
The Linux side's address changes when Windows restarts: `sudo ziran-operator windows`
prints the commands again with the new one.

## Practice chain only

The chain is set up with nobody running it, and nobody is handed stand-in USDC (see "USDC
on a practice chain" above). The faucet gives 5 practice SOL a press, up to 25 in a
wallet. Each operator's withdrawal address is its
owner's wallet (the practice wallet in your browser here; on devnet and mainnet a wallet
whose key never comes to the machine the operator runs on - decision QQQQQQ).

**A practice chain that is replaced:** operators installed from the download are not
touched by `setup-chain.sh` - not their services, not their keys. On the new chain a key
holds nothing and is registered nowhere, so its daemon waits for its owner's SOL and
registers itself again. Its records of the old chain (which windows it settled, which
transactions it read) would be wrong on the new one, so each daemon notes which chain
its records are from and sets them aside by itself when it finds itself on another
(they are kept, in `/var/lib/ziran-operator/data/another-chain-…`).

## Deploying to devnet (from your laptop, never the tower)

`deploy/devnet-deploy.sh` (41E, 41F) runs on your laptop, in WSL, from the repository. It
uses your keys: the seven program key files and a deploying wallet in `~/ziran-keys/devnet-3`
(since the rename's fresh deploy, 54I; `devnet-2` holds 50A's, `devnet` the first deploy's).
The deploying wallet pays and holds the seven upgrade keys (41D), so it never goes near
the tower.

**You need once:** the Solana tools (you have them), Docker Desktop with WSL integration
on, and `solana-verify` (`cargo install solana-verify`). Plus the deploying wallet, with
devnet SOL in it.

| Step | Run | What it does |
|---|---|---|
| 1 | `deploy/devnet-deploy.sh check` | Spends nothing. Checks the node is devnet, the key files are the addresses in the code, the wallet's balance, and how fresh Pyth's SOL/USD price is on devnet. |
| 2 | `deploy/devnet-deploy.sh build` | The verifiable devnet build of a clean commit, inside Docker, and each program's hash (`deploy/devnet/build-hashes.txt`). Slow the first time. |
| 3 | `deploy/devnet-deploy.sh deploy` | Checks again, works out the SOL it needs and stops if short, deploys the seven programs (or upgrades any that changed), confirms each deployed program's hash is the build's, runs the one-time setup (no operators; your founding keepers start Genesis), checks the genesis record says production timing and "not mainnet", and writes `deploy/devnet/deployment.json`. Safe to run again: what's already there is left alone. |
| 4 | `deploy/devnet-deploy.sh retire` | Only after a fresh deploy to new addresses (50A-50B). Checks the new deploy is recorded and every new program is on devnet with its recorded build, then closes the earlier deploy's seven programs (their addresses are in the newest `deploy/devnet/retired-*/` - since the rename, `retired-2026-10-17/`, under the programs' old names) and returns their rent to the wallet. **Can't be undone**, and a closed program's address can never be used again. Records the old programs made (their accounts) are not refunded. |

Commit `deploy/devnet/` after step 3, not before: the deploy checks its build is of the
commit you're on. Anyone can then rebuild that commit with `solana-verify` and compare.

Settings, if yours differ: `ZIRAN_KEYS` (the key folder), `ZIRAN_DEPLOYER` (the wallet's key
file), `ZIRAN_RPC` (a devnet node; the public one by default).

### The rename's fresh deploy (54I, 2026-10-23), in order

The programs' names and addresses changed, so devnet gets a fresh deploy; ZIRAN's metadata is
written again as "Ziran Protocol" (54H). This time the metadata is uploaded first, so the deploy
carries its link and nothing needs upgrading afterwards.

1. `npm ci --prefix deploy/token`, then `node deploy/token/upload-metadata.mjs` - the new metadata file only; the logo already on Arweave is reused.
2. Commit and push `deploy/token/`.
3. `deploy/devnet-deploy.sh check`, `build`, `deploy`, `metadata`.
4. Commit and push `deploy/devnet/`.
5. `deploy/devnet-deploy.sh retire` - closes 2026-10-17's seven programs.

### ZIRAN's token metadata (once, 43A-43E)

What wallets and explorers show for ZIRAN: its name, ticker, logo and description.

| Step | Run | What it does |
|---|---|---|
| 1 | `npm ci --prefix deploy/token` | The upload kit, in its own folder. |
| 2 | `node deploy/token/upload-metadata.mjs` | Uploads the logo and the metadata file to Arweave - permanent, and free (both are under the 105 KiB free limit; it stops rather than pay). Writes the link to `deploy/token/metadata-uri.txt`. Once only. |
| 3 | commit and push `deploy/token/` | The link becomes part of the code. |
| 4 | `deploy/devnet-deploy.sh build`, then `deploy` | Builds with the link and upgrades ziran-mining (making it more room first if it needs it). |
| 5 | `deploy/devnet-deploy.sh metadata` | Writes the metadata, locked for good, and reads it back. |

## The site for devnet (on the tower, 51A-51I)

**After the rename (54E, 2026-10-23), on a tower set up before it:** the devnet site moves to
the new setup and nothing else does - the practice chain, simulator, practice site and
practice operators keep running the old code under `/opt/tao`. Run once, after the repo is
renamed on GitHub:

| Run (on the tower) | What it does |
|---|---|
| `sudo bash ~/migrate-devnet-site.sh` (copy it over first: `scp -P <ssh-port> ~/ziran-protocol/deploy/migrate-devnet-site.sh <you>@<tower-address>:~/`; done on the tower 2026-10-23) | A `ziran` account and folders; Node and the GitHub deploy key copied over; the renamed code, its packages and the page; your settings carried over (Helius key, alert channel; names `TAO_*` → `ZIRAN_*`); `tao-devnet-site` off, `ziran-devnet-site` on, same port; the old `update.sh` retired. |
| `sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh update` | From then on, how the devnet site takes new code. The full `deploy/update.sh` refuses on this machine while the old practice chain runs, and so do `setup-chain.sh` and `sim-start.sh` (59K). |

The same app as the practice site, reading devnet instead of the practice chain, on its own
port (**8781**; the practice site stays on 8780). On devnet the page signs with the visitor's
own wallet - Phantom, Solflare, Backpack, or any other standard Solana wallet - never with a
key the page or the tower holds. There is no practice wallet and no practice SOL there:
devnet SOL comes from QuickNode's public faucet (55A - no account needed; the wallet sheet links
to it). Solana's own faucet now wants a GitHub sign-in.

The site's server is the website's backend, not part of the protocol: it reads the chain for
everyone, keeps the history the pages show (windows, chapters, prices, participation), and
passes on transactions a visitor's wallet signed - after the same checks as on the practice
chain. It holds no keys. If it stops, the protocol carries on; only the page goes quiet.

| Run (on the tower) | What it does |
|---|---|
| `sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh setup` | Asks for your Helius API key (typed, not shown) - or press Enter for Solana's free public devnet node. Keeps it in `/etc/ziran/devnet-site.env` (root only), starts `ziran-devnet-site.service`, opens port 8781 to the home network if the firewall is on, and checks the site reads devnet. |
| `sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh status` | Running? On devnet? And what its own reading costs: credits an hour, and a month at that rate (`/api/site` on the site gives the same, split by part). |
| `sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh stop` | Stops it and keeps it from starting at boot. |

`sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh update` takes new code and, since 60A,
builds the operator download the site offers at home and on Tailscale (on a tower installed
fresh on the renamed code, `deploy/update.sh` also restarts it). It is public through
the Cloudflare Tunnel - see "The public site" below.

**Wallets need a secure page.** On a plain `http://` address (`http://192.168.0.60:8781`), a
wallet lists itself but never answers "connect" (found 2026-10-23); the page now says so after
30 seconds, and warns up front. Use `https://devnet.ziranprotocol.org` - or, on your own
devices, HTTPS through Tailscale: on the tower, `sudo tailscale serve --bg 8781`, then the
`https://...ts.net` address it prints (`sudo tailscale serve --https=443 off` stops it).

**The public site (2026-10-24):** the page at `https://devnet.ziranprotocol.org` (Vercel), its
server at `https://devnet-api.ziranprotocol.org` (this tower, through a Cloudflare Tunnel). After
pushing changes to the page, update it from the laptop:

| Run (on the laptop, in the repo) | What it does |
|---|---|
| `VITE_ZIRAN_API=https://devnet-api.ziranprotocol.org npm run build --prefix app` | Builds the page, pointed at the server. |
| `npx vercel deploy app/dist --prod` | Sends it to Vercel (project `ziran-devnet`; no Git connection - Vercel never sees the repo). |

The server's side updates on the tower as before (`sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh update`). If the page
ever says "Can't reach the results server", check first that `devnet-api.ziranprotocol.org`
resolves (Cloudflare's DNS must list it, type Tunnel, proxied).

**Ready for the internet (52A-52E; online since 2026-10-24).** The server
treats a request that came through a Cloudflare Tunnel (it carries Cloudflare's
`CF-Connecting-IP` header) as public: the owner's views - alerts, costs, the readout, the
site's own reading cost, the operator download, practice SOL - answer only at home; each
visitor may read about twice a second and send 20 transactions a minute; the node's address
(it holds the Helius key) is never given out, and is taken out of any text that goes out.
Two settings, both needed for the hosted page:

| Setting | Where | What it does |
|---|---|---|
| `ZIRAN_SITE_ORIGINS=https://devnet.ziranprotocol.org` | `/etc/ziran/devnet-site.env` | The hosted page's address(es), comma separated, `https://` only: the browser may read this server from there, and nowhere else. |
| `VITE_ZIRAN_API=https://<the server's public address>` | when the page is built for hosting | Where the hosted page finds this server. For the hosted page, `https://devnet-api.ziranprotocol.org`. Left out, the page reads the server it came from (as when it is opened on the tower's own port). |

**The Keepers page (52G, 52H):** "The deposit float" - what it holds, how many windows as busy as
the busiest so far it covers, and a "Give to the float" button (a plain SOL transfer from your
wallet; a gift can't be taken back). The ~1 SOL seed goes through it. "Is operating paying?" -
the Results page's pay-against-costs table, for everyone, from the operators that report their
costs to the site.

**Your wallet on devnet:** set it to devnet (Phantom: its developer settings' testnet mode;
Solflare and Backpack: their network setting), so what it shows matches the page.

## The outside market (devnet shakedown, 61A-61H)

Trading outside the protocol, on Raydium's devnet pools, so the shakedown sees two things:
a blessed wallet's swap through a program the protocol knows nothing about counts as a
mining attempt, and an outside ZIRAN pool drifts from the protocol's own until arbitrage
(piece 3) closes the gap. Devnet only; it refuses mainnet and testnet. It reads devnet
through the devnet site's node, so the devnet site must be set up first.

| Run (on the tower) | What it does |
|---|---|
| `sudo /opt/ziran/ziran-protocol/deploy/market.sh setup` | Makes its keys (a market wallet and 3 activity wallets, in `/var/lib/ziran/devnet-market/market/keys`), two test tokens - Test Pine (TPINE) and Test Cedar (TCEDR) - and a Raydium pool for each against SOL (1,000,000 tokens and 5 SOL, Raydium's 0.25% tier); funds the activity wallets (1 SOL and 100,000 of each token); starts `ziran-market.service`. The first time, it asks for about 15 devnet SOL for the market wallet: send it from your own wallet and run `setup` again. Each step is done once; running it again does only what's missing. |
| `sudo /opt/ziran/ziran-protocol/deploy/market.sh status` | Balances, each pool's depth and price, the protocol pool against the outside ZIRAN pool, swaps in the last 24 hours, and how many of the activity wallets' transactions the chain counted as attempts. |
| `sudo /opt/ziran/ziran-protocol/deploy/market.sh ziran-pool` | The outside ZIRAN/SOL pool, at the protocol pool's price and a quarter of its size, from the ZIRAN the activity wallets mined (swept to the market wallet until the pool exists). Needs the protocol's ZIRAN/SOL pool open. After a fresh deploy (a new ZIRAN token) it makes the pool again. |
| `sudo /opt/ziran/ziran-protocol/deploy/market.sh stop` / `start` | Stops or starts the bot. The pools stay. Stop it before the testers' deploy (61F). |
| `sudo /opt/ziran/ziran-protocol/deploy/market.sh logs` | Follows the bot's log. |
| `sudo /opt/ziran/ziran-protocol/deploy/market.sh arb-start` | The arbitrage daemon (62A-62H): funds its own wallet to 5 SOL from the market wallet (and opens its token accounts), then starts `ziran-arb.service`. Every 2 minutes it compares the protocol's ZIRAN/SOL, the protocol's ZIRAN/USDC (once open) and the outside ZIRAN pool, and trades the widest gap that beats both pools' fees plus 0.4% - in one transaction refused unless it comes back with at least what it paid in. Its wallet isn't blessed. It keeps about a quarter of its value in stand-in USDC, bought at the practice exchange. Keep it running through the testers' phase. |
| `sudo /opt/ziran/ziran-protocol/deploy/market.sh arb-stop` / `arb-logs` | Stops it; follows its log. |

**The bot:** each activity wallet blesses itself in the next open window (0.1 SOL), then
swaps 0.01-0.05 SOL worth about every 20 minutes, at random - on the test-token pools, and
on the outside ZIRAN pool once it exists. Swaps made while a window is open are its mining
attempts. It tops its wallets up from the market wallet when they run low. Running costs are
the fees and the pools' 0.25%: well under 0.05 devnet SOL a day.

**Updates:** `devnet-site.sh update` restarts the bot and the arbitrage daemon on the new code when they're running.
**On the site (63A-63G):** the devnet site's Results page shows a "Trading outside the protocol" card - the Raydium ZIRAN pool, the gaps between the pools, the arbitrage and the bot over 24 hours - for everyone, labelled as the dev's shakedown tools. The site's server reads the market's records read-only (`ZIRAN_MARKET_DIR`, set in `ziran-devnet-site.service`; it never opens the keys folder) and the pools from the chain, at most every 30 seconds. No market set up: no card.
**`status`** also shows the gap between each pair of pools now and the arbitrage over the last 24 hours (trades, what they gained, which pools they went through). Reading the three pools costs about 8 node lookups a look, about 23,000 a day.
**The local check:** `daemons/scripts/build-raydium.sh` builds Raydium's program from its
open-source code (pinned), and `daemons/scripts/e2e-market.sh` runs all of the above against
it on a local chain.
