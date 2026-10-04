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
(the practice chain), `tao-keeper@keeper-1` … `@keeper-7`, `tao-indexer@indexer-1`,
`tao-dashboard` (the results view), grouped under `tao.target`. The practice chain and
the indexer listen only on the tower itself (127.0.0.1). The results view is the one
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

**Your practice wallet** (the same button, since step 6b-ii-a): create one, press **Get 1 practice SOL**,
then **Mining → Blessing → Receive your blessing**. On **Swap** it buys and sells TAO (since
step 6b-ii-b), and on **Liquidity** it adds to a pool and withdraws (6b-ii-c); once blessed,
each of these is also a mining attempt. A blessed wallet can also **accelerate** (Mining →
Blessing) and **vote** on proposals made after its blessing (Governance), since 6b-ii-d, and **make a
proposal** there (6b-ii-e; the 2 SOL bond takes three presses of "Get 1 practice SOL"). Its key stays in that browser; **Back up**
saves it as a file, and **Restore** on another device gives both the same wallet. It is
labeled "Practice" everywhere and exists only on a practice chain.

The server holds no keys. Its views only read. Two routes do more, on a practice chain
only: one passes on a transaction your browser already signed (only the actions built so
far - blessing, swapping, liquidity, acceleration, voting, making a proposal, sending SOL - for the
wallet that signed), the other asks the practice chain's faucet for practice
SOL (1 a press, none for a wallet holding 5 or more). If the page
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
4. **Start a practice chain and the daemons:**
   ```bash
   sudo /opt/tao/tao-protocol/deploy/setup-chain.sh
   ```
   Type `yes` when asked (or add `--yes` to skip the question). About a minute.
5. **Wait 2–3 minutes, then check everything:**
   ```bash
   sudo /opt/tao/tao-protocol/deploy/check-tower.sh
   ```
   Every line should say `PASS`, ending in `ALL CHECKS PASSED`, and a test alert should
   appear on your phone.

## Everyday commands

| To… | Run |
|---|---|
| See what's running | `systemctl list-units 'tao*'` |
| Watch a keeper live (Ctrl-C to stop watching) | `journalctl -fu tao-keeper@keeper-1` |
| Show a keeper's last 50 lines | `journalctl -u tao-keeper@keeper-1 -n 50` |
| Stop / start / restart everything | `sudo systemctl stop tao.target` (or `start`, `restart`) |
| Get the latest code from GitHub and rebuild (programs, daemons, the page, and the service files) | `sudo /opt/tao/tao-protocol/deploy/update.sh` |
| Start over with a fresh practice chain | `sudo /opt/tao/tao-protocol/deploy/setup-chain.sh` |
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

## Joining as an operator (the operator kit)

`operator.sh` takes a keeper or an indexer through the whole of an operator's life, the
same way on a practice chain as it will go on devnet and mainnet. Nothing is given to it
for free: you send it its SOL yourself.

| To… | Run |
|---|---|
| Join as a keeper or an indexer | `sudo /opt/tao/tao-protocol/deploy/operator.sh join` |
| See how your operators stand | `sudo /opt/tao/tao-protocol/deploy/operator.sh status` |
| Leave (starts the wait before the stake comes back) | `sudo /opt/tao/tao-protocol/deploy/operator.sh leave keeper-8` |
| Take the stake out, once the wait is over | `sudo /opt/tao/tao-protocol/deploy/operator.sh withdraw keeper-8` |

**Joining, step by step.** `join` asks three things - the node to use (Enter for this
machine's), keeper or indexer, and a name (Enter for the next free one, `keeper-8`,
`indexer-2`) - and then:

1. **Makes two keys.** The *signing key* stays on this machine; the daemon uses it every
   day. The *withdrawal key* is shown **once**, as a line of 64 numbers: copy it somewhere
   that isn't this machine (a password manager, a file on another device) and type
   `saved`. It is not kept here. It is the only key that can take the stake back out.
2. **Says what to send, and where.** The stake the protocol requires today, the deposits
   Solana holds for the new records, running money for fees, and - for a keeper - working
   money (a keeper pays the deposits for mining records when the protocol's own float is
   short, and gets them back as the records close). It prints the signing address and the
   total.
3. **Waits for the SOL.** On the practice chain: in the app, open the wallet sheet, get
   practice SOL (1 a press), press **Send SOL**, paste the signing address, enter the
   total. You can send it in parts; the wait shows what has arrived. Ctrl-C stops the
   wait; running `join --role … --name …` again carries on.
4. **Registers**, locks the signing key to this machine (the readable key file is
   destroyed), starts the service, and watches for the first heartbeat and the first duty.

**Leaving.** `leave <name>` asks you to type `leave`, then to paste the withdrawal key
(it isn't shown and isn't stored). The withdrawal key pays that transaction's fee itself:
if its address holds nothing, the command shows the address and waits for 0.01 SOL - send
it from the app as before. The operator comes off the active list at once and its service
stops. The stake can be withdrawn after the protocol's wait: 7 days (16.8 hours at 10x,
5 seconds on the test build).

**Withdrawing.** `withdraw <name>`, with the withdrawal key pasted again: the stake and the
record's deposit arrive at the withdrawal address. Then it offers to send everything on to
another address (your practice wallet's, say). A keeper's signing key is emptied and
destroyed only when no mining record it paid a deposit for is still open - those deposits
return to the signing key as the records close. If some are open, the command says so and
keeps the key; run `withdraw <name>` again later (no withdrawal key needed the second
time) to collect what came back and remove the key.

**On this one machine only, for now:** keepers find indexers from a list on their own
machine (`/var/lib/tao/indexers.json`), and an indexer answers only on its own machine.
The kit adds a new indexer to that list and the keepers pick it up without a restart.
An operator on a second machine needs a way for keepers to reach indexers elsewhere,
which isn't designed yet.

**On a machine without the TAO code:** copy `install.sh` and `operator.sh` to it and run
`sudo bash operator.sh join`; it installs first. That path has not been rehearsed.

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

## Practice chain only

`setup-chain.sh` also creates each operator's **cold key** on the tower
(`/var/lib/tao/cold`): worthless test keys for a private chain. On devnet and mainnet,
cold keys are made on the laptop (or a hardware wallet) and never come to the tower
(decision QQQQQQ).
