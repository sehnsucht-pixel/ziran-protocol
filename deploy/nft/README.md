# The NFTs' links (82D, 82E, 82H)

Fixed into the program at build time, like ZIRAN's own link (`deploy/token/metadata-uri.txt`).

- `collection-uri.txt` - one line: the Arweave link to the collection's file (name
  "Ziran Protocol", the 道 logo).
- `chapters-uri.txt` - one line: the Arweave folder holding `1.json` ... `81.json`, one
  file per chapter (the chapter as a trait, its image). An NFT's link is this folder,
  a slash, and its chapter's number with `.json`.

Both are empty until the files are uploaded, before the devnet build. While they are
empty, a test build uses placeholder links and a production build refuses to
initialize.
