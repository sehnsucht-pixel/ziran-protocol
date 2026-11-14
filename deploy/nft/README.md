# The NFTs' files and links (82D, 82E, 82H, 100A-100G, 116H-116I)

The program is built with three links, read from files here, like ZIRAN's own link
(`deploy/token/metadata-uri.txt`):

- `collection-uri.txt`: one line, the Arweave link to the collection's file (name
  "Ziran Protocol", ZIRAN's logo).
- `chapters-uri.txt`: one line, the Arweave folder holding `1.json` ... `81.json`, one file per
  chapter. An NFT's link is this folder, a slash, and its chapter's number with `.json`.
- `transmuted-uri.txt`: one line, the Arweave folder of the 81 transmuted chapter files (116I).
  A transmuted NFT's link is this folder and its chapter's file, the same way.

And two the program doesn't read:

- `art-uri.txt`: the Arweave folder with the art the chapter files point to. It's kept so a
  rerun reuses it.
- `transmuted-art-uri.txt`: the same for the transmuted art. The site reads it too, to show a
  transmuted NFT's still.

Each is empty until its upload. While they're empty, a test build uses stand-in links and
a production build refuses to initialize.

## What an NFT shows

- **Its page:** the chapter's interactive page from `app/public/chapters`, as the NFT's
  `animation_url`. The pages are self-contained, with no outside links (100A).
- **Its still:** `art/<chapter>.jpg`, a 1000x1000 picture of the page, which wallets and
  marketplaces show (100A). Made by `render-stills.mjs` and committed, so they're looked
  over before they go up.
- **Its traits:** Chapter, Title, Chinese Title, Theme, Element, Season, and five more
  (Philosophical Focus, Meditation Type, Symbolic Element, Color Harmony, Temporal
  Variations). They come from the page's own data block. The pages' ordinals-era labels are
  left out, and the pages themselves aren't changed (100B).
  - Chapter 75's page has no five-attribute block. Its five are in `extra-traits.json` (100C).

## The sealed NFT (126I, 143)

Every NFT is minted **sealed**, and stays so until its holder transmutes it. `chapters-uri.txt`
holds the sealed files' folder; the original chapter files (the closed page, which showed the
chapter's English before it was revealed) stay on Arweave, their link kept in
`original-chapters-uri.txt`, and no NFT points at them.

- **Its still:** `art-sealed/<chapter>.jpg`, the site's NFT card made square (1000x1000): the
  chapter in Chinese and as "CH 42", a "?" in the ring, four dots, "SEALED" (`sealed.mjs`). One
  still per chapter, so no mint number on it: that's in the NFT's name on chain. Made by
  `render-stills.mjs --sealed` and committed.
- **No page:** no `animation_url` - the chapter page is the transmuted NFT's.
- **Its traits:** Chapter, and State: Sealed - nothing of the chapter's titles or theme.

Uploaded once, before the fresh deploy's build:

```
node deploy/nft/upload-nfts.mjs --sealed --dry-run
```
```
node deploy/nft/upload-nfts.mjs --sealed --pay
```

It puts up the 81 stills, then the 81 sealed chapter files pointing at them, then writes the
sealed folder into `chapters-uri.txt` (the link before it into `original-chapters-uri.txt`) and
`sealed-art-uri.txt`. `--pay` as below. Run again, it carries on where it stopped; once
done, it refuses. Commit the `.txt` files, then build.

## A transmuted NFT (116H)

Once its chapter is complete, a holder can transmute an NFT (burning about 233.47 ZIRAN). Its
link then moves to its chapter's transmuted file:
- **Its page:** the chapter page opened, made by `transmuted.mjs` from the page in
  `app/public/chapters`: every Chinese character shown from the start, the "Click 道" hint and
  the teachings' pop-ups hidden, and every click stopped. The floating characters, the
  backdrop, the glow and the date-driven colours stay. Nothing else in the page changes.
- **Its still:** `art-transmuted/<chapter>.jpg`, made by `render-stills.mjs --transmuted` from
  that page, and committed like the others. These are saved at JPG quality 60 (the originals at
  85), about the originals' size, so the transmuted set fits what was left of the upload key's
  free allowance (122A).
- **Its traits:** the same, plus "Transmuted: Yes".

## Upload (once, before the devnet build)

From the repository, on the laptop:

```
npm ci --prefix deploy/nft
```
```
node deploy/nft/upload-nfts.mjs --dry-run
```
```
node deploy/nft/upload-nfts.mjs
```

The dry run builds everything in `deploy/nft/staging/` (not committed) and checks it:
- all 81 chapters have every trait;
- every file is under Turbo's free 105 KiB;
- the longest NFT link fits Core's 200 bytes.

The real run checks the wallet's free allowance first and uploads nothing if it falls short.
Then it uploads:
1. the art folder (81 pages and 81 stills);
2. the 81 chapter files, pointing at that art;
3. the collection file;
4. the transmuted art folder (81 opened pages and 81 stills);
5. the 81 transmuted chapter files, pointing at that art.

**When the free tier won't take it (122C):** Turbo's free tier is 10 MiB for a key's life *and*
for a network connection's (its docs say "per wallet and subnet"), so the transmuted set, uploaded
from the same connection as the first set, was refused (a `402`) though the key's own allowance
showed room. Then:

```
node deploy/nft/upload-nfts.mjs --pay
```

It asks Turbo for the upload's price in credits and shows it, with the SOL it takes (never under
0.001 SOL) and what the upload key holds. Credits are bought with **real SOL, on Solana's main
network**, from the upload key itself: if it holds too little, the script says how much to send
to its address, and stops. With enough there, it asks you to type `yes`, buys the credits, waits
for them, and uploads as before. It buys only what the key's credits are short of, with a fifth
more to spare; what's left stays on the key as credit.

It writes the links as it goes, so if it stops partway, running it again carries on. If the
first three are already up (as they were before 116), it uploads only the transmuted set. Once
all three program links are filled it refuses to run again. Commit the `.txt` files, then build.

To render the stills again (needs Playwright with Chromium):

```
node deploy/nft/render-stills.mjs
```
```
ZIRAN_STILL_QUALITY=60 node deploy/nft/render-stills.mjs --transmuted
```

`ZIRAN_STILL_QUALITY` sets the quality a set starts from (85 if unset; a still over the free
limit still steps down from there); `ZIRAN_STILL_OUT` writes the stills to another folder, to
compare. The upload checks the key's free allowance first (`getFreeStatus`): the first upload
and ZIRAN's metadata used about 6.4 MB of what looks like 12 MiB for the key's life, leaving
6.2 MB for the transmuted set (5.8 MB).
