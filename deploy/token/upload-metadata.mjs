// Uploads ZIRAN's logo and metadata file to Arweave, once (43B, 43D). Run on the dev's
// laptop, from the repository:
//
//   npm ci --prefix deploy/token
//   node deploy/token/upload-metadata.mjs
//
// - Permanent storage, paid once - and free here: each file is under Turbo's 105 KiB free
//   limit. The script checks the wallet's free allowance first and stops if either file
//   wouldn't be free; the signing wallet holds no upload credit, so nothing can be charged.
// - Signed with the deploying wallet (TAO_DEPLOYER, default ~/tao-keys/devnet-2/deployer.json).
//   Signing only proves who uploaded; it spends no SOL.
// - Writes the metadata file's link to deploy/token/metadata-uri.txt, which tao-mining's
//   build reads (write_token_metadata). Commit it, build, upgrade, then write the metadata.
// - One time: refuses if metadata-uri.txt already holds a link. The same link serves devnet
//   and mainnet - the token's name, ticker, description and logo are the same on both.

import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import bs58 from "bs58";
import { TurboFactory } from "@ardrive/turbo-sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
const URI_FILE = path.join(here, "metadata-uri.txt");
const LOGO = path.join(here, "ziran-512.jpg");
const FREE_LIMIT = 105 * 1024;
const GATEWAY = "https://arweave.net";

/** What wallets read (43D, dev 2026-10-15). Name and ticker also live in tao-mining. */
export const METADATA = {
  name: "Tao Protocol",
  symbol: "ZIRAN",
  description:
    "自然 (ziran) — 'of itself so'. ZIRAN is mined by revealing the Tao Te Ching, one character at a time, through the ordinary transactions of blessed wallets.",
};

const stop = (s) => {
  console.error(`\nSTOPPED: ${s}`);
  process.exit(1);
};

async function main() {
  if (fs.readFileSync(URI_FILE, "utf8").trim()) stop(`${URI_FILE} already holds a link - the upload is done once`);
  const keyFile = process.env.TAO_DEPLOYER ?? path.join(os.homedir(), "tao-keys", "devnet-2", "deployer.json");
  if (!fs.existsSync(keyFile)) stop(`no key file at ${keyFile}`);
  const secret = Uint8Array.from(JSON.parse(fs.readFileSync(keyFile, "utf8")));
  const turbo = TurboFactory.authenticated({ privateKey: bs58.encode(secret), token: "solana" });

  const logoBytes = fs.statSync(LOGO).size;
  if (logoBytes > FREE_LIMIT) stop(`the logo is ${logoBytes} bytes, over the free ${FREE_LIMIT}`);
  const free = await turbo.getFreeStatus();
  console.log(`free allowance: ${free.bytesRemaining === null ? "unlimited" : `${free.bytesRemaining} bytes`}`);
  if (free.bytesRemaining !== null && free.bytesRemaining < logoBytes + 4096) stop("not enough free allowance for both files - nothing was uploaded");

  console.log(`uploading the logo (${logoBytes} bytes)...`);
  const logo = await turbo.uploadFile({
    fileStreamFactory: () => fs.createReadStream(LOGO),
    fileSizeFactory: () => logoBytes,
    dataItemOpts: { tags: [{ name: "Content-Type", value: "image/jpeg" }, { name: "App-Name", value: "Tao Protocol" }] },
  });
  if (logo.winc && logo.winc !== "0") console.log(`  (note: charged ${logo.winc} winc)`);
  const image = `${GATEWAY}/${logo.id}`;
  console.log(`  logo: ${image}`);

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
    dataItemOpts: { tags: [{ name: "Content-Type", value: "application/json" }, { name: "App-Name", value: "Tao Protocol" }] },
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
