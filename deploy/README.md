# Running the TAO daemons on the tower (step 5e)

Everything TAO runs on the tower lives in its own space, separate from anything else
on that machine:

| What | Where |
|---|---|
| Code (a clone of GitHub's `main`) and tools | `/opt/tao` |
| Daemon data: the practice chain, databases, watcher status | `/var/lib/tao` |
| Settings (including your phone-alert channel) | `/etc/tao/tao.env` |
| Encrypted signing keys, locked to the tower's TPM chip | `/etc/credstore.encrypted/tao-*.cred` |

It all runs under a `tao` system account that can't log in. The services: `tao-localnet`
(the practice chain) and `tao-dashboard` (the results view), grouped under `tao.target`.
Since 2026-10-07 the chain has **no operators of its own** (decisions 13N, 13P): keepers and
indexers are people's, joined from the site's Keepers page with the operator download
(`tao-operator-keeper@…`, `tao-operator-indexer@…` services, in `/var/lib/tao-operator`) -
on the tower or on any other machine. Once 3 keepers are active and an indexer answers
them, the keepers start Genesis themselves. The practice chain's node listens on every address the tower has (see "Operators on
another machine" below); the firewall decides who reaches it. The results view is the one
thing on your home network: the app's page on port 8780.

## The results view

Open **`http://<tower-address>:8780`** in a browser on the home network
(`check-tower.sh` prints the exact address). It updates itself every few seconds: the current
window and its countdown, TAO supply, pools, treasury, every keeper's uptime and
watcher, settled windows, governance, and alerts, with charts over the whole run.

Since step 6b-i that address opens the **app**: Home (the unveiling) and the other pages,
reading the same live numbers. The results view is the last entry in the menu (the
**道 TAO Protocol** button, top left), or go straight to `http://<tower-address>:8780/#/results`.
**Watch a wallet** (top right) fills the "your wallet" parts of the pages with any wallet's
numbers; during a simulation it lists the simulated users by type.

**Your practice wallet** (the same button, since step 6b-ii-a): create one, press **Get 5 practice SOL**,
then **Mining → Blessing → Receive your blessing**. On **Swap** it buys and sells TAO (since
step 6b-ii-b), and on **Liquidity** it adds to a pool and withdraws (6b-ii-c); once blessed,
each of these is also a mining attempt. A blessed wallet can also **accelerate** (Mining →
Blessing) and **vote** on proposals made after its blessing (Governance), since 6b-ii-d, and **make a
proposal** there (6b-ii-e; the 2 SOL bond takes one press of "Get 5 practice SOL"). Its key stays in that browser; **Back up**
saves it as a file, and **Restore** on another device gives both the same wallet. It is
labeled "Practice" everywhere and exists only on a practice chain.

The server holds no keys. Its views only read. Two routes do more, on a practice chain
only: one passes on a transaction your browser already signed (only the actions built so
far - blessing, swapping, liquidity, acceleration, voting, making a proposal, sending SOL - for the
wallet that signed), the other asks the practice chain's faucet for practice
SOL (5 a press, none for a wallet holding 25 or more - enough for one wallet to fund
a full set of operators, 19F). If the page
doesn't load from the laptop but `check-tower.sh` says the view is answering, the
tower's firewall is blocking it; `check-tower.sh` prints the one command that opens
port 8780 to the home network only.

## First install

**Before you start:** the tower is up to date and rebooted, and the free **ntfy** app
is on your phone.

1. **Copy the install script to the tower** (from WSL on the laptop):
   ```bash
   scp -P <ssh-port> ~/tao-protocol/deploy/install.sh <you>@<tower-address>:~/
   ```
2. **On the tower, run it:**
   ```bash
   sudo bash ~/install.sh
   ```
   The first run stops at step 2 and shows a **deploy key**: one line starting with
   `ssh-ed25519`. On GitHub open the repo → **Settings → Deploy keys → Add deploy key**,
   title `tao tower`, paste the line, leave **"Allow write access" unchecked**, click
   **Add key**. Then run `sudo bash ~/install.sh` again. It downloads the tools, the
   code, and builds (10–20 minutes the first time).
3. **Subscribe on your phone:** the install ends by printing your alert channel's name.
   In ntfy tap **+**, enter that name (server: ntfy.sh), subscribe. Treat the name like a
   password.
4. **Start a practice chain** (no operators on it yet - the script says how to join yours):
   ```bash
   sudo /opt/tao/tao-protocol/deploy/setup-chain.sh
   ```
   Type `yes` when asked (or add `--yes` to skip the question). About a minute.
5. **Wait 2–3 minutes, then check everything:**
   ```bash
   sudo /opt/tao/tao-protocol/deploy/check-tower.sh
   ```
   Every line should say `PASS` or `INFO`, ending in `ALL CHECKS PASSED`, and a test alert should
   appear on your phone. Before your operators have joined it says so (`INFO  Genesis not
   started yet: 0 of 3 keepers active …`).

## Everyday commands

| To… | Run |
|---|---|
| See what's running | `systemctl list-units 'tao*'` |
| Watch one of your keepers (Ctrl-C to stop watching) | `sudo tao-operator logs keeper-1` |
| How your operators stand | `sudo tao-operator status` |
| Stop / start / restart everything | `sudo systemctl stop tao.target` (or `start`, `restart`) |
| Get the latest code from GitHub and rebuild (programs, daemons, the page, and the service files) | `sudo /opt/tao/tao-protocol/deploy/update.sh` |
| Start over with a fresh practice chain (your operators keep their keys; each waits for SOL and registers again) | `sudo /opt/tao/tao-protocol/deploy/setup-chain.sh` |
| Write a readout of the run so far, with the alerts taken apart (then open `http://<tower>:8780/api/report`) | `sudo /opt/tao/tao-protocol/deploy/report.sh` |
| Send yourself a test alert | `sudo -u tao bash -c 'set -a; . /etc/tao/tao.env; /opt/tao/tao-protocol/deploy/alert.sh test'` |
| Get phone alerts about proposals that wait for *your* vote (6c) | `echo "TAO_MY_WALLET=<your practice wallet's address>" \| sudo tee -a /etc/tao/tao.env`, then `sudo /opt/tao/tao-protocol/deploy/update.sh` |

**Speeds:** `TAO_BUILD_FEATURES` in `/etc/tao/tao.env` picks the program build: `test-timing`
(60-second windows, for quick checks), `sim-timing` (10x: 18-minute windows, for long
simulation runs), or empty for production timing. After changing it, run `update.sh`
and then `setup-chain.sh` (a new speed needs a fresh practice chain).

After `update.sh`: if it says **the programs changed**, the practice chain still runs the
old ones — start a fresh chain with `setup-chain.sh`. (A daemon-only change needs
nothing more.)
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
curl -fsSLO http://<the site>/download/tao-operator-linux-x64.tar.gz
echo "<the checksum the site shows>  tao-operator-linux-x64.tar.gz" | sha256sum -c -
tar xzf tao-operator-linux-x64.tar.gz
sudo ./tao-operator/install.sh --site http://<the site>
```

The download (about 45 MB) holds the keeper and indexer daemons already built and their
own copy of the runtime. The installer makes an account `tao-operator` that can't log in,
and uses `/opt/tao-operator` (software), `/var/lib/tao-operator` (data) and
`/etc/tao-operator` (settings). It takes the Solana node's address from the site; give
your own with `--rpc https://…`. It starts nothing.

**2. Set up the operator**

```bash
sudo tao-operator join keeper --owner <your wallet's address>      # or: join indexer
```

It makes the signing key, locks it to the machine (no readable copy is kept), starts the
service, and prints the operator's **signing address**. The operator is now running and
waiting.

**An indexer also needs an address the keepers can reach.** Keepers read an indexer's
reports over the network, at the address the indexer records in its own record on the
chain. The first time an indexer is set up on a machine, the command asks once for that
machine's address (a name or an IP address) and offers the one it finds; give it up front
with `--address <address>`, change it later with `sudo tao-operator address <address>`.
The indexer's port (8765 for the first, 8766 for the next) must be open to that address:
on a home network, forward the port on the router to the machine. An indexer that can't be
reached still runs and heartbeats, but no keeper reads it - `sudo tao-operator status`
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
`sudo tao-operator status` on the machine shows the same.

**4. Leaving.** On the Keepers page, **Leave** on your operator's card (it asks twice);
after the protocol's wait (7 days; 16.8 hours at 10x; 5 seconds on the test build),
**Withdraw stake**. The stake and the record's
deposit return to your wallet. Then, on the machine:

```bash
sudo tao-operator remove keeper-1
```

sends what the signing key still holds to your wallet and destroys the key. It refuses
while the operator is still on the chain, and while any mining record the key paid a
deposit for is still open (those deposits return to the key as the records close): run it
again later.

| To… | Run |
|---|---|
| See how your operators stand | `sudo tao-operator status` |
| Read an operator's log | `sudo tao-operator logs keeper-1` |
| See or change the address keepers read this machine's indexers at | `sudo tao-operator address [<address>]` |
| Get the newest software from the site | `sudo tao-operator update` |
| See the installed version | `tao-operator version` |

**On the tower** the download is rebuilt by `update.sh` on every update and served by the
results server. Rehearsing it there means installing from the site onto the tower itself:
it lives beside the tower's own daemons and shares nothing with them.

**Not yet possible: an operator on a different machine from the site.** The practice
chain only listens on the tower; and keepers learn where indexers are from the site,
which for now lists only indexers on its own machine (an indexer asks the site to list it,
and the site checks it against the chain). Indexers publishing their own address on the
chain is the planned fix; it changes a program.

**The checksum** the site shows guards against a damaged download. It is the site vouching
for its own file: when the code is public the same file will also be published on GitHub,
built from the public source, as an independent check.

## Simulations (5f)

```bash
sudo /opt/tao/tao-protocol/deploy/sim-start.sh grassroots     # 10x speed, a fresh chain at window 0, then the users
sudo /opt/tao/tao-protocol/deploy/sim-stop.sh                 # stop the users; the chain keeps running
journalctl -fu tao-sim@grassroots                             # watch the users
```

`sim-start.sh` wipes the current practice chain (a simulation always starts at window 0).
The previous simulation's records are kept first, in `/var/lib/tao-runs/<date>-<scenario>/`.
Details: `sim/README.md`.

**The stress run:**
```bash
sudo /opt/tao/tao-protocol/deploy/sim-stop.sh                 # stop whatever run is going
sudo /opt/tao/tao-protocol/deploy/sim-start.sh stress         # fresh chain, then the stress users
journalctl -fu tao-sim@stress                                 # watch it
sudo python3 -m json.tool /var/lib/tao/sim/stress-summary.json   # the summary, once it has stopped itself
```
It stops itself (an alert tells you) once the keepers or the indexer fall behind, or after
18 mining windows (about 6 hours at 10x).

## What sends a phone alert

- **urgent**: a keeper signalled a **pause** (a person must investigate, then signal
  resume — nothing resumes on its own); a service crashed 5 times in 10 minutes and
  systemd stopped restarting it.
- **high**: a keeper's watcher sees an **impossible state** (each keeper that sees it
  sends its own).
- **high**: the **protocol stalled** — a window overdue to close or open, a closed window
  not settling, or pairing waiting more than a window. Usually a keeper is out of SOL or
  offline: check the keepers' balances (on the practice chain, refill them from the faucet).
  Each keeper sends its own; a stall never pauses anything.
- **high**: the **deposit float is short** — the treasury's float couldn't cover some
  records' rent, so keepers paid for them (and get those refunds back). It refills at the
  next pairing and grows towards three times the busiest window (half of each pairing at most). Repeated alerts mean pairing
  isn't happening: check for a stall alert too.
- **normal**: a signing key is **low on SOL** for fees.
- **high**: a simulation's user-level check failed (during simulations only).
- **default**: a stress run finished; its summary is ready.

The same alert repeats at most once every 10 minutes.

## Operators on another machine (a laptop)

```bash
sudo /opt/tao/tao-protocol/deploy/open-chain.sh            # --close undoes it, --status shows it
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
stands in between: when an indexer is set up, `tao-operator` prints the two commands to
paste into PowerShell *as administrator* (pass the port on to the Linux inside; let the
home network in), and gives the Windows machine's address as the one for keepers.
The Linux side's address changes when Windows restarts: `sudo tao-operator windows`
prints the commands again with the new one.

## Practice chain only

The chain is set up with nobody running it. Each operator's withdrawal address is its
owner's wallet (the practice wallet in your browser here; on devnet and mainnet a wallet
whose key never comes to the machine the operator runs on - decision QQQQQQ).

**A practice chain that is replaced:** operators installed from the download are not
touched by `setup-chain.sh` - not their services, not their keys. On the new chain a key
holds nothing and is registered nowhere, so its daemon waits for its owner's SOL and
registers itself again. Its records of the old chain (which windows it settled, which
transactions it read) would be wrong on the new one, so each daemon notes which chain
its records are from and sets them aside by itself when it finds itself on another
(they are kept, in `/var/lib/tao-operator/data/another-chain-…`).
