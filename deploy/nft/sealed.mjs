// The sealed NFT (126I, 143A-143C): what an NFT shows until its holder transmutes it - one
// still per chapter, the site's own card made square: the chapter in Chinese and as "CH 42",
// a "?" in the ring, four dots for the characters not shown, and "SEALED". No page, and no
// trait or word that gives away the chapter's text. The mint number isn't on the still (one
// still serves every NFT of the chapter); it's in the NFT's name on chain.

const NUM = "零一二三四五六七八九";
/** 1-81 in Chinese numerals, as the site writes them (app/src/format.ts chineseNumber). */
export function chineseNumber(n) {
  if (n < 10) return NUM[n];
  const t = Math.floor(n / 10), o = n % 10;
  return (t === 1 ? "" : NUM[t]) + "十" + (o === 0 ? "" : NUM[o]);
}

/** The sealed still's page, 1000x1000: the site's NFT card (app/src/pages/NftCard.tsx), its
 *  colours and proportions, made square. */
export function sealedCard(chapter) {
  const serif = "'Noto Serif TC', 'Noto Serif CJK TC', 'Noto Serif CJK SC', serif";
  const mono = "'Geist Mono', 'DejaVu Sans Mono', monospace";
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#05070A">
<svg width="1000" height="1000" viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg">
<defs><radialGradient id="g" cx="50%" cy="46%" r="62%"><stop offset="0" stop-color="#0F2430"/><stop offset="1" stop-color="#05070A"/></radialGradient></defs>
<rect width="200" height="200" fill="url(#g)"/>
<text x="100" y="30" text-anchor="middle" fill="#A3B4C2" font-size="14" font-family="${serif}">第${chineseNumber(chapter)}章</text>
<circle cx="100" cy="100" r="52" fill="none" stroke="#7FE3FF" stroke-width="1.3" opacity=".85"/>
<circle cx="100" cy="100" r="46" fill="none" stroke="#7FE3FF" stroke-width=".6" opacity=".45"/>
<text x="100" y="118" text-anchor="middle" fill="#E6F3F9" font-size="50" font-family="${serif}">?</text>
<text x="100" y="172" text-anchor="middle" fill="#72879A" font-size="12" letter-spacing="4" font-family="${serif}">····</text>
<text x="14" y="190" fill="#72879A" font-size="9" font-family="${mono}">CH ${String(chapter).padStart(2, "0")}</text>
<text x="186" y="190" text-anchor="end" fill="#7FE3FF" font-size="9" letter-spacing="1" font-family="${mono}">SEALED</text>
</svg></body></html>`;
}

/** What every NFT's description ends with (154F): maturation starts again with each new holder,
 *  and the chain can't tell a sale from a move to the same person's other wallet. Marketplaces
 *  and wallets show the description, so a buyer reads it before buying. */
export const MATURATION_LINE = "Its pay starts at 50% maturation with each new holder - even the same person's other wallet - and rises to 100% over 70 days.";

/** A sealed chapter's metadata file (143B, 143C): the still only - no `animation_url` - and
 *  only what doesn't give the chapter away. `art`: the sealed stills' folder link. */
export function sealedFile(chapter, art, site) {
  const image = `${art}/${chapter}.jpg`;
  return {
    name: `Ziran · Chapter ${chapter}`,
    description: `Chapter ${chapter} of the Tao Te Ching (道德經), sealed. Minted by proof of work on Ziran Protocol, where the text is revealed one character at a time by mining. It opens when its holder transmutes it, once its chapter has been revealed. ${MATURATION_LINE}`,
    image,
    external_url: site,
    attributes: [
      { trait_type: "Chapter", value: chapter },
      { trait_type: "State", value: "Sealed" },
    ],
    properties: { files: [{ uri: image, type: "image/jpeg" }], category: "image" },
  };
}
