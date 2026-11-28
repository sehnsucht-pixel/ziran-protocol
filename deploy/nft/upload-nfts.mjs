// Uploads the NFTs' files to Arweave, once (100A-100G), and writes the two links the
// program is built with: deploy/nft/chapters-uri.txt and deploy/nft/collection-uri.txt.
// Run on the dev's laptop, from the repository:
//
//   npm ci --prefix deploy/nft
//   node deploy/nft/upload-nfts.mjs --dry-run      (builds and checks everything, uploads nothing)
//   node deploy/nft/upload-nfts.mjs
//   node deploy/nft/upload-nfts.mjs --pay          (122C: when the free tier won't take it)
//   node deploy/nft/upload-nfts.mjs --rewrite [--pay]  (154F: the chapter files again, with the
//                                                   maturation line - once, before the mainnet build)
//
// What goes up, in three steps (each step's link is saved as it finishes, so a rerun after a
// failure carries on where it stopped):
//   1. The art: one Arweave folder holding the 81 chapter pages (app/public/chapters, as
//      <chapter>.html - the NFT's interactive part) and their stills (deploy/nft/art, as
//      <chapter>.jpg - what wallets show). Its link goes into art-uri.txt.
//   2. The 81 chapter files (<chapter>.json): the chapter's traits, from the page's own data
//      (100B; chapter 75's five from extra-traits.json, 100C), its still and its page. One
//      folder; its link goes into chapters-uri.txt. An NFT's link is that folder + /<chapter>.json.
//   3. The collection file: "Ziran Protocol" with ZIRAN's logo already on Arweave (100D).
//      Its link goes into collection-uri.txt.
//   Then the transmuted set (116I), in two more steps, the same way: the opened pages and
//   their stills (deploy/nft/art-transmuted) into transmuted-art-uri.txt, then the 81
//   transmuted chapter files - the same traits plus "Transmuted: Yes" - into
//   transmuted-uri.txt, the program's third link. If the first three are already up (as
//   they were before 116), only the transmuted set goes.
//
// - Free: every file is under Turbo's 105 KiB free limit, and the script checks the wallet's
//   free allowance first and stops if anything wouldn't be free. Signing spends no SOL.
// - Paid, with --pay (122C): Turbo's free tier is 10 MiB for a key's life and for a network
//   connection's (its docs: "per wallet and subnet"), so the transmuted set found it used up.
//   --pay asks Turbo what the upload costs in credits, shows it with the SOL it takes, and,
//   only if the key's credits fall short and you type yes, buys credits with SOL from the
//   upload key itself (real SOL, on Solana's main network - send a little to its address
//   first; the script says how much). Then it uploads as before, paid from the credits.
// - Signed with an upload-only key (deploy/upload-key.mjs, 101): never the deploying wallet.
// - Once: refuses if chapters-uri.txt and collection-uri.txt both hold links already. The same
//   links serve devnet and mainnet. Commit the .txt files, then build.
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { transmutedChapter } from "./transmuted.mjs";
import { MATURATION_LINE, sealedFile } from "./sealed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const PAGES = path.join(root, "app", "public", "chapters");
const STILLS = path.join(here, "art");
const STAGE = path.join(here, "staging");
const ART_URI = path.join(here, "art-uri.txt");
const CHAPTERS_URI = path.join(here, "chapters-uri.txt");
const COLLECTION_URI = path.join(here, "collection-uri.txt");
const T_STILLS = path.join(here, "art-transmuted");
const T_ART_URI = path.join(here, "transmuted-art-uri.txt");
const T_URI = path.join(here, "transmuted-uri.txt");
const TOKEN_METADATA = path.join(root, "deploy", "token", "metadata.json");
// The sealed set (126I, 143): its stills, their folder's link, and the chapter files' link from
// before it - kept for the record once chapters-uri.txt holds the sealed files' folder.
const S_STILLS = path.join(here, "art-sealed");
const S_ART_URI = path.join(here, "sealed-art-uri.txt");
const ORIGINAL_CHAPTERS_URI = path.join(here, "original-chapters-uri.txt");
const FREE_LIMIT = 105 * 1024;
const GATEWAY = "https://arweave.net";
const SITE = "https://ziranprotocol.org";
const CHAPTERS = 81;
/** Core's longest link (Metaplex Core: 200 bytes), checked for the longest NFT link. */
const MAX_URI = 200;

/** The page's own traits (100B), in this order, with these names. The ordinals-era labels
 *  (collection, inscription number, rarity, creator, total, translation era) are left out. */
const TRAITS = [
  ["title", "Title"],
  ["chinese_title", "Chinese Title"],
  ["theme", "Theme"],
  ["element", "Element"],
  ["season", "Season"],
];
const ATTRIBUTES = [
  ["philosophical_focus", "Philosophical Focus"],
  ["meditation_type", "Meditation Type"],
  ["symbolic_element", "Symbolic Element"],
  ["color_harmony", "Color Harmony"],
  ["temporal_variations", "Temporal Variations"],
];

const dry = process.argv.includes("--dry-run");
const pay = process.argv.includes("--pay");
const sealedRun = process.argv.includes("--sealed");
const rewriteRun = process.argv.includes("--rewrite");
/** The rewrite's record (154F): each set's new link as it goes up, so a rerun carries on. */
const REWRITE = path.join(here, "rewrite-154f.txt");
const LAMPORTS = 1_000_000_000n;
/** Per item, what a signed data item adds to a file's bytes (signature, owner, tags). */
const ITEM_OVERHEAD = 1024;
const stop = (s) => {
  console.error(`\nSTOPPED: ${s}`);
  process.exit(1);
};
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim() : "");

/** A page's built-in data block (the pages were made for an ordinals collection). */
export function pageData(chapter) {
  const html = fs.readFileSync(path.join(PAGES, `tao_chapter_${chapter}.html`), "utf8");
  const m = html.match(/<script type="application\/json" id="ordinal-metadata">([\s\S]*?)<\/script>/);
  if (!m) throw new Error(`chapter ${chapter}'s page has no data block`);
  const d = JSON.parse(m[1]);
  if (d.chapter !== chapter) throw new Error(`chapter ${chapter}'s page says it is chapter ${d.chapter}`);
  return d;
}

/** One chapter's metadata file (82E, 100A-100C). */
export function chapterFile(chapter, art, extra, transmuted = false) {
  const d = pageData(chapter);
  const attrs = { ...(d.attributes ?? {}), ...(extra[chapter] ?? {}) };
  const attributes = [{ trait_type: "Chapter", value: chapter }];
  for (const [k, name] of TRAITS) attributes.push({ trait_type: name, value: d[k] });
  for (const [k, name] of ATTRIBUTES) attributes.push({ trait_type: name, value: attrs[k] });
  if (transmuted) attributes.push({ trait_type: "Transmuted", value: "Yes" });
  for (const a of attributes) {
    if (a.value === undefined || a.value === null || String(a.value).trim() === "") throw new Error(`chapter ${chapter} has no ${a.trait_type}`);
  }
  const image = `${art}/${chapter}.jpg`;
  const page = `${art}/${chapter}.html`;
  return {
    name: `Ziran · Chapter ${chapter}`,
    description: `Chapter ${chapter} of the Tao Te Ching (道德經): ${d.title}. ${d.chinese_title}. Minted by proof of work on Ziran Protocol and mined to reveal the text, one character at a time.${transmuted ? " Transmuted: opened once its chapter was revealed." : ""} ${MATURATION_LINE}`,
    image,
    animation_url: page,
    external_url: SITE,
    attributes,
    properties: {
      files: [
        { uri: image, type: "image/jpeg" },
        { uri: page, type: "text/html" },
      ],
      category: "html",
    },
  };
}

/** The collection's file (82D, 100D): ZIRAN's logo, already on Arweave. */
export function collectionFile() {
  const token = JSON.parse(fs.readFileSync(TOKEN_METADATA, "utf8"));
  if (typeof token.image !== "string" || !token.image.startsWith(`${GATEWAY}/`)) throw new Error("deploy/token/metadata.json has no logo link");
  return {
    name: "Ziran Protocol",
    description: "自然 (ziran) — 'of itself so'. The 81 chapters of the Tao Te Ching, each NFT minted by proof of work and mined to reveal the text, one character at a time.",
    image: token.image,
    external_url: SITE,
    properties: { files: [{ uri: token.image, type: "image/jpeg" }], category: "image" },
  };
}

function writeJson(f, v) {
  const buf = Buffer.from(JSON.stringify(v, null, 2) + "\n");
  fs.writeFileSync(f, buf);
  return buf.length;
}

/** Builds the staging folders and checks them; `links` are the real ones or stand-ins. */
export function stage(art, chaptersLink) {
  fs.rmSync(STAGE, { recursive: true, force: true });
  const artDir = path.join(STAGE, "art");
  const chDir = path.join(STAGE, "chapters");
  fs.mkdirSync(artDir, { recursive: true });
  fs.mkdirSync(chDir, { recursive: true });
  const extra = JSON.parse(fs.readFileSync(path.join(here, "extra-traits.json"), "utf8"));
  const sizes = [];
  for (let c = 1; c <= CHAPTERS; c++) {
    const page = path.join(PAGES, `tao_chapter_${c}.html`);
    const still = path.join(STILLS, `${c}.jpg`);
    if (!fs.existsSync(still)) throw new Error(`no still for chapter ${c} - run deploy/nft/render-stills.mjs`);
    fs.copyFileSync(page, path.join(artDir, `${c}.html`));
    fs.copyFileSync(still, path.join(artDir, `${c}.jpg`));
    sizes.push([`art/${c}.html`, fs.statSync(page).size], [`art/${c}.jpg`, fs.statSync(still).size]);
    sizes.push([`chapters/${c}.json`, writeJson(path.join(chDir, `${c}.json`), chapterFile(c, art, extra))]);
  }
  const collection = path.join(STAGE, "collection.json");
  sizes.push(["collection.json", writeJson(collection, collectionFile())]);
  const over = sizes.filter(([, n]) => n > FREE_LIMIT);
  if (over.length) throw new Error(`over the free ${FREE_LIMIT} bytes: ${over.map(([f, n]) => `${f} (${n})`).join(", ")}`);
  const longest = `${chaptersLink}/${CHAPTERS}.json`;
  if (Buffer.byteLength(longest) > MAX_URI) throw new Error(`an NFT's link would be ${Buffer.byteLength(longest)} bytes, over ${MAX_URI}`);
  return { artDir, chDir, collection, bytes: sizes.reduce((a, [, n]) => a + n, 0), files: sizes.length };
}

/** Stages the transmuted set (116I): the opened pages and their stills, and the 81
 *  transmuted chapter files pointing at them. */
export function stageTransmuted(art, link) {
  const tArt = path.join(STAGE, "transmuted-art");
  const tDir = path.join(STAGE, "transmuted");
  fs.rmSync(tArt, { recursive: true, force: true });
  fs.rmSync(tDir, { recursive: true, force: true });
  fs.mkdirSync(tArt, { recursive: true });
  fs.mkdirSync(tDir, { recursive: true });
  const extra = JSON.parse(fs.readFileSync(path.join(here, "extra-traits.json"), "utf8"));
  const sizes = [];
  for (let c = 1; c <= CHAPTERS; c++) {
    const still = path.join(T_STILLS, `${c}.jpg`);
    if (!fs.existsSync(still)) throw new Error(`no transmuted still for chapter ${c} - run deploy/nft/render-stills.mjs --transmuted`);
    fs.writeFileSync(path.join(tArt, `${c}.html`), transmutedChapter(c));
    fs.copyFileSync(still, path.join(tArt, `${c}.jpg`));
    sizes.push([`transmuted-art/${c}.html`, fs.statSync(path.join(tArt, `${c}.html`)).size], [`transmuted-art/${c}.jpg`, fs.statSync(still).size]);
    sizes.push([`transmuted/${c}.json`, writeJson(path.join(tDir, `${c}.json`), chapterFile(c, art, extra, true))]);
  }
  const over = sizes.filter(([, n]) => n > FREE_LIMIT);
  if (over.length) throw new Error(`over the free ${FREE_LIMIT} bytes: ${over.map(([f, n]) => `${f} (${n})`).join(", ")}`);
  const longest = `${link}/${CHAPTERS}.json`;
  if (Buffer.byteLength(longest) > MAX_URI) throw new Error(`a transmuted NFT's link would be ${Buffer.byteLength(longest)} bytes, over ${MAX_URI}`);
  return { tArt, tDir, bytes: sizes.reduce((a, [, n]) => a + n, 0), files: sizes.length };
}

/** A call to Turbo or Solana, named and tried a few times, so a network hiccup says which. */
async function ask(what, f) {
  for (let i = 1; ; i++) {
    try { return await f(); } catch (e) {
      if (i === 4) stop(`couldn't get ${what} (${String(e?.message ?? e)}) - nothing was spent; try again in a minute`);
      await new Promise((res) => setTimeout(res, 2000 * i));
    }
  }
}

/** Every item an upload of these folders sends, in bytes as Turbo prices them: each file, and
 *  each folder's manifest (about 120 bytes a file). */
export function itemSizes(folders) {
  const out = [];
  for (const f of folders) {
    const files = fs.readdirSync(f);
    for (const n of files) out.push(fs.statSync(path.join(f, n)).size + ITEM_OVERHEAD);
    out.push(files.length * 120 + ITEM_OVERHEAD);
  }
  return out;
}

/** How many lamports of SOL buy enough credits (122C): what's short, a fifth more for the price
 *  moving and the manifests' estimate, and never under 0.001 SOL. */
export function lamportsFor(costWinc, haveWinc, wincPerSol) {
  const want = (costWinc * 6n) / 5n;
  if (haveWinc >= want) return 0n;
  const l = ((want - haveWinc) * LAMPORTS + wincPerSol - 1n) / wincPerSol;
  return l < 1_000_000n ? 1_000_000n : l;
}

const sol = (lamports) => (Number(lamports) / 1e9).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
const usd = (n) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;

/** Credits for the upload (122C): Turbo's price, and a top-up with SOL from the upload key if
 *  the key's credits fall short - shown first, sent only on a typed yes. */
export async function payFor(turbo, sizes, secret, gateway) {
  const { USD } = await import("@ardrive/turbo-sdk");
  const { Connection, Keypair } = await import("@solana/web3.js");
  // The price is asked for the items' total bytes, plus one smallest item's price per item for
  // the per-item part - two requests (122C: one per item, all at once, came back "fetch failed"
  // on the dev's laptop), never less than pricing them one by one.
  const total = sizes.reduce((a, n) => a + n, 0);
  const [bulk] = await ask("the upload's price from Turbo", () => turbo.getUploadCosts({ bytes: [total] }));
  const [one] = await ask("an item's price from Turbo", () => turbo.getUploadCosts({ bytes: [1] }));
  const cost = BigInt(bulk.winc) + BigInt(one.winc) * BigInt(sizes.length);
  const have = BigInt((await ask("the upload key's credits from Turbo", () => turbo.getBalance())).winc ?? "0");
  const perSol = BigInt((await ask("the price of credits in SOL from Turbo", () => turbo.getWincForToken({ tokenAmount: LAMPORTS.toString() }))).winc);
  const perUsd = Number((await ask("the price of credits in dollars from Turbo", () => turbo.getWincForFiat({ amount: USD(10) }))).winc) / 10;
  const asUsd = (winc) => Number(winc) / perUsd;
  console.log(`Turbo's price for the ${sizes.length} items (${total} bytes): ${cost} credits (winc), about ${usd(asUsd(cost))}`);
  console.log(`credits on the upload key now: ${have} (about ${usd(asUsd(have))})`);
  const lamports = lamportsFor(cost, have, perSol);
  if (lamports === 0n) { console.log("enough credits already - uploading"); return; }
  const key = Keypair.fromSecretKey(secret);
  const address = key.publicKey.toBase58();
  const onKey = BigInt(await ask("the upload key's SOL from Solana", () => new Connection(gateway, "confirmed").getBalance(key.publicKey)));
  const fee = 10_000n; // the transfer's own fee, with room
  console.log(`credits to buy: ${sol(lamports)} SOL (about ${usd(asUsd((lamports * perSol) / LAMPORTS))} in credits after Turbo's fees), from the upload key ${address}`);
  console.log(`the upload key holds ${sol(onKey)} SOL on Solana's main network`);
  if (onKey < lamports + fee) stop(`not enough SOL on the upload key - send at least ${sol(lamports + fee - onKey)} SOL (real SOL, Solana's main network) to ${address}, then run this again. Nothing was spent.`);
  const readline = await import("readline/promises");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`\nBuy ${sol(lamports)} SOL of Turbo credits for the upload? Type yes to go ahead: `)).trim();
  rl.close();
  if (answer !== "yes") stop("nothing was spent or uploaded");
  const r = await turbo.topUpWithTokens({ tokenAmount: lamports.toString() });
  console.log(`  sent: ${r.id} (${r.status})`);
  for (let i = 0; i < 36; i++) {
    const now = BigInt((await turbo.getBalance()).winc ?? "0");
    if (now >= cost) { console.log(`  credits now: ${now} - uploading`); return; }
    await new Promise((res) => setTimeout(res, 5000));
  }
  stop(`the SOL was sent (${r.id}) but the credits haven't arrived yet - wait a few minutes and run this again with --pay; it won't buy twice while the credits cover it`);
}

async function uploadFolder(turbo, folder, what) {
  console.log(`uploading ${what} (${fs.readdirSync(folder).length} files)...`);
  const r = await turbo.uploadFolder({
    folderPath: folder,
    maxConcurrentUploads: 4,
    throwOnFailure: true,
    dataItemOpts: { tags: [{ name: "App-Name", value: "Ziran Protocol" }] },
  });
  const charged = r.fileResponses.filter((f) => f.winc && f.winc !== "0");
  if (charged.length) console.log(`  (note: ${charged.length} files were charged)`);
  if (!r.manifestResponse?.id) throw new Error(`${what}: no folder link came back`);
  return `${GATEWAY}/${r.manifestResponse.id}`;
}

/** Stages the sealed set (143): the 81 sealed stills, and the 81 sealed chapter files pointing
 *  at them - no pages. */
export function stageSealed(art, link) {
  const sArt = path.join(STAGE, "sealed-art");
  const sDir = path.join(STAGE, "sealed");
  fs.rmSync(sArt, { recursive: true, force: true });
  fs.rmSync(sDir, { recursive: true, force: true });
  fs.mkdirSync(sArt, { recursive: true });
  fs.mkdirSync(sDir, { recursive: true });
  const sizes = [];
  for (let c = 1; c <= CHAPTERS; c++) {
    const still = path.join(S_STILLS, `${c}.jpg`);
    if (!fs.existsSync(still)) throw new Error(`no sealed still for chapter ${c} - run deploy/nft/render-stills.mjs --sealed`);
    fs.copyFileSync(still, path.join(sArt, `${c}.jpg`));
    sizes.push([`sealed-art/${c}.jpg`, fs.statSync(still).size]);
    sizes.push([`sealed/${c}.json`, writeJson(path.join(sDir, `${c}.json`), sealedFile(c, art, SITE))]);
  }
  const over = sizes.filter(([, n]) => n > FREE_LIMIT);
  if (over.length) throw new Error(`over the free ${FREE_LIMIT} bytes: ${over.map(([f, n]) => `${f} (${n})`).join(", ")}`);
  const longest = `${link}/${CHAPTERS}.json`;
  if (Buffer.byteLength(longest) > MAX_URI) throw new Error(`a sealed NFT's link would be ${Buffer.byteLength(longest)} bytes, over ${MAX_URI}`);
  return { sArt, sDir, bytes: sizes.reduce((a, [, n]) => a + n, 0), files: sizes.length };
}

/** Turbo, signed with the upload key; a stand-in service for testing the script. */
async function turboClient() {
  const { TurboFactory } = await import("@ardrive/turbo-sdk");
  const bs58 = (await import("bs58")).default;
  const { uploadKey } = await import("../upload-key.mjs");
  const { secret } = uploadKey();
  const services = process.env.ZIRAN_TURBO_URL
    ? { uploadServiceConfig: { url: process.env.ZIRAN_TURBO_URL }, paymentServiceConfig: { url: process.env.ZIRAN_TURBO_URL } }
    : {};
  const gateway = process.env.ZIRAN_TURBO_GATEWAY ?? "https://api.mainnet-beta.solana.com";
  return { turbo: TurboFactory.authenticated({ privateKey: bs58.encode(secret), token: "solana", gatewayUrl: gateway, ...services }), secret, gateway };
}

/** The sealed set (126I, 143F): its stills, then its chapter files; chapters-uri.txt then
 *  holds the sealed files' folder - what every NFT minted by the next build links to until
 *  it's transmuted - and the link before it is kept in original-chapters-uri.txt. Run once,
 *  before the fresh deploy's build (143G); a second run carries on where one stopped. */
export async function sealedMain(client = null) {
  const stand = `${GATEWAY}/${"x".repeat(43)}`;
  const chapters = read(CHAPTERS_URI);
  const original = read(ORIGINAL_CHAPTERS_URI);
  if (!dry && original && chapters && chapters !== original) stop("chapters-uri.txt already holds the sealed files' folder - the sealed upload is done once");
  let sArt = read(S_ART_URI);
  const s = stageSealed(sArt || stand, stand);
  console.log(`staged the sealed set: ${s.files} files, ${s.bytes} bytes, each under the free ${FREE_LIMIT}; no pages, and only Chapter and State as traits`);
  if (dry) {
    console.log(`\nDRY RUN: nothing uploaded. Look in ${path.relative(root, STAGE)}/sealed/ (12.json, for one) and sealed-art/.`);
    return;
  }
  // `client`: a stand-in Turbo, for the tests (tests/app-143.ts); the gateway isn't asked then.
  const { turbo, secret, gateway } = client ?? (await turboClient());
  const free = await ask("the free allowance from Turbo", () => turbo.getFreeStatus());
  console.log(`free allowance: ${free.bytesRemaining === null ? "unlimited" : `${free.bytesRemaining} bytes`}`);
  if (pay) await payFor(turbo, itemSizes(sArt ? [s.sDir] : [s.sArt, s.sDir]), secret, gateway);
  else if (free.bytesRemaining !== null && free.bytesRemaining < s.bytes + 64 * 1024) stop("not enough free allowance - nothing was uploaded. To pay for it with a little SOL: node deploy/nft/upload-nfts.mjs --sealed --pay");
  if (sArt) console.log(`the sealed stills are already up - reusing them: ${sArt}`);
  else {
    sArt = await uploadFolder(turbo, s.sArt, "the 81 sealed stills");
    fs.writeFileSync(S_ART_URI, sArt + "\n");
    console.log(`  sealed stills: ${sArt}`);
  }
  const again = stageSealed(sArt, stand); // again, with the stills' real link in every file
  const link = await uploadFolder(turbo, again.sDir, "the 81 sealed chapter files");
  if (!original) fs.writeFileSync(ORIGINAL_CHAPTERS_URI, (chapters || "") + "\n");
  fs.writeFileSync(CHAPTERS_URI, link + "\n");
  console.log(`  sealed chapter files: ${link} (now in chapters-uri.txt; the one before kept in original-chapters-uri.txt)`);
  for (let i = 0; i < 12 && !client; i++) {
    try {
      const r = await fetch(`${link}/12.json`);
      if (r.ok && (await r.json()).attributes?.some((a) => a.trait_type === "State" && a.value === "Sealed")) {
        console.log("  the gateway serves chapter 12's sealed file");
        break;
      }
    } catch {}
    if (i === 11) console.log("  (the gateway doesn't serve them yet - it usually does within minutes; open the links later)");
    else await new Promise((res) => setTimeout(res, 5000));
  }
  console.log(`\nDONE. Commit deploy/nft (chapters-uri.txt, original-chapters-uri.txt, sealed-art-uri.txt), then build for the fresh deploy.`);
}

/** The rewrite (154F): the sealed and the transmuted chapter files again, with the maturation
 *  line in their descriptions - the stills and pages already up are reused, so only 162 small
 *  files go. chapters-uri.txt and transmuted-uri.txt then hold the new folders, which the
 *  mainnet build links every NFT to; the links before are kept in rewrite-154f.txt. Devnet's
 *  NFTs keep their old files. Run once, before the mainnet build; a rerun carries on. */
export async function rewriteMain(client = null) {
  const sArt = read(S_ART_URI), tArt = read(T_ART_URI);
  if (!sArt || !tArt) stop("the sealed and transmuted stills must be up first (sealed-art-uri.txt, transmuted-art-uri.txt)");
  const done = new Map(read(REWRITE).split("\n").filter((l) => /^(sealed|transmuted) /.test(l)).map((l) => l.split(" ")));
  if (done.has("sealed") && done.has("transmuted")) stop("the rewrite is done: both sets' new links are in rewrite-154f.txt");
  const stand = `${GATEWAY}/${"x".repeat(43)}`;
  const s = stageSealed(sArt, stand);
  const t = stageTransmuted(tArt, stand);
  for (const f of [path.join(s.sDir, "12.json"), path.join(t.tDir, "12.json")]) {
    if (!JSON.parse(fs.readFileSync(f, "utf8")).description.endsWith(MATURATION_LINE)) stop(`${f} doesn't end with the maturation line`);
  }
  console.log(`staged the 81 sealed and 81 transmuted chapter files, each ending: "${MATURATION_LINE}"`);
  if (dry) {
    console.log(`\nDRY RUN: nothing uploaded. Look in ${path.relative(root, STAGE)}/sealed/12.json and transmuted/12.json.`);
    return;
  }
  const { turbo, secret, gateway } = client ?? (await turboClient());
  const free = await ask("the free allowance from Turbo", () => turbo.getFreeStatus());
  console.log(`free allowance: ${free.bytesRemaining === null ? "unlimited" : `${free.bytesRemaining} bytes`}`);
  const folders = [...(done.has("sealed") ? [] : [s.sDir]), ...(done.has("transmuted") ? [] : [t.tDir])];
  const bytes = folders.reduce((a, f) => a + fs.readdirSync(f).reduce((b, n) => b + fs.statSync(path.join(f, n)).size, 0), 0);
  if (pay) await payFor(turbo, itemSizes(folders), secret, gateway);
  else if (free.bytesRemaining !== null && free.bytesRemaining < bytes + 64 * 1024) stop("not enough free allowance - nothing was uploaded. To pay for it with a little SOL: node deploy/nft/upload-nfts.mjs --rewrite --pay");
  if (!read(REWRITE)) fs.writeFileSync(REWRITE, `# 154F: the chapter files again, with the maturation line. Before:\n# chapters-uri ${read(CHAPTERS_URI)}\n# transmuted-uri ${read(T_URI)}\n`);
  for (const [name, dir, file] of [["sealed", s.sDir, CHAPTERS_URI], ["transmuted", t.tDir, T_URI]]) {
    if (done.has(name)) { console.log(`the ${name} files are already up: ${done.get(name)}`); continue; }
    const link = await uploadFolder(turbo, dir, `the 81 ${name} chapter files`);
    fs.appendFileSync(REWRITE, `${name} ${link}\n`);
    fs.writeFileSync(file, link + "\n");
    console.log(`  ${name}: ${link} (now in ${path.basename(file)})`);
  }
  console.log(`\nDONE. Commit deploy/nft (chapters-uri.txt, transmuted-uri.txt, rewrite-154f.txt), then build for mainnet.`);
}

async function main() {
  if (rewriteRun) return rewriteMain();
  if (sealedRun) return sealedMain();
  const stand = `${GATEWAY}/${"x".repeat(43)}`; // an Arweave link's length
  let art = read(ART_URI);
  let chapters = read(CHAPTERS_URI);
  const collection = read(COLLECTION_URI);
  let tArt = read(T_ART_URI);
  let tLink = read(T_URI);
  const firstDone = Boolean(chapters && collection);
  if (!dry && firstDone && tLink) stop("chapters-uri.txt, collection-uri.txt and transmuted-uri.txt already hold links - the upload is done once");

  const s = stage(art || stand, chapters || stand);
  console.log(`staged ${s.files} files, ${s.bytes} bytes, each under the free ${FREE_LIMIT}; traits checked for all ${CHAPTERS} chapters`);
  const t = stageTransmuted(tArt || stand, tLink || stand);
  console.log(`staged the transmuted set: ${t.files} files, ${t.bytes} bytes, each under the free ${FREE_LIMIT}`);
  if (dry) {
    console.log(`\nDRY RUN: nothing uploaded. Look in ${path.relative(root, STAGE)}/ (chapters/12.json, for one).`);
    return;
  }

  const { TurboFactory } = await import("@ardrive/turbo-sdk");
  const bs58 = (await import("bs58")).default;
  const { uploadKey } = await import("../upload-key.mjs");
  const { secret } = uploadKey();
  // A stand-in service and chain, for testing the script (ZIRAN_TURBO_URL, ZIRAN_TURBO_GATEWAY).
  const services = process.env.ZIRAN_TURBO_URL
    ? { uploadServiceConfig: { url: process.env.ZIRAN_TURBO_URL }, paymentServiceConfig: { url: process.env.ZIRAN_TURBO_URL } }
    : {};
  const gateway = process.env.ZIRAN_TURBO_GATEWAY ?? "https://api.mainnet-beta.solana.com";
  const turbo = TurboFactory.authenticated({ privateKey: bs58.encode(secret), token: "solana", gatewayUrl: gateway, ...services });

  const free = await ask("the free allowance from Turbo", () => turbo.getFreeStatus());
  console.log(`free allowance: ${free.bytesRemaining === null ? "unlimited" : `${free.bytesRemaining} bytes`}`);
  const need = (firstDone ? 0 : s.bytes) + t.bytes + 64 * 1024;
  if (pay) await payFor(turbo, itemSizes(firstDone ? [t.tArt, t.tDir] : [path.join(STAGE, "art"), path.join(STAGE, "chapters"), t.tArt, t.tDir]), secret, gateway);
  else if (free.bytesRemaining !== null && free.bytesRemaining < need) stop("not enough free allowance - nothing was uploaded. To pay for it with a little SOL: node deploy/nft/upload-nfts.mjs --pay");
  if (firstDone) {
    console.log("the chapter files and the collection file are already up - only the transmuted set goes");
    await uploadTransmuted(turbo, tArt, stand);
    return;
  }

  if (art) console.log(`the art is already up - reusing it: ${art}`);
  else {
    art = await uploadFolder(turbo, s.artDir, "the art: 81 pages and 81 stills");
    fs.writeFileSync(ART_URI, art + "\n");
    console.log(`  art: ${art}`);
  }
  if (chapters) console.log(`the chapter files are already up - reusing them: ${chapters}`);
  else {
    const t = stage(art, stand); // again, with the art's real link in every file
    chapters = await uploadFolder(turbo, t.chDir, "the 81 chapter files");
    fs.writeFileSync(CHAPTERS_URI, chapters + "\n");
    console.log(`  chapters: ${chapters}`);
  }
  const buf = fs.readFileSync(s.collection);
  console.log(`uploading the collection file (${buf.length} bytes)...`);
  const c = await turbo.uploadFile({
    fileStreamFactory: () => fs.createReadStream(s.collection),
    fileSizeFactory: () => buf.length,
    dataItemOpts: { tags: [{ name: "Content-Type", value: "application/json" }, { name: "App-Name", value: "Ziran Protocol" }] },
  });
  const collectionLink = `${GATEWAY}/${c.id}`;
  fs.writeFileSync(COLLECTION_URI, collectionLink + "\n");
  console.log(`  collection: ${collectionLink}`);

  // The gateway can take a little while to serve new uploads.
  for (let i = 0; i < 12; i++) {
    try {
      const r = await fetch(`${chapters}/12.json`);
      if (r.ok && (await r.json()).attributes?.[0]?.value === 12) {
        console.log("  the gateway serves chapter 12's file");
        break;
      }
    } catch {}
    if (i === 11) console.log("  (the gateway doesn't serve them yet - it usually does within minutes; open the links later)");
    else await new Promise((res) => setTimeout(res, 5000));
  }
  await uploadTransmuted(turbo, tArt, stand);
}

/** The transmuted set (116I): its art folder, then its chapter files. */
export async function uploadTransmuted(turbo, tArt, stand) {
  if (tArt) console.log(`the transmuted art is already up - reusing it: ${tArt}`);
  else {
    const t = stageTransmuted(stand, stand);
    tArt = await uploadFolder(turbo, t.tArt, "the transmuted art: 81 opened pages and 81 stills");
    fs.writeFileSync(T_ART_URI, tArt + "\n");
    console.log(`  transmuted art: ${tArt}`);
  }
  const t = stageTransmuted(tArt, stand); // again, with the art's real link in every file
  const link = await uploadFolder(turbo, t.tDir, "the 81 transmuted chapter files");
  fs.writeFileSync(T_URI, link + "\n");
  console.log(`  transmuted: ${link}`);
  for (let i = 0; i < 12; i++) {
    try {
      const r = await fetch(`${link}/12.json`);
      if (r.ok && (await r.json()).attributes?.some((a) => a.trait_type === "Transmuted")) {
        console.log("  the gateway serves chapter 12's transmuted file");
        break;
      }
    } catch {}
    if (i === 11) console.log("  (the gateway doesn't serve them yet - it usually does within minutes; open the links later)");
    else await new Promise((res) => setTimeout(res, 5000));
  }
  console.log(`\nDONE. Commit the .txt files in deploy/nft (transmuted-art-uri.txt and transmuted-uri.txt among them), then build.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    const m = String(e?.message ?? e);
    // Turbo's "pay first" (122C): the free tier didn't take an item.
    stop(/Status 402/.test(m) && !pay ? `${m.slice(0, 200)}...\nTurbo's free tier didn't take it. To pay for it with a little SOL: node deploy/nft/upload-nfts.mjs ${sealedRun ? "--sealed " : rewriteRun ? "--rewrite " : ""}--pay` : m);
  });
}
