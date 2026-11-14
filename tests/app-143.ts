// 143 (126I): the sealed NFT - its still, its chapter file, and the upload that puts them up and
// points chapters-uri.txt at them. The upload runs here against a stand-in Turbo, in a copy of
// deploy/nft, so the real link files are never touched.
import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { chineseNumber as siteNumber } from "../app/src/format";

const NFT = path.resolve("deploy/nft");
const FREE_LIMIT = 105 * 1024;
// A real import() of an .mjs file (TypeScript would turn a plain one into require()).
const importer = new Function("u", "return import(u)") as (u: string) => Promise<any>;
const load = (f: string) => importer(pathToFileURL(f).href);
/** A JPEG's width and height, from its frame header. */
function jpegSize(b: Buffer): { w: number; h: number } {
  let i = 2;
  while (i < b.length) {
    const marker = b[i + 1], len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  throw new Error("no frame header");
}

describe("the sealed still (143A)", () => {
  it("chapters in Chinese numerals as the site writes them", async () => {
    const { chineseNumber } = await load(path.join(NFT, "sealed.mjs"));
    for (let c = 1; c <= 81; c++) assert.equal(chineseNumber(c), siteNumber(c), `chapter ${c}`);
  });
  it("the card: the chapter, a ?, SEALED - nothing of the text", async () => {
    const { sealedCard } = await load(path.join(NFT, "sealed.mjs"));
    const html: string = sealedCard(42);
    assert.include(html, "第四十二章");
    assert.include(html, "CH 42");
    assert.include(html, ">?<");
    assert.include(html, "SEALED");
    // No Chinese in it but the chapter's number and 第...章.
    const han = [...html].filter((ch) => /\p{Script=Han}/u.test(ch)).join("");
    assert.equal(han, "第四十二章");
  });
  it("81 stills, square 1000x1000 JPEGs, each under the free upload size", () => {
    for (let c = 1; c <= 81; c++) {
      const b = fs.readFileSync(path.join(NFT, "art-sealed", `${c}.jpg`));
      assert.isBelow(b.length, FREE_LIMIT, `chapter ${c}`);
      assert.deepEqual(jpegSize(b), { w: 1000, h: 1000 }, `chapter ${c}`);
    }
  });
});

describe("the sealed chapter file (143B, 143C)", () => {
  it("the still only - no page - and only Chapter and State; nothing of the chapter's titles or theme", async () => {
    const { sealedFile } = await load(path.join(NFT, "sealed.mjs"));
    const { pageData } = await load(path.join(NFT, "upload-nfts.mjs"));
    for (let c = 1; c <= 81; c++) {
      const f = sealedFile(c, "https://arweave.net/S", "https://ziranprotocol.org");
      assert.notProperty(f, "animation_url");
      assert.equal(f.image, `https://arweave.net/S/${c}.jpg`);
      assert.deepEqual(f.attributes, [{ trait_type: "Chapter", value: c }, { trait_type: "State", value: "Sealed" }]);
      assert.deepEqual(f.properties.files, [{ uri: f.image, type: "image/jpeg" }]);
      const d = pageData(c);
      const all = JSON.stringify(f);
      for (const k of ["title", "chinese_title", "theme"]) assert.notInclude(all, d[k], `chapter ${c}'s ${k}`);
      assert.include(f.description, "sealed");
      assert.include(f.description, "transmutes");
    }
  });
});

describe("the sealed upload (143F)", function () {
  let dir = "";
  let ids = 0;
  const uploaded: string[][] = [];
  const turbo = {
    getFreeStatus: async () => ({ bytesRemaining: null }),
    uploadFolder: async ({ folderPath }: { folderPath: string }) => {
      uploaded.push(fs.readdirSync(folderPath).sort());
      return { fileResponses: [], manifestResponse: { id: `stand-in-${++ids}` } };
    },
  };
  before(() => {
    // A copy of deploy/nft (and what it reads), so the real link files stay as they are.
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ziran-143-"));
    const nft = path.join(dir, "deploy", "nft");
    fs.mkdirSync(nft, { recursive: true });
    for (const f of fs.readdirSync(NFT)) {
      if (["node_modules", "staging", "art", "art-transmuted"].includes(f)) continue;
      fs.cpSync(path.join(NFT, f), path.join(nft, f), { recursive: true });
    }
    fs.writeFileSync(path.join(nft, "chapters-uri.txt"), "https://arweave.net/ORIGINAL\n");
    fs.rmSync(path.join(nft, "sealed-art-uri.txt"), { force: true });
    fs.rmSync(path.join(nft, "original-chapters-uri.txt"), { force: true });
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("puts up the stills, then the files pointing at them; chapters-uri.txt then holds the sealed folder, the one before kept", async () => {
    const nft = path.join(dir, "deploy", "nft");
    const { sealedMain } = await load(path.join(nft, "upload-nfts.mjs"));
    const log = console.log;
    console.log = () => {};
    try { await sealedMain({ turbo, secret: new Uint8Array(64), gateway: "" }); } finally { console.log = log; }
    assert.lengthOf(uploaded, 2);
    assert.lengthOf(uploaded[0], 81, "the stills");
    assert.isTrue(uploaded[0].every((f) => f.endsWith(".jpg")));
    assert.lengthOf(uploaded[1], 81, "the chapter files");
    assert.isTrue(uploaded[1].every((f) => f.endsWith(".json")));
    const read = (f: string) => fs.readFileSync(path.join(nft, f), "utf8").trim();
    assert.equal(read("sealed-art-uri.txt"), "https://arweave.net/stand-in-1");
    assert.equal(read("chapters-uri.txt"), "https://arweave.net/stand-in-2");
    assert.equal(read("original-chapters-uri.txt"), "https://arweave.net/ORIGINAL");
    // The files went up with the stills' real link in them.
    const twelve = JSON.parse(fs.readFileSync(path.join(nft, "staging", "sealed", "12.json"), "utf8"));
    assert.equal(twelve.image, "https://arweave.net/stand-in-1/12.jpg");
  });
});
