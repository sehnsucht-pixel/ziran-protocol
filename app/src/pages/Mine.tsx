// Mine (89G): your NFTs' seats this window, the distributor and the miner's speed.
import { chapterOf, windowEnd } from "../../../client/src";
import { useActivity } from "../activity";
import { useChain } from "../chain";
import { countdown } from "../format";
import { Icon, Note, Stat } from "../ui";
import { CoresChoice, Latest } from "./Mint";

export default function Mine() {
  const { z, now, clock, wallet } = useChain();
  const act = useActivity();
  if (!z || !clock) return null;
  const w = clock.kind === "window" ? clock.window : null;
  const end = w !== null ? windowEnd(z.timing, w)! : null;
  const seatSecs = act.seatRate > 0 ? (50 * 2 ** z.seatBits) / act.seatRate : null;
  const full = act.seats.filter((s) => s.state === "full").length;
  return (
    <div className="page">
      <div className="ph">
        <div>
          <span className="eyebrow">Mine</span>
          <h1>Fill your seats</h1>
          <p>Each NFT has a seat in every window: up to 50 proofs whose hash matches the character being revealed. A full seat earns its whole share; more speed only fills it sooner.</p>
        </div>
      </div>

      <section className="g4">
        <Stat label="Window" value={w !== null ? `${w + 1}` : "–"} sub={w !== null ? `chapter ${chapterOf(w)?.chapter} · ${countdown(end! - now)} left` : clock.kind} icon="clock" />
        <Stat label="Seats full" value={act.mining || act.seats.length ? `${full} of ${act.seats.length}` : "–"} sub="this window" icon="check" />
        <Stat label="Speed" value={act.seatRate > 0 ? `${(act.seatRate / 1e6).toFixed(1)} M/s` : "–"} sub="hashes a second, all workers" icon="bolt" />
        <Stat label="One seat" value={seatSecs === null ? "–" : seatSecs < 1 ? "under 1s" : countdown(Math.round(seatSecs))} sub={`at ${z.seatBits} bits, this device`} icon="mine" />
      </section>

      <section className="card hi">
        <div className="ch">
          <h3>Miner</h3>
          <span className={act.mining ? "tag g" : "tag"}>{act.mining ? "Running" : "Stopped"}</span>
        </div>
        {!wallet ? <Note>Make a practice wallet first (the wallet button, top right), then mint an NFT.</Note> : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <p className="muted small">It works your most-matured NFTs first (their proofs pay more), sends each seat when it reaches 50, sends what it has 30 seconds before the window ends, and pays your last seats as their rolls come in. Keep this tab in front on a phone.</p>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <button className={act.mining ? "btn btn-g" : "btn btn-p"} onClick={() => act.setMining(!act.mining)}>
                <Icon name={act.mining ? "x" : "mine"} size={16} />{act.mining ? "Stop mining" : "Start mining"}
              </button>
              <CoresChoice />
            </div>
          </div>
        )}
      </section>

      <Latest />

      {act.mining && (
        <section className="card">
          <div className="ch"><h3>Your seats this window</h3></div>
          {act.seats.length === 0 ? <p className="empty">{w === null ? "No window is open." : "You don't hold an NFT yet. Mint one first."}</p> : (
            <div className="seats">
              {act.seats.map((s) => {
                const n = Math.min(50, s.onChain + (s.state === "full" ? 0 : s.found));
                return (
                  <div className={`seat ${s.state}`} key={s.number}>
                    <div className="seat-h"><span className="num">#{s.number}</span><span className="small muted">ch {s.chapter} · {Math.round(s.maturation * 100)}%</span></div>
                    <div className="bar glow" role="meter" aria-valuenow={n} aria-valuemin={0} aria-valuemax={50} aria-label={`NFT ${s.number}: ${n} of 50 proofs`}><div style={{ width: `${(n / 50) * 100}%` }} /></div>
                    <div className="seat-f small"><span className="num">{s.state === "full" ? (s.onChain >= 50 ? "50" : s.onChain) : n} / 50</span><span className="muted">{label(s.state)}</span></div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function label(s: string): string {
  return { waiting: "waiting", mining: "mining", sending: "sending", full: "done", paying: "paying last seat" }[s] ?? s;
}
