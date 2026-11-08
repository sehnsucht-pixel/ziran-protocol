// A chapter page as a transmuted NFT shows it (116H): opened - every Chinese character
// shown from the start, no click - with nothing left to click. The "Click 道" hint and
// the teachings' pop-ups are hidden and every click is stopped before the page sees it.
// The floating characters, the backdrop, the glow and the page's date-driven colours stay.
// The page itself is not otherwise changed, so each chapter keeps its own look.
//
//   import { transmutedPage } from "./transmuted.mjs"
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PAGES = path.join(here, "..", "..", "app", "public", "chapters");

const STYLE = `<style id="ziran-transmuted">
  .modal-overlay, #subtleHint, .subtle-hint { display: none !important; }
  * { cursor: default !important; }
</style>`;

const SCRIPT = `<script id="ziran-transmuted-script">
  // Transmuted (116H): opened, and nothing to click.
  window.addEventListener("click", (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, true);
  try { revealed = true; } catch (e) {}
  document.getElementById("daoSymbol")?.classList.add("activated");
</script>`;

/** The transmuted page made from a chapter page's HTML. */
export function transmutedPage(html) {
  const chars = (html.match(/class="chinese-char"/g) ?? []).length;
  if (!chars) throw new Error("the page has no Chinese characters to show");
  if (!html.includes("</head>") || !html.includes("</body>")) throw new Error("the page has no head or body end");
  return html
    .replaceAll('class="chinese-char"', 'class="chinese-char revealed"')
    .replace("</head>", `${STYLE}\n</head>`)
    .replace(/<\/body>(?![\s\S]*<\/body>)/, `${SCRIPT}\n</body>`);
}

/** Chapter `c`'s transmuted page. */
export function transmutedChapter(c) {
  return transmutedPage(fs.readFileSync(path.join(PAGES, `tao_chapter_${c}.html`), "utf8"));
}
