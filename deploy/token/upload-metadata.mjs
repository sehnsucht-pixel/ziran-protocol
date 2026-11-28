// Uploads ZIRAN's logo and metadata file to Arweave, once (43B, 43D). Run on the dev's
// laptop, from the repository:
//
//   npm ci --prefix deploy/token
//   node deploy/token/upload-metadata.mjs
//   node deploy/token/upload-metadata.mjs --replace   (100E: a new file over the old link, once)
//   node deploy/token/upload-metadata.mjs --replace --pay   (154A: when the free tier won't take it)
//
// - Permanent storage, paid once - and free here: each file is under Turbo's 105 KiB free
//   limit. The script checks the wallet's free allowance first and stops if either file
//   wouldn't be free; the signing wallet holds no upload credit, so nothing can be charged.
// - Signed with an upload-only key (deploy/upload-key.mjs, 101): never the deploying wallet.
//   Signing only proves who uploaded; it spends no SOL.
// - Writes the metadata file's link to deploy/token/metadata-uri.txt, which the program's
//   build reads (write_token_metadata). Commit it, build, upgrade, then write the metadata.
// - 100E (dev, 2026-11-04): the description is read from metadata.json, so the file there is
//   what goes up. `--replace` uploads it even though metadata-uri.txt holds a link, and swaps
//   in the new link - for the proof-of-work description (82B), before the devnet build.
// - One time: refuses if metadata-uri.txt already holds a link (unless --replace). The same link serves devnet
//   and mainnet - the token's name, ticker, description and logo are the same on both.
// - 154A (dev, 2026-11-28): the site's address goes with it - `external_url` and
//   `extensions.website` from metadata.json, which wallets and explorers show as the token's
//   website. Uploaded with --replace before the mainnet build. --pay buys the few bytes' credits
//   with the upload key's SOL if the free tier is used up (the NFT uploader's payFor, 122C).
// - 54H (dev, 2026-10-23, the rename to Ziran Protocol): the logo already on Arweave is
//   reused - its link is read from metadata.json - and only the new metadata file is
//   uploaded. Without a logo link there, the logo is uploaded too, as the first time.

import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import bs58 from "bs58";
import { TurboFactory } from "@ardrive/turbo-sdk";
import { uploadKey } from "../upload-key.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const URI_FILE = path.join(here, "metadata-uri.txt");
const LOGO = path.join(here, "ziran-512.jpg");
const FREE_LIMIT = 105 * 1024;
const GATEWAY = "https://arweave.net";

/** What wallets read (43D, dev 2026-10-15). Name and ticker also live in the program
 *  (programs/ziran/src/links.rs); the description comes from metadata.json (100E). */
const saved = JSON.parse(fs.readFileSync(path.join(here, "metadata.json"), "utf8"));
export const METADATA = {
  name: "Ziran Protocol",
  symbol: "ZIRAN",
  description: saved.description,
  // 154A: the site, where wallets and explorers look for it.
  ...(saved.external_url ? { external_url: saved.external_url } : {}),
  ...(saved.extensions ? { extensions: saved.extensions } : {}),
};
const replace = process.argv.includes("--replace");
const pay = process.argv.includes("--pay");

const stop = (s) => {
  console.error(`\nSTOPPED: ${s}`);
  process.exit(1);
};

async function main() {
  if (typeof METADATA.description !== "string" || !METADATA.description.trim()) stop("metadata.json has no description");
  const old = fs.readFileSync(URI_FILE, "utf8").trim();
  if (old && !replace) stop(`${URI_FILE} already holds a link - the upload is done once (--replace uploads metadata.json's version over it)`);
  if (old) console.log(`replacing ${old}\nwith metadata.json's version:\n  "${METADATA.description}"`);
  const { secret } = uploadKey();
  const turbo = TurboFactory.authenticated({ privateKey: bs58.encode(secret), token: "solana" });

  // 54H: the logo already uploaded, if metadata.json names one.
  let image = null;
  try {
    const was = JSON.parse(fs.readFileSync(path.join(here, "metadata.json"), "utf8")).image;
    if (typeof was === "string" && was.startsWith(`${GATEWAY}/`)) image = was;
  } catch {}
  const logoBytes = image ? 0 : fs.statSync(LOGO).size;
  if (logoBytes > FREE_LIMIT) stop(`the logo is ${logoBytes} bytes, over the free ${FREE_LIMIT}`);
  const free = await turbo.getFreeStatus();
  console.log(`free allowance: ${free.bytesRemaining === null ? "unlimited" : `${free.bytesRemaining} bytes`}`);
  if (free.bytesRemaining !== null && free.bytesRemaining < logoBytes + 4096) {
    if (!pay) stop("not enough free allowance - nothing was uploaded. To pay for it with a little SOL: node deploy/token/upload-metadata.mjs --replace --pay");
    const { payFor } = await import("../nft/upload-nfts.mjs");
    await payFor(turbo, [logoBytes + 1024, 4096 + 1024], secret, "https://api.mainnet-beta.solana.com");
  }

  if (image) {
    console.log(`the logo is already on Arweave - reusing it: ${image}`);
  } else {
    console.log(`uploading the logo (${logoBytes} bytes)...`);
    const logo = await turbo.uploadFile({
      fileStreamFactory: () => fs.createReadStream(LOGO),
      fileSizeFactory: () => logoBytes,
      dataItemOpts: { tags: [{ name: "Content-Type", value: "image/jpeg" }, { name: "App-Name", value: "Ziran Protocol" }] },
    });
    if (logo.winc && logo.winc !== "0") console.log(`  (note: charged ${logo.winc} winc)`);
    image = `${GATEWAY}/${logo.id}`;
    console.log(`  logo: ${image}`);
  }

  const json = Buffer.from(
    JSON.stringify(
      { ...METADATA, image, properties: { files: [{ uri: image, type: "image/jpeg" }], category: "image" } },
      null,
      2
    ) + "\n"
  );
  if (json.length > FREE_LIMIT) stop("the metadata file is over the free limit");
  console.log(`uploading the metadata file (${json.length} bytes)...`);
  const meta = await turbo.uploadFile({
    fileStreamFactory: () => fs.createReadStream(writeTemp(json)),
    fileSizeFactory: () => json.length,
    dataItemOpts: { tags: [{ name: "Content-Type", value: "application/json" }, { name: "App-Name", value: "Ziran Protocol" }] },
  });
  if (meta.winc && meta.winc !== "0") console.log(`  (note: charged ${meta.winc} winc)`);
  const uri = `${GATEWAY}/${meta.id}`;

  fs.writeFileSync(path.join(here, "metadata.json"), json);
  fs.writeFileSync(URI_FILE, uri + "\n");
  console.log(`  metadata: ${uri}`);

  // The gateway can take a little while to serve a new upload.
  for (let i = 0; i < 12; i++) {
    try {
      const r = await fetch(uri);
      if (r.ok && (await r.json()).symbol === "ZIRAN") {
        console.log("  the gateway serves it");
        break;
      }
    } catch {}
    if (i === 11) console.log("  (the gateway doesn't serve it yet - it usually does within minutes; open the link later)");
    else await new Promise((res) => setTimeout(res, 5000));
  }
  console.log(`\nDONE. Written to deploy/token/metadata-uri.txt and deploy/token/metadata.json - commit them, then build.`);
}

function writeTemp(buf) {
  const f = path.join(os.tmpdir(), `ziran-metadata-${process.pid}.json`);
  fs.writeFileSync(f, buf);
  return f;
}

main().catch((e) => stop(String(e?.message ?? e)));
