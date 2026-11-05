// The rename to Ziran Protocol (54A-54I; dev, 2026-10-23): nothing that names the protocol
// or its token says "tao" any more, and what names the Tao itself is untouched. No chain.

import { assert } from "chai";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";

const ROOT = process.cwd(); // the tests run from the repository
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT }).toString().split("\0").filter(Boolean);
/** Kept as written (54G, 54D): the decision log, the text's own data, the chapter pages,
 *  and the devnet records of the deploys before the rename. */
const KEPT = (p: string) => p === "ARCHITECTURE.md" || p === "data/chapters.json" || p.startsWith("app/public/chapters/") || p.startsWith("deploy/devnet/retired-") || p === "tests/rename.ts"
  // The tower's one-time move from the old setup names the old one throughout (54E).
  || p === "deploy/migrate-devnet-site.sh";
/** What may say "tao": the Tao itself, the chapter pages' file names, and a line that names
 *  the old setup on purpose (the tower's practice chain stays on it; the old devnet record;
 *  .gitignore's rule for an old operator kit unpacked in the repo). */
const ALLOWED = /Tao Te Ching|Taois[mt]|tao_chapter|\bTao\b(?! [Pp]rotocol)|integrity"|sha512-|\bold\b|pre-rename|\/opt\/tao|^\/tao-operator/;

describe("the rename to Ziran Protocol (54A-54I)", () => {
  it("no file or folder is named for the old name (the chapter pages aside)", () => {
    const bad = tracked.filter((p) => !KEPT(p) && /(^|[\/_.-])tao([\/_.-]|$)|TAO-|Tao[A-Z]/.test(p));
    assert.deepEqual(bad, []);
  });

  it("no line names the protocol or the token as tao, outside what is kept", () => {
    const bad: string[] = [];
    for (const p of tracked) {
      if (KEPT(p)) continue;
      const file = path.join(ROOT, p);
      if (!fs.existsSync(file)) continue;
      const buf = fs.readFileSync(file);
      if (buf.subarray(0, 8000).includes(0)) continue; // images
      buf.toString("utf8").split("\n").forEach((line, i) => {
        if (/tao/i.test(line) && !ALLOWED.test(line)) bad.push(`${p}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    assert.deepEqual(bad, []);
  });

  it("the Tao itself is still there: the text, the chapter pages, the token's description", () => {
    assert.isTrue(fs.existsSync(path.join(ROOT, "app/public/chapters/tao_chapter_1.html")));
    // The description lives in metadata.json since 100E; the names in the program since 101A.
    assert.include(fs.readFileSync(path.join(ROOT, "deploy/token/metadata.json"), "utf8"), "revealing the Tao Te Ching");
    assert.include(fs.readFileSync(path.join(ROOT, "programs/ziran/src/links.rs"), "utf8"), 'TOKEN_NAME: &str = "Ziran Protocol"');
  });
});
