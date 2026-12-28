// How it works (108H): every link into the page - its own jump links and the "How this
// works" links on other pages - names a section that exists.
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";

const SRC = path.join(process.cwd(), "app", "src");
const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));

describe("How it works: its links (108H)", () => {
  const how = fs.readFileSync(path.join(SRC, "pages", "How.tsx"), "utf8");
  const ids = [...how.slice(how.indexOf("export const SECTIONS"), how.indexOf("] as const")).matchAll(/id: "(\w+)"/g)].map((m) => m[1]);

  it("has its fourteen sections, each drawn once", () => {
    assert.equal(ids.length, 14); // 151: Official links; 177: Start here, first
    assert.equal(ids[0], "start");
    assert.equal(new Set(ids).size, 14);
    for (const id of ids) assert.equal(how.split(`<Part id="${id}">`).length - 1, 1, `section ${id} drawn once`);
  });

  it("is in the menu", () => {
    assert.match(fs.readFileSync(path.join(SRC, "App.tsx"), "utf8"), /route: "how", label: "How it works"/);
  });

  it("every #/how/<section> link on the site names a real section", () => {
    const links: string[] = [];
    for (const f of files(SRC)) {
      for (const m of fs.readFileSync(f, "utf8").matchAll(/#\/how\/(\w+)/g)) links.push(`${path.relative(SRC, f)}: ${m[1]}`);
    }
    const others = links.filter((l) => !l.startsWith("pages/How.tsx"));
    assert.includeMembers(others.map((l) => l.split(": ")[0]).sort(), ["pages/Keep.tsx", "pages/Mine.tsx", "pages/Mint.tsx"]);
    for (const l of links) assert.include(ids, l.split(": ")[1], l);
  });

  it("links the documents, now the repository is public (108F, 174)", () => {
    assert.include(how, "The full documents: {DOC_LINKS.map(");
    assert.notInclude(how, "DOCS_PUBLIC");
  });
});

describe("How it works: the practice chain's clock in words (108D)", () => {
  it("reads as words", async () => {
    // How.tsx imports the site's React modules; only this plain function is needed here.
    const src = fs.readFileSync(path.join(SRC, "pages", "How.tsx"), "utf8");
    const body = /export function inWords[\s\S]*?\n}\n/.exec(src)![0].replace(/export /, "").replace(/\(secs: number\): string/, "(secs)");
    // eslint-disable-next-line no-new-func
    const inWords = Function(`${body}; return inWords;`)() as (s: number) => string;
    assert.equal(inWords(60), "1 minute");
    assert.equal(inWords(10), "10 seconds");
    assert.equal(inWords(360), "6 minutes");
    assert.equal(inWords(10800), "3 hours");
  });
});
