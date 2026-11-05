// The key the Arweave uploads are signed with (101, from the dependency audit): its own
// key, made here the first time, never the deploying wallet. Signing an upload only proves
// who uploaded - it spends nothing and has no power on Solana - and the upload kits carry
// advisories in packages they bring along, so the project's most valuable key stays out of
// them. ZIRAN_UPLOAD_KEY names another key file; the default is ~/ziran-keys/arweave-upload.json.
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

export function uploadKey() {
  const file = process.env.ZIRAN_UPLOAD_KEY ?? path.join(os.homedir(), "ziran-keys", "arweave-upload.json");
  if (!fs.existsSync(file)) {
    // A Solana key file: the 32-byte seed, then the 32-byte public key.
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
    const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
    const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify([...seed, ...pub]), { mode: 0o600 });
    console.log(`made an upload-only key at ${file}`);
  }
  const secret = Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")));
  if (secret.length !== 64) throw new Error(`${file} isn't a Solana key file`);
  return { file, secret };
}
