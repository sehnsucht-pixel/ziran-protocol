# The UI look and layout (design reference, 2026-09-30)

*Last updated 2026-10-25.*

The agreed look for the Ziran Protocol app: the old `tao-ui.jsx`'s 12 pages (the legacy UI, from before the rename) and their sections, in a sleeker, cleaner style taken from the token design. **Sample data only** — nothing here talks to the chain. Step 6b builds the real pages in `app/` from this reference. Decisions: ARCHITECTURE.md §1.23, "The UI look".

## Look at it

Open **`preview/index.html`** in a browser (double-click it in the file explorer, or from WSL: `explorer.exe "$(wslpath -w design/ui/preview/index.html)"`). The **道 Ziran Protocol** button at the top left opens the page menu; tabs work on Mining, Swap, Liquidity, Community Stats and Governance. The fonts come from Google Fonts, so they need an internet connection (without it the page falls back to system fonts).

## What's here

| Path | What it is |
|---|---|
| `preview/*.html` | The 12 pages as plain web pages, for viewing (`index.html` is Home). |
| `canvas/*.dc.html`, `canvas/canvas.json` | The same pages in the Claude Design canvas's format, as they were on the canvas — for loading back onto a canvas to keep refining. The token images are referenced there as the canvas's uploaded files (`/_blob/…`); the preview uses `app/public/brand/` instead. |
| `build-mockup.py` | Writes `canvas/*.dc.html` from one shared style, menu and sample state (chapter 12, 31 of 49 characters revealed). The page text and numbers live here. |
| `make-preview.py` | Turns `canvas/` into `preview/`. |

After changing `build-mockup.py`: `python3 design/ui/build-mockup.py && python3 design/ui/make-preview.py`.

## The look in short

- Near-black ground; the token's cyan glow only on the 道 mark, the character ring, the one main button per screen and "current" markers. Quiet greys for everything else.
- Geist for text, Geist Mono for numbers, Noto Serif TC for Chinese characters. Thin line icons, no emoji.
- **Home is the unveiling:** the text runs through the token ring; the hidden character waits inside it, and the ring's outer arc is the window's timer (it fills as the 3-hour window passes). Below: the current chapter with its meaning unfolding, "Your window", recent unveilings, then the stats.
- **Mining's first tab is "This window":** the ring and countdown, your attempts as they're counted, your odds.
- **Honest numbers:** no "success rate" (it's always about 1 in 16 by design); instead ZIRAN per SOL spent, the chance of a hash win this window, maturation, ZIRAN per participant.
- Works at phone width (checked at 390 px: no sideways scrolling on any page).

## Changed from the old jsx because the protocol works differently now

- Liquidity: no price ranges or single-sided deposits (plain pools; adds go in at the pool's ratio).
- Wind-down: 60% of all blessed wallets (not 80% with 10% participation). Governance: 5% quorum, 2-day wait, vote weight 1–5.
- Operators: stakes, uptime and the 7-day cooldown as built; a short stake pauses pay, it doesn't remove the operator.
- The character being mined shows as "?" until its window closes (as in the results view).

## Built for real (6b-i, 2026-10-02; updated 2026-10-25)

The twelve pages are now in `app/src/pages/`, reading live from the site, with the results
view as a thirteenth page and the Keepers page's "Become a keeper / an indexer" steps
(`Operate.tsx`). This folder stays as the look's reference with sample data. What changed
on the way from sample to live:

- Chapter titles come from the chapter pages' own descriptions; the sample's "The Five Colors" was made up.
- Left out, because the chain has no source for them: achievements, holder archetypes, streaks, peak and off-peak hours, fees earned per liquidity position.
- "Connect wallet" became a **Wallet** button. On a practice chain it opens a practice wallet kept in the browser, which can bless, swap, add and withdraw liquidity, accelerate, vote, propose and send SOL (6b-ii); without one it reads "Watch a wallet", and buttons that need a signature are switched off. On devnet it connects the visitor's own wallet instead (Phantom, Solflare, Backpack or any standard Solana wallet, 51A-51I); the practice wallet is for practice chains only.

## Still open

- The reveal moment: when the arc completes, the "?" gives way to the character, which joins the line of revealed text (the live page swaps them, without a transition yet).
- Achievements: the protocol doesn't have them; the app would compute them, or they stay cut.
