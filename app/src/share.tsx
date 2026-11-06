// The shareable card (110G-110J): "I helped reveal 和", drawn in the browser at 1200 x 630 -
// the size X and Discord previews use - for a character you actually helped reveal. No price,
// no amounts, and no wallet address; your NFT's number only if you choose.
import { useEffect, useRef, useState } from "react";
import { TEXT } from "../../client/src";
import { cardWords, shareLinks } from "./collect";

export const CARD_W = 1200;
export const CARD_H = 630;
const CJK = "'Noto Serif TC', 'Noto Serif CJK TC', 'Songti TC', 'Noto Serif CJK SC', serif";
const SANS = "Geist, 'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";

/** Draw the card on `c`. */
export async function drawCard(c: HTMLCanvasElement, o: { window: number; seatsInWindow: number; nft?: number; site: string }) {
  const glyph = TEXT[o.window];
  const w = cardWords({ glyph, ...o });
  try { await Promise.all([document.fonts.load(`300px ${CJK}`, glyph), document.fonts.load(`40px ${SANS}`)]); } catch { /* system fonts */ }
  c.width = CARD_W; c.height = CARD_H;
  const g = c.getContext("2d")!;
  // The site's night background, a soft glow behind the character.
  g.fillStyle = "#05070A"; g.fillRect(0, 0, CARD_W, CARD_H);
  const glow = g.createRadialGradient(300, 315, 20, 300, 315, 300);
  glow.addColorStop(0, "rgba(127,227,255,0.22)"); glow.addColorStop(1, "rgba(127,227,255,0)");
  g.fillStyle = glow; g.fillRect(0, 0, 640, CARD_H);
  g.strokeStyle = "rgba(127,227,255,0.18)"; g.lineWidth = 2; g.strokeRect(24, 24, CARD_W - 48, CARD_H - 48);
  // The character.
  g.fillStyle = "#E6F3F9"; g.textAlign = "center"; g.textBaseline = "middle";
  g.shadowColor = "rgba(127,227,255,0.55)"; g.shadowBlur = 40;
  g.font = `300px ${CJK}`; g.fillText(glyph, 300, 330);
  g.shadowBlur = 0;
  // The words.
  g.textAlign = "left"; g.textBaseline = "alphabetic";
  g.fillStyle = "#72879A"; fit(g, "Ziran Protocol · the Tao Te Ching".toUpperCase(), 600, 170, 540, 22, `500 {px}px ${SANS}`);
  g.fillStyle = "#E6F3F9"; g.font = `500 58px ${SANS}`;
  g.fillText("I helped reveal", 600, 260);
  g.font = `64px ${CJK}`; g.fillStyle = "#7FE3FF"; g.fillText(glyph, 600, 340);
  g.fillStyle = "#C9D6E0"; g.font = `30px ${SANS}`;
  wrap(g, w.place, 600, 410, 540, 40);
  g.fillStyle = "#A3B4C2"; fit(g, w.together, 600, 500, 540, 26, `{px}px ${SANS}`);
  g.fillStyle = "#72879A"; g.font = `22px ${SANS}`; g.fillText(o.site.replace(/^https?:\/\//, ""), 600, 560);
}

/** One line, its font made smaller until it fits `max` wide. */
function fit(g: CanvasRenderingContext2D, text: string, x: number, y: number, max: number, px: number, font: string) {
  for (let p = px; p >= 12; p--) {
    g.font = font.replace("{px}", String(p));
    if (g.measureText(text).width <= max) break;
  }
  g.fillText(text, x, y);
}

function wrap(g: CanvasRenderingContext2D, text: string, x: number, y: number, max: number, lh: number) {
  let line = "";
  for (const word of text.split(" ")) {
    const t = line ? `${line} ${word}` : word;
    if (g.measureText(t).width > max && line) { g.fillText(line, x, y); line = word; y += lh; } else line = t;
  }
  if (line) g.fillText(line, x, y);
}

const blobOf = (c: HTMLCanvasElement) => new Promise<Blob>((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error("no image"))), "image/png"));

/** The share panel: the card, your NFT's number if you like, and the ways to share it. */
export function SharePanel({ window: win, seatsInWindow, nfts }: { window: number; seatsInWindow: number; nfts: number[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [withNft, setWithNft] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const site = window.location.origin;
  const nft = withNft ? nfts[0] : undefined;
  const words = cardWords({ glyph: TEXT[win], window: win, seatsInWindow, nft, site });
  const links = shareLinks(words, `${site}/#/char/${win + 1}`);
  useEffect(() => {
    let gone = false;
    (async () => {
      if (!ref.current) return;
      await drawCard(ref.current, { window: win, seatsInWindow, nft, site });
      const b = await blobOf(ref.current);
      if (!gone) setUrl((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(b); });
    })();
    return () => { gone = true; };
  }, [win, seatsInWindow, nft, site]);
  const file = `ziran-character-${win + 1}.png`;
  const canShare = typeof navigator !== "undefined" && !!navigator.canShare && !!navigator.share;
  const share = async () => {
    try {
      const f = new File([await blobOf(ref.current!)], file, { type: "image/png" });
      if (navigator.canShare({ files: [f] })) await navigator.share({ files: [f], text: words.text });
      else await navigator.share({ text: words.text });
    } catch (e) { if ((e as any)?.name !== "AbortError") setMsg("Sharing didn't open: download the image instead."); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(words.text); setMsg("Text copied."); } catch { setMsg(words.text); }
  };
  return (
    <div className="sharep">
      <canvas ref={ref} className="sharecard" aria-label={`${words.headline}. ${words.place}. ${words.together}.`} />
      {nfts.length > 0 && (
        <label className="small" style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
          <input type="checkbox" checked={withNft} onChange={(e) => setWithNft(e.target.checked)} /> Add my NFT's number (#{nfts[0]})
        </label>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
        {url && <a className="btn btn-p sm" href={url} download={file}>Download image</a>}
        <button className="btn btn-g sm" onClick={copy}>Copy text</button>
        {canShare && <button className="btn btn-g sm" onClick={share}>Share</button>}
      </div>
      {/* 111G: the words and the link, to X, an email or a text; the image goes by Share or Download. */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        <a className="btn btn-g sm" href={links.x} target="_blank" rel="noreferrer">Post on X</a>
        <a className="btn btn-g sm" href={links.email}>Email</a>
        <a className="btn btn-g sm" href={links.sms}>Text message</a>
      </div>
      <p className="small muted" style={{ marginTop: 8 }}>No price, no amounts and no wallet address on it: just the character and your part in revealing it. X, email and text send the words and the link; to send the picture itself, use {canShare ? "Share or " : ""}Download image.</p>
      {msg && <p className="small" role="status" style={{ marginTop: 6, overflowWrap: "anywhere" }}>{msg}</p>}
    </div>
  );
}
