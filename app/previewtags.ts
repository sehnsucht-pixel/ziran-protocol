// The site's link preview (111H): one image, title and description for any link to the site,
// shown by X, Discord, iMessage and the rest. X needs the image's full address, so a build
// for a public site sets VITE_ZIRAN_SITE_URL (e.g. https://devnet.ziranprotocol.org); without
// it the address is left relative, which is all a play build on the tailnet needs.
export const PREVIEW_IMAGE = "/brand/ziran-preview-1200x630.png";
export const PREVIEW_TITLE = "Ziran Protocol";
export const PREVIEW_TEXT = "The Tao Te Ching, revealed by work: one character a window, mined on Solana.";

export function previewTags(siteUrl?: string): string {
  const base = (siteUrl ?? "").replace(/\/+$/, "");
  const image = `${base}${PREVIEW_IMAGE}`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return [
    `<meta name="description" content="${esc(PREVIEW_TEXT)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${esc(PREVIEW_TITLE)}" />`,
    `<meta property="og:title" content="${esc(PREVIEW_TITLE)}" />`,
    `<meta property="og:description" content="${esc(PREVIEW_TEXT)}" />`,
    ...(base ? [`<meta property="og:url" content="${esc(base)}/" />`] : []),
    `<meta property="og:image" content="${esc(image)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="道 in the Ziran ring: the Tao Te Ching, revealed by work" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(PREVIEW_TITLE)}" />`,
    `<meta name="twitter:description" content="${esc(PREVIEW_TEXT)}" />`,
    `<meta name="twitter:image" content="${esc(image)}" />`,
  ].join("\n    ");
}
