// "Mine while I'm away" (142A-142G): the mining key's card, on Mine and Mint.
import { useState } from "react";
import { useChain, problemOf, canWork } from "./chain";
import { amount, shortKey } from "./format";
import { useHelping } from "./helping";
import { MINING_LOW_SOL, MINING_SUGGESTED_SOL, useMiningKey } from "./miningkey";
import { MINING_KEY_LIMIT, MINING_KEY_SAFETY } from "./miningkeystate";
import { NodeNeeded } from "./nodesetup";
import { Icon, Note } from "./ui";

export function MiningKeyCard() {
  const { wallet } = useChain();
  const mk = useMiningKey();
  const hp = useHelping();
  const [amt, setAmt] = useState(String(MINING_SUGGESTED_SOL));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (mk.state === "unavailable" || !wallet) return null;
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setMsg(null);
    try { await f(); } catch (e) { setMsg(problemOf(e)); } finally { setBusy(false); }
  };
  const n = Number(amt);
  const tag = mk.state === "on" ? (mk.low ? "tag w" : "tag g") : "tag";
  const tagText = mk.state === "on" ? (mk.low ? "On - low on SOL" : "On") : mk.state === "elsewhere" ? "Another browser's" : mk.state === "off" ? "Off" : "…";
  return (
    <section className="card" aria-labelledby="mk-h">
      <div className="ch">
        <h3 id="mk-h">Mine while I'm away</h3>
        <span className={tag}>{tagText}</span>
      </div>
      <p className="muted small">
        A key kept in this browser - the same one as the chores helper - makes your tickets, mints your wins and sends your seats' proofs, signing by itself so your wallet isn't asked each time. Your wallet approves twice in all: turning it on and turning it off. Everything it earns is yours: NFTs mint to your wallet, pay goes to your wallet.
      </p>
      <Note icon="shield">{MINING_KEY_SAFETY}</Note>
      <p className="muted small" style={{ marginTop: 8 }}>{MINING_KEY_LIMIT}</p>

      {!canWork() ? <div style={{ marginTop: 12 }}><NodeNeeded what="Mining while you're away" /></div> : (
        <>
          {mk.state === "on" && (
            <div className="rows" style={{ marginTop: 12 }}>
              <div className="row"><span className="k">The key</span><span className="num">{shortKey(hp.key?.publicKey.toBase58() ?? "")}</span></div>
              <div className="row"><span className="k">On it</span><span className="num">{mk.balance === null ? "…" : `${amount(mk.balance / 1e9)} SOL`}</span></div>
            </div>
          )}
          {mk.state === "on" && mk.low && <Note icon="alert">Under {MINING_LOW_SOL} SOL: new tickets wait until more is put on it. Proofs, mints and refunds carry on.</Note>}
          {mk.state === "elsewhere" && (
            <Note icon="info">Your wallet's mining key is another browser's ({shortKey(mk.named?.toBase58() ?? "")}). Use this browser's instead and that one stops - one key per wallet.</Note>
          )}
          {mk.state !== "unknown" && (
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="mk-amt">
                {mk.state === "on" ? "Put more SOL on the key" : "SOL to put on the key"} - each ticket's rent is about 0.0006 SOL (back when it loses), each win about 0.0033 SOL (the NFT's own rent, staying with it); {MINING_SUGGESTED_SOL} SOL is a good start.
              </label>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input id="mk-amt" value={amt} onChange={(e) => setAmt(e.target.value)} inputMode="decimal" style={{ background: "transparent", color: "inherit", border: 0, font: "14px 'Geist Mono', monospace", width: 120 }} />
                {mk.state === "on" ? (
                  <>
                    <button className="btn btn-g" disabled={busy || !(n > 0)} onClick={() => run(() => hp.fund(n))}>{busy ? "Sending…" : "Put it on"}</button>
                    <button className="btn btn-g" disabled={busy} onClick={() => run(mk.turnOff)}><Icon name="x" size={16} />Turn off</button>
                  </>
                ) : (
                  <>
                    <button className="btn btn-p" disabled={busy || !(n >= 0)} onClick={() => run(() => mk.turnOn(n))}>
                      <Icon name="check" size={16} />{busy ? "Asking your wallet…" : mk.state === "elsewhere" ? "Use this browser's key" : "Turn on"}
                    </button>
                    {mk.state === "elsewhere" && <button className="btn btn-g" disabled={busy} onClick={() => run(mk.turnOff)}><Icon name="x" size={16} />Turn off</button>}
                  </>
                )}
              </div>
              {mk.state !== "on" && <span className="small muted">One approval: the key named on chain, your ZIRAN account opened if you don't have one yet (about 0.0008 SOL of rent, yours), and the SOL above put on the key.</span>}
              {mk.state === "on" && <span className="small muted">What's left on the key comes back with Send it all back, on Keep's helper card.</span>}
            </div>
          )}
        </>
      )}
      {(msg || mk.message) && <p className="small" role="status" style={{ marginTop: 8 }}>{msg ?? mk.message}</p>}
    </section>
  );
}
