// An NFT's picture until the chapter artwork exists (89I): its chapter in Chinese and
// numbers, the chapter's opening characters in a ring, and its number. Characters not yet
// revealed show as "?" and dots, filling in as their windows close (92L).
import { TEXT } from "../../../client/src";
import { chineseNumber } from "../format";
import { startOfChapter } from "./Home";

export function NftCard({ number, chapter, revealed, size = 180 }: { number: number; chapter: number; revealed: number; size?: number }) {
  const s = startOfChapter(chapter);
  const opening = TEXT.slice(s, s + 4).map((c, i) => (s + i < revealed ? c : "·")).join("");
  const id = `g${number}-${chapter}`;
  return (
    <svg width={size} height={size * 1.3} viewBox="0 0 200 260" role="img" aria-label={`NFT #${number}, chapter ${chapter}`} style={{ display: "block", maxWidth: "100%", height: "auto" }}>
      <defs>
        <radialGradient id={id} cx="50%" cy="42%" r="60%">
          <stop offset="0" stopColor="#0F2430" />
          <stop offset="1" stopColor="#05070A" />
        </radialGradient>
      </defs>
      <rect x="1" y="1" width="198" height="258" rx="16" fill={`url(#${id})`} stroke="rgba(127,227,255,.28)" />
      <text x="100" y="34" textAnchor="middle" fill="#A3B4C2" fontSize="15" fontFamily="'Noto Serif TC', serif">第{chineseNumber(chapter)}章</text>
      <circle cx="100" cy="118" r="60" fill="none" stroke="#7FE3FF" strokeWidth="1.5" opacity=".85" />
      <circle cx="100" cy="118" r="53" fill="none" stroke="#7FE3FF" strokeWidth=".7" opacity=".45" />
      <text x="100" y="138" textAnchor="middle" fill="#E6F3F9" fontSize="58" fontFamily="'Noto Serif TC', serif">{s < revealed ? TEXT[s] : "?"}</text>
      <text x="100" y="208" textAnchor="middle" fill="#72879A" fontSize="13" letterSpacing="4" fontFamily="'Noto Serif TC', serif">{opening}</text>
      <text x="22" y="242" fill="#72879A" fontSize="12" fontFamily="'Geist Mono', monospace">CH {String(chapter).padStart(2, "0")}</text>
      <text x="178" y="242" textAnchor="end" fill="#7FE3FF" fontSize="13" fontFamily="'Geist Mono', monospace">#{number}</text>
    </svg>
  );
}
