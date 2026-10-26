# Devnet Shakedown Checklist

*Last updated 2026-10-25 (decision 60A).*

A private run of Ziran Protocol on Solana devnet, with only the dev's own operators and wallets, before testers are invited. It is the first time the protocol runs on a real network. When it has run clean, a fresh deploy with new addresses opens devnet to testers (see the end).

Tick each item as it holds. "Check" says what working looks like. Anything that doesn't hold goes into a dated note at the bottom, then into `ARCHITECTURE.md`.

What this run can't show, because it takes too long at production timing, stays covered by the practice chain and the tests: the year-one rules, the Eternal Journey, and anything that needs many users.

---

## 0. Before starting

- [ ] **The latest code is on the tower's devnet site.** On the tower: `sudo /opt/ziran/ziran-protocol/deploy/devnet-site.sh update`.
  Check: it ends with the site reading devnet, and `ls /opt/ziran/ziran-protocol/download` shows `ziran-operator-linux-x64.tar.gz` (the operator download, built by the update since 60A).
- [ ] **The site opens over HTTPS at home.** The operator download is only for the home network and Tailscale; the public page (devnet.ziranprotocol.org) refuses it. Wallets need HTTPS. So run the operator steps from the tower's Tailscale address: on the tower, `sudo tailscale serve --bg 8781`, then open the `https://…ts.net` address it prints, on the laptop (`sudo tailscale serve --https=443 off` stops it).
  Check: Phantom (or Solflare) connects on that page, and the Keepers page's **Become a keeper** shows the download with a checksum, not "This site hasn't built its download yet".
- [ ] **The owner wallet is ready.** Your Phantom wallet on the laptop is every operator's owner: it funds them and is the only key that can take a stake back out. It's the cold key; nothing about it goes on the tower (QQQQQQ).
  Check: it holds enough devnet SOL. Roughly: each keeper about 1 SOL of stake plus deposits and running money, each indexer about 0.5 SOL plus the same; the Keepers page shows the exact amount before you send. With 4 keepers, 1–2 indexers and a few test wallets, set aside about 10 SOL.
- [ ] **Phone alerts work.** After the first operator joins: `sudo ziran-operator alerts https://ntfy.sh/<a name only you know>`.
  Check: the test alert reaches your phone.
- [ ] **Know which node the operators use.** Installed from the site at home, operators use the site's Helius devnet key. That's fine to start. Watch for `NODE REFUSALS` (section 2). If it appears, give a machine its own key with `--rpc` at install.

## 1. Founding operators and Genesis

Keepers start Genesis themselves as soon as **3 keepers are active and an indexer answers**. Every keeper registered before that moment is a *founding* keeper and serves from day one. To have 4 founding keepers (so one can be stood down later without dropping below 3), **join all 4 keepers first and the indexer last**.

- [ ] **Keepers 1–3 on the tower.** On the Keepers page, **Become a keeper**: run its download-and-install commands on the tower, then `sudo ziran-operator join keeper --owner <your wallet's address>`, then paste the signing address it prints into step 3 and send from your wallet.
  Check: `sudo ziran-operator status` shows each one registered and active; the Keepers page lists them under "Your keepers". The log says it's waiting: `Genesis not started yet: no indexer has joined…`.
- [ ] **Keeper 4 on the laptop** (WSL), the same way.
  Check: it registers from the other machine. Its status shows the same as the tower's.
- [ ] **The indexer on the tower** (the last to join). `join indexer`; give the tower's home-network address when it asks.
  Check: `status` shows it `reached` by the keepers, with no `NOT BEING READ BY KEEPERS`.
- [ ] **Genesis starts.** One keeper starts it within a round.
  Check: a phone alert ("Genesis has started"); the site shows the 24-hour countdown; all 4 keepers are on the duty list as founding keepers.
- [ ] **Window 1 opens on time,** 24 hours later.
  Check: the site's ring shows the first character's window open, 3 hours long, 81 blessing slots.

## 2. The first days (windows every 3 hours)

- [ ] **Blessing.** From 2–3 test wallets (not the owner wallet), bless during an open window: 0.1 SOL gift plus about 0.004 SOL of deposits.
  Check: each shows "blessed" at 50% maturation; the window's blessing slots go down by one each.
- [ ] **Passive mining.** Make ordinary transactions from the blessed wallets while a window is open (sending SOL between them is enough).
  Check: the Mining page counts the attempts; only successful transactions the wallet paid the fee for count; no more than 50 count per wallet per window.
- [ ] **Outcomes and rewards.** After a window closes: about 30 minutes for the reporting deadline, then the roll.
  Check: the character is revealed; hash winners, participation, lottery and the treasury's 10% are paid automatically, scaled by maturation; the window shows as settled. Nobody claims anything.
- [ ] **The ZIRAN/SOL pool opens** at the first settlement that has blessing SOL to pair.
  Check: Treasury and Swap pages show the pool with a price; part of the SOL may first go to the deposit float.
- [ ] **The ZIRAN/USDC side (60B: measure, don't change yet).** Its 40% waits for a conversion through the practice exchange, and on devnet Pyth's price is often just over the 60-second limit, so conversions succeed only on a retry that catches a fresh price.
  Check, and note the numbers: how many hours until the first conversion; how often keeper logs show a stale-price retry; when ZIRAN/USDC opens. If conversions stall for a day or more, that's the case for changing it before the testers' deploy.
- [ ] **Accelerate** one test wallet.
  Check: 0.1 SOL, +5% maturation at once, the next costs 0.15 SOL and waits 3 days.
- [ ] **Swap and liquidity** with a test wallet: buy and sell ZIRAN, add and remove a little liquidity.
  Check: the confirmation sheet shows what leaves and arrives; balances match.
- [ ] **Give to the float** a small amount from the Keepers page.
  Check: the float's balance goes up by it. Until enough blessings have been paired in, the float can't cover every record, so keepers pay some themselves (and get it back when the records close) and a "deposit float short" alert goes out. That's expected in the first windows; giving about 1 SOL to the float before Genesis avoids it.
- [ ] **Daily operator pay** (every 24 hours).
  Check: each keeper's fee refund arrives at its signing key as plain SOL; the rest of the day's pay goes to the owner wallet, by periods present; Results' "Is operating paying?" shows pay against costs.
- [ ] **Node costs.** Once a day: `sudo ziran-operator status` on each machine.
  Check: the `node lookups` monthly projection fits your Helius plan; no `NODE REFUSALS`. Write down each operator's daily lookups. These are the first real numbers after 58A–58C.
- [ ] **No alarms.** Check: no `ALERT` in any keeper's log (a keeper that sees the books break would signal a pause), and no unexplained phone alerts.
- [ ] **A governance proposal.** Propose a small setting change (the swap fee, say) with a test wallet, and vote on it.
  Check: 2 SOL bond taken; the vote runs 7 days, then a 2-day timelock, then anyone applies it (about 9 days in all); the bond comes back if quorum is reached with at least 25% FOR. The wind-down option shows greyed out ("not in the first 12 months").

## 3. Week 1

- [ ] **A tower reboot.** Restart the tower once, during a quiet stretch.
  Check: the site and every operator come back on their own; nothing missed a window it was due for; the keepers catch up.
- [ ] **Stand-down.** Stop keeper 4 on the laptop for just over a day (8 heartbeat periods): `sudo systemctl stop ziran-operator-keeper@keeper-1` in WSL (the laptop's first keeper is `keeper-1`; `sudo ziran-operator status` shows the name). Start it again with `sudo systemctl start ziran-operator-keeper@keeper-1`.
  Check: the others stand it down (never below 3 on the list); when it's started again it goes back on with its next heartbeat. No pay for the periods it was away.
- [ ] **A second indexer on the laptop.** `join indexer` in WSL, and `sudo ziran-operator windows` for the Windows commands that let the tower's keepers reach it.
  Check: `reached` by the keepers, paid only for the periods it was reached.
- [ ] **Window records retire** after 56 windows (7 days).
  Check: the oldest window records close and their deposits return to the float or the keeper that paid.
- [ ] **End of chapter 1** (59 characters, about 7.4 days after window 1) and its 12-hour meditation.
  Check: the site shows 息 in the ring with the breathing ring and the whole chapter; no windows open during it; chapter 2 opens on time with 80 blessing slots per window.

## 4. Week 2

- [ ] **A late keeper seasons.** A fifth keeper joins after Genesis.
  Check: it heartbeats and does chores but isn't drawn for duty or paid for 14 days; with 90% uptime it then goes on the duty list by itself.
- [ ] **The governance change applies** after its vote and timelock.
  Check: the new value shows on the Governance page.
- [ ] **Stake refresh.** Check: the required stake shown for keepers and indexers updates (at most once a day, from Pyth's averaged price).

## 5. Outside trading

The outside market runs on the tower (`deploy/market.sh`; 61A-61H). It can start any time after Genesis. The protocol's ZIRAN/SOL pool must be open before the outside ZIRAN pool can be made.

- [ ] **Set it up.** On the tower: `sudo /opt/ziran/ziran-protocol/deploy/market.sh setup`. The first time it stops and asks for devnet SOL for the market wallet (about 15 SOL; it prints the address). Send it from your Phantom wallet and run `setup` again.
  Check: it makes Test Pine (TPINE) and Test Cedar (TCEDR), a Raydium pool for each against SOL (1,000,000 tokens and 5 SOL each), funds 3 activity wallets, and starts the bot. If it says devnet's Raydium has no 0.25% fee tier, or a Raydium step fails, nothing more is made: note what it said.
- [ ] **The activity wallets bless themselves** in the next open window. Check: `sudo /opt/ziran/ziran-protocol/deploy/market.sh status` shows each one "blessed".
- [ ] **Swaps through Raydium count as attempts (60C).** After a few windows, `market.sh status`.
  Check: its `attempts:` line says the chain counted every one ("every one"). If it says "short in window …", indexers missed outside transactions: note which windows.
- [ ] **The outside ZIRAN pool (60D).** Once the activity wallets have mined some ZIRAN (it's swept to the market wallet) and the protocol's ZIRAN/SOL pool is open: `sudo /opt/ziran/ziran-protocol/deploy/market.sh ziran-pool`.
  Check: it opens at the protocol pool's price; `status` shows both prices and how far apart they are; the bot then trades there too, so the gap grows until arbitrage closes it.
- [ ] **Arbitrage (60E).** On the tower: `sudo /opt/ziran/ziran-protocol/deploy/market.sh arb-start` (it funds its wallet with 5 SOL from the market wallet).
  Check: `market.sh status` shows the gaps between the pools staying under about 1% (both fees plus the 0.4% margin), its trades in the last 24 hours with what they gained (never a loss), and trades going through the protocol's pools - which is fee income for operators. Once ZIRAN/USDC is open, it also holds stand-in USDC and keeps that pool in line.
- [ ] **The site shows it (60G).** After `devnet-site.sh update`, the Results page has a "Trading outside the protocol" card (public, at devnet.ziranprotocol.org too).
  Check: it shows the Raydium ZIRAN pool's price, how far apart each pair of pools is against the gap where arbitrage trades, the arbitrage and the bot over 24 hours, and "the chain counted N of its N transactions as mining attempts - every one". It matches `market.sh status`.
- [ ] **Load.** Check: indexers keep up (no deadline misses) and node costs stay within the plan with the bot running.
- [ ] **Before the testers' deploy:** `sudo /opt/ziran/ziran-protocol/deploy/market.sh stop` (61F) stops the activity bot. The pools stay, and the arbitrage keeps running.

## 6. Go / no-go for the testers' deploy

All of these hold:

- [ ] Every window opened and closed on time, settled and paid, with no stuck window.
- [ ] No `ALERT`, no unexplained phone alert, no pause.
- [ ] Operators' node use fits the plan you'll ask testers to use, or the guidance for operators says what they'll need.
- [ ] The ZIRAN/USDC side opened, or a change for 60B is decided.
- [ ] Anything found is fixed or written down as known, in `ARCHITECTURE.md`.
- [ ] **For testers who want to operate:** the operator download offered on the public site (52D's "testers' piece"), not only at home.

Then the fresh deploy:

1. Seven new program keys on the laptop (a new `~/ziran-keys/devnet-4` folder, with the same deploying wallet copied in).
2. A patch with the new addresses.
3. `deploy/devnet-deploy.sh` with `build`, `deploy`, `metadata`, then `retire` for the shakedown's programs.
4. The tower's devnet site updated, and the page rebuilt and sent to Vercel.
5. The outside ZIRAN pool made again for the new token: `market.sh ziran-pool` (60D). The test tokens and their pools carry over.
6. The founding operators joined again, the same way as section 1.

---

## Notes from the run

*(date — what was seen — what was done)*
