# The NFTs' files and links (82D, 82E, 82H, 100A-100G)

The program is built with two links, read from files here, like ZIRAN's own link
(`deploy/token/metadata-uri.txt`):

- `collection-uri.txt`: one line, the Arweave link to the collection's file (name
  "Ziran Protocol", ZIRAN's logo).
- `chapters-uri.txt`: one line, the Arweave folder holding `1.json` ... `81.json`, one file per
  chapter. An NFT's link is this folder, a slash, and its chapter's number with `.json`.

And one the program doesn't read:

- `art-uri.txt`: the Arweave folder with the art the chapter files point to. It's kept so a
  rerun reuses it.

All three are empty until the upload. While they're empty, a test build uses stand-in links and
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
3. the collection file.

It writes the three links as it goes, so if it stops partway, running it again carries on.
Once both program links are filled it refuses to run again. Commit the three `.txt` files, then
build.

To render the stills again (needs Playwright with Chromium):

```
node deploy/nft/render-stills.mjs
```
