// Links to each character's own page (109G), used on Home, Chapters and the page itself.
import { useState } from "react";

/** Characters as links to their own pages (109G): `text` starts at character index `from`. */
export function CharLinks({ from, text }: { from: number; text: string }) {
  return <>{Array.from(text).map((c, i) => <a key={from + i} className="chl" href={`#/char/${from + i + 1}`} title={`Character ${(from + i + 1).toLocaleString()}`}>{c}</a>)}</>;
}

/** A box to open any revealed character's page (109G). */
export function GoToCharacter({ revealed }: { revealed: number }) {
  const [n, setN] = useState("");
  const ok = Number.isInteger(Number(n)) && Number(n) >= 1 && Number(n) <= revealed;
  return (
    <form className="gochar" onSubmit={(e) => { e.preventDefault(); if (ok) window.location.hash = `#/char/${Number(n)}`; }}>
      <label htmlFor="gochar" className="small muted">Character</label>
      <input id="gochar" inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ""))} placeholder={revealed ? `1-${revealed.toLocaleString()}` : "none yet"} />
      <button className="btn btn-g sm" disabled={!ok}>Open</button>
    </form>
  );
}
