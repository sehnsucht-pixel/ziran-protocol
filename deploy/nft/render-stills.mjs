// The NFTs' still images (100A): each chapter page (app/public/chapters) rendered in a browser
// as a 1000x1000 JPG, the page scaled down to fit when it's taller than the square. Under
// Turbo's free 105 KiB each, so the upload stays free. Wallets show the still; the page is
// the NFT's interactive part (animation_url).
//
//   node deploy/nft/render-stills.mjs [chapter ...]
//   node deploy/nft/render-stills.mjs --transmuted [chapter ...]   (116H: the opened pages,
//                                                   written to deploy/nft/art-transmuted)
//   node deploy/nft/render-stills.mjs --sealed [chapter ...]       (143A: the sealed card,
//                                                   written to deploy/nft/art-sealed)
//
// Needs Playwright with Chromium (PLAYWRIGHT_MODULE names where it's installed, if not in
// reach). Writes deploy/nft/art/<chapter>.jpg - committed, so the stills are reviewed before
// they're uploaded.
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import os from "os";
import { fileURLToPath, pathToFileURL } from "url";
import { transmutedChapter } from "./transmuted.mjs";
import { sealedCard } from "./sealed.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pages = path.join(here, "..", "..", "app", "public", "chapters");
const transmuted = process.argv.includes("--transmuted");
const sealed = process.argv.includes("--sealed");
const out = process.env.ZIRAN_STILL_OUT ?? path.join(here, transmuted ? "art-transmuted" : sealed ? "art-sealed" : "art");
// The transmuted pages are made from the chapter pages as they're rendered; nothing is kept
// but the stills.
const made = transmuted ? fs.mkdtempSync(path.join(os.tmpdir(), "ziran-transmuted-")) : null;
const SIZE = 1000;
const FREE_LIMIT = 105 * 1024;
// The JPG quality to start from (85; lower only steps down further for a still over the free
// limit). ZIRAN_STILL_QUALITY sets it for a whole set, so the set fits the upload key's free
// allowance (121J); ZIRAN_STILL_OUT writes the stills elsewhere, to compare.
const QUALITY = Number(process.env.ZIRAN_STILL_QUALITY ?? 85);
const require = createRequire(process.env.PLAYWRIGHT_MODULE ?? import.meta.url);
const { chromium } = require("playwright");

const chapters = process.argv.slice(2).filter((a) => !a.startsWith("--")).map(Number);
const list = chapters.length ? chapters : Array.from({ length: 81 }, (_, i) => i + 1);
fs.mkdirSync(out, { recursive: true });
// ZIRAN_CHROME: a Chrome or Chromium already installed, instead of Playwright's own.
const browser = await chromium.launch(process.env.ZIRAN_CHROME ? { executablePath: process.env.ZIRAN_CHROME } : {});
const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
for (const c of list) {
  let file = path.join(pages, `tao_chapter_${c}.html`);
  if (made) {
    file = path.join(made, `${c}.html`);
    fs.writeFileSync(file, transmutedChapter(c));
  }
  if (sealed) {
    // The sealed card (143A): drawn, not a chapter page.
    await page.setContent(sealedCard(c));
    await page.waitForTimeout(300);
    let q = QUALITY, buf;
    do { buf = await page.screenshot({ type: "jpeg", quality: q }); q -= 5; } while (buf.length > FREE_LIMIT - 2048 && q >= 40);
    fs.writeFileSync(path.join(out, `${c}.jpg`), buf);
    console.log(`chapter ${c}: ${buf.length} bytes (sealed)`);
    continue;
  }
  await page.goto(pathToFileURL(file).href);
  await page.waitForTimeout(4000); // the pages fade in
  await page.evaluate((size) => {
    const h = document.documentElement.scrollHeight;
    if (h > size) document.documentElement.style.zoom = String(size / h);
  }, SIZE);
  await page.waitForTimeout(500);
  let q = QUALITY, buf;
  do {
    buf = await page.screenshot({ type: "jpeg", quality: q });
    q -= 5;
  } while (buf.length > FREE_LIMIT - 2048 && q >= 40);
  if (buf.length > FREE_LIMIT - 2048) throw new Error(`chapter ${c}'s still is over the free limit even at low quality`);
  fs.writeFileSync(path.join(out, `${c}.jpg`), buf);
  console.log(`chapter ${c}: ${buf.length} bytes (quality ${q + 5})`);
}
await browser.close();
if (made) fs.rmSync(made, { recursive: true, force: true });
