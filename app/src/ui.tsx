// Small shared parts of the app's pages: line icons, stats, rows, bars, the token ring.

import type { ReactNode } from "react";

const P: Record<string, ReactNode> = {
  home: <><path d="M3 11l9-7 9 7" /><path d="M5 10v10h14V10" /></>,
  swap: <><path d="M7 4v16" /><path d="M3 8l4-4 4 4" /><path d="M17 20V4" /><path d="M13 16l4 4 4-4" /></>,
  drop: <path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z" />,
  mine: <><path d="M12 3v4" /><path d="M12 17v4" /><path d="M3 12h4" /><path d="M17 12h4" /><circle cx="12" cy="12" r="3" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7" /><path d="M18 15c2 .7 3.2 2.3 3.8 5" /></>,
  book: <><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 21V5" /><path d="M8 7h7" /></>,
  vault: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="12" cy="12" r="3.5" /><path d="M12 8.5V7" /><path d="M3 9h2" /><path d="M3 15h2" /></>,
  shield: <><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></>,
  server: <><rect x="3" y="4" width="18" height="7" rx="1.5" /><rect x="3" y="13" width="18" height="7" rx="1.5" /><path d="M7 7.5h.01" /><path d="M7 16.5h.01" /></>,
  vote: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 12l3 3 5-6" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" /></>,
  chev: <path d="M6 9l6 6 6-6" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  gift: <><rect x="3" y="8" width="18" height="4" rx="1" /><path d="M5 12v9h14v-9" /><path d="M12 8v13" /><path d="M12 8c-2-4-6-4-6-1.5S9 8 12 8c3 0 6-.5 6-2.5S14 4 12 8z" /></>,
  bolt: <path d="M13 2L4 14h7l-1 8 9-12h-7z" />,
  flame: <path d="M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2.5 1.5-3.5 2-5 1 1.5 1.5 2 2.5 2 0-3-.5-5 .5-7z" />,
  arrow: <><path d="M12 5v14" /><path d="M6 13l6 6 6-6" /></>,
  arrowr: <><path d="M5 12h14" /><path d="M13 6l6 6-6 6" /></>,
  check: <path d="M5 12l5 5 9-10" />,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  wallet: <><rect x="3" y="6" width="18" height="14" rx="2" /><path d="M3 10h18" /><path d="M16 15h2" /></>,
  alert: <><path d="M12 3l10 18H2z" /><path d="M12 10v5" /><path d="M12 18h.01" /></>,
  plus: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
  chart: <><path d="M4 20V4" /><path d="M4 20h16" /><path d="M8 16l4-5 3 3 4-7" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  x: <><path d="M6 6l12 12" /><path d="M18 6L6 18" /></>,
};

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg className="ic" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{P[name]}</svg>
  );
}

export function Stat({ label, value, sub, icon, card = true, big = true }: { label: ReactNode; value: ReactNode; sub?: ReactNode; icon?: string; card?: boolean; big?: boolean }) {
  return (
    <div className={card ? "card stat" : "stat"}>
      <span className="l">{icon && <Icon name={icon} size={16} />}{label}</span>
      <span className={big ? "v num" : "num"}>{value}</span>
      {sub !== undefined && <span className="s">{sub}</span>}
    </div>
  );
}

export function Row({ k, children }: { k: ReactNode; children: ReactNode }) {
  return <div className="row"><span className="k">{k}</span><span className="num">{children}</span></div>;
}

export function BarRow({ label, share, right, glow }: { label: ReactNode; share: number; right?: ReactNode; glow?: boolean }) {
  const p = Math.max(0, Math.min(100, (Number.isFinite(share) ? share : 0) * 100));
  return (
    <div>
      <div className="barl"><span>{label}</span><span className="num">{right ?? `${p.toFixed(1)}%`}</span></div>
      <div className={glow ? "bar glow" : "bar"} role="meter" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${p}%` }} /></div>
    </div>
  );
}

/** The token ring: the character inside it, and the window's time as its outer arc.
 *  `rest` is the meditation between chapters (10M): a soft glyph that isn't one of the
 *  text's characters, the whole ring slowly breathing, and the arc as the meditation's time. */
export function Ring({ glyph, waiting, elapsed, label, rest }: { glyph: string; waiting: boolean; elapsed: number | null; label: string; rest?: boolean }) {
  const R = 132, C = 2 * Math.PI * R;
  const e = elapsed === null ? 0 : Math.max(0, Math.min(1, elapsed));
  return (
    <div className={rest ? "ringbox rest" : "ringbox"}>
      <svg className="arc" viewBox="0 0 300 300" aria-hidden="true">
        <circle cx="150" cy="150" r={R} fill="none" stroke="#121B23" strokeWidth="3" />
        {elapsed !== null && (
          <circle cx="150" cy="150" r={R} fill="none" stroke={rest ? "#5C8FA3" : "#7FE3FF"} strokeWidth="3" strokeLinecap="round"
            strokeDasharray={`${(C * e).toFixed(1)} ${C.toFixed(1)}`} style={rest ? undefined : { filter: "drop-shadow(0 0 6px rgba(127,227,255,.8))" }} />
        )}
      </svg>
      <div className={rest ? "ring rest" : waiting ? "ring wait" : "ring"}><span className="gl" aria-label={label}>{glyph}</span></div>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: [T, string][] }) {
  return (
    <div className="tabs" role="tablist">
      {items.map(([k, label]) => (
        <button key={k} role="tab" aria-selected={value === k} className={value === k ? "tab on" : "tab"} onClick={() => onChange(k)}>{label}</button>
      ))}
    </div>
  );
}

export function Note({ icon = "info", children, plain }: { icon?: string; children: ReactNode; plain?: boolean }) {
  return <div className={plain ? "note plain" : "note"}><Icon name={icon} size={16} /><span>{children}</span></div>;
}

/** A button for an action that isn't built for a wallet yet (or, off a practice chain, that
 *  needs a real wallet's connection). act.tsx's Gate replaces it action by action. */
export function NeedsWallet({ children, lg = true }: { children: ReactNode; lg?: boolean }) {
  return (
    <button className={`btn btn-d block${lg ? " lg" : ""}`} disabled title="Not available yet: this action hasn't been built for a wallet.">
      <Icon name="lock" size={15} />{children}
    </button>
  );
}

export const TokenDot = ({ t }: { t: "ziran" | "sol" | "usdc" }) =>
  <span className={`tdot t-${t}`}>{t === "ziran" ? "道" : t === "sol" ? "S" : "$"}</span>;

export function Loading({ what = "Reading the chain…" }: { what?: string }) {
  return <p className="empty" style={{ padding: "80px 0", textAlign: "center", fontSize: 17 }}>{what}</p>;
}
