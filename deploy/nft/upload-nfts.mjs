// Uploads the NFTs' files to Arweave, once (100A-100G), and writes the two links the
// program is built with: deploy/nft/chapters-uri.txt and deploy/nft/collection-uri.txt.
// Run on the dev's laptop, from the repository:
//
//   npm ci --prefix deploy/nft
//   node deploy/nft/upload-nfts.mjs --dry-run      (builds and checks everything, uploads nothing)
//   node deploy/nft/upload-nfts.mjs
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
// - Signed with an upload-only key (deploy/upload-key.mjs, 101): never the deploying wallet.
// - Once: refuses if chapters-uri.txt and collection-uri.txt both hold links already. The same
//   links serve devnet and mainnet. Commit the .txt files, then build.
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { transmutedChapter } from "./transmuted.mjs";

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
    description: `Chapter ${chapter} of the Tao Te Ching (道德經): ${d.title}. ${d.chinese_title}. Minted by proof of work on Ziran Protocol and mined to reveal the text, one character at a time.${transmuted ? " Transmuted: opened once its chapter was revealed." : ""}`,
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

async function main() {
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
  const services = process.env.ZIRAN_TURBO_URL // a stand-in service, for testing the script
    ? { uploadServiceConfig: { url: process.env.ZIRAN_TURBO_URL }, paymentServiceConfig: { url: process.env.ZIRAN_TURBO_URL } }
    : {};
  const turbo = TurboFactory.authenticated({ privateKey: bs58.encode(secret), token: "solana", ...services });

  const free = await turbo.getFreeStatus();
  console.log(`free allowance: ${free.bytesRemaining === null ? "unlimited" : `${free.bytesRemaining} bytes`}`);
  const need = (firstDone ? 0 : s.bytes) + t.bytes + 64 * 1024;
  if (free.bytesRemaining !== null && free.bytesRemaining < need) stop("not enough free allowance - nothing was uploaded");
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
  main().catch((e) => stop(String(e?.message ?? e)));
}
