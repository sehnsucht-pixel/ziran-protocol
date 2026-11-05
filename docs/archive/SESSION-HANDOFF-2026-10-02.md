# Ziran Protocol — Session Handoff (2026-10-02 → the app is built read-only; the wallet side is next)

Attach this file at the start of a fresh chat. It supersedes `docs/SESSION-HANDOFF-2026-09-30.md`, whose §1 ("How to work") and §3 ("Sandbox setup") still hold word for word; read them there. `ARCHITECTURE.md` is the permanent source of truth: read §1.3, §1.9, §1.23 (from "After the stress run stalled" on), §5 and §7 before proposing anything.

**Naming:** the repo refers to the project owner only as **"dev"**. Don't write personal names into any file.

---

## 0. First thing in the new chat

1. **Check where GitHub is** (`git log --oneline -3`, or clone with a read-only token the dev provides). Expect **"Step 6b-i: the app, read-only …"** on top of `ba92a0a` (batch voting). If the top is still `ba92a0a`, the dev hasn't applied `step6b-i-app-read-only.patch` yet; don't build on top until it's pushed.
2. **Ask whether the dev confirms decisions EEEEEEEEE–MMMMMMMMM** (§1.23). They were Claude's choices, made while the dev was at work, on the dev's instruction to "connect all the UI points". Record the answer, dated; change whatever the dev wants changed before going further.
3. **Where the tower stands.** It crashed on the night of 2026-10-01 and was being diagnosed in another chat. Nothing in this piece needs the tower. When it's back:
   ```bash
   sudo /opt/ziran/ziran-protocol/deploy/update.sh
   sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh grassroots     # the fresh start still owed from batch voting
   ```
   Then `http://<tower-address>:8780` opens the app; **Watch a wallet** lists the simulated users.
4. **The next new letter is NNNNNNNNN** (nine Ns).

## 1. What exists now

- **The app** (`app/`, React + TypeScript + Vite): `src/App.tsx` (menu, header, wallet picker, `#/page` addresses), `src/pages/*.tsx` (Home, Swap, Liquidity, Mining, Personal, Community, Chapters, Treasury, AssetBacking, Keepers, Governance, HowTo, Results), `src/data.tsx` (one shared set of timed reads), `src/derive.ts` and `src/math.ts` (figures and the pools' arithmetic), `src/look.css` (the agreed look, inside `.look` only), `src/styles.css` (the results view's own styles, inside `.results`/`.viz` only).
- **The results server** (`daemons/src/dashboard.ts` + `daemons/src/appviews.ts`): `/api/state`, `/api/history`, `/api/alerts`, and new `/api/chapters`, `/api/app`, `/api/wallet?address=`, `/api/wallets`. Still no keys, GET only.
- **Wallet history** lives in the results server's `dashboard.sqlite`: `parts` (a wallet's record per window), `facts`, `winfo` (each settled window's books: complete or not).
- **Tests:** anchor suite count and end-to-end results are in ARCHITECTURE.md under "Implemented (step 6b-i …)".

## 2. What's next, in order

1. **The dev's confirmation** of EEEEEEEEE–MMMMMMMMM.
2. **6b-ii, the wallet side.** Lay it out as lettered decisions first. The three that shape it:
   - where the practice wallet's key lives (recommended: in the browser, practice chain only, clearly labeled);
   - how the browser reaches the chain (recommended: the results server passes signed transactions on, as one narrow new route, so the chain stays closed to the network; the alternative is opening the chain's port to the home network). *This makes the results server no longer read-only; say so plainly when proposing it.*
   - which actions first (recommended: blessing and swapping, then liquidity, acceleration, voting, staking).
3. **5f-iii, the simulation panel** (UUUUUUU): users by type, SOL spent and ZIRAN earned by type, the BBBBB study, the written report. It belongs on the Results page. `/api/wallets` already reads the simulator's users.
4. **A fresh grassroots run** on the tower with batch voting, then a stress run for the new ceiling.
5. **Devnet** with production timing.

## 3. Gotchas added this session

- **Self-kill, again:** `pgrep -f "<pattern>"` typed in a command matches that command's own shell. Kill by exact process name (`pgrep -x node`, `pgrep -x solana-test-val`) from a script file.
- **The platform-tools download** (520 MB) was cut off once; download to a file with `curl -C -` in a retry loop and check it with `bzip2 -t` before unpacking.
- **Two looks in one app:** `look.css` rules apply inside `.look`; the results view's inside `.results`. A chart from `components/Charts.tsx` on one of the app's pages goes inside a `<div className="viz">`.
- **A live chain to look at pages:** start the local chain, run `setup`, launch the keepers, the indexer, the results server on 8780 and the simulator's "quick" scenario, and leave them running (a scratch script did this; it isn't in the repo).
- **Looking at pages:** `playwright-core` installed in the scratchpad, launched with the pre-installed Chromium (`/opt/pw-browsers/chromium-*/chrome-linux/chrome`).
