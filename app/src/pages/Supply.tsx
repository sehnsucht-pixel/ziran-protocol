// Supply (76P): what has been minted, what has been revealed, and the most that can still exist.
import { getMint } from "@solana/spl-token";
import { DRAWS_PER_WINDOW, drawTimes } from "../../../client/src";
import { usePoll, useChain } from "../chain";
import { amount, compact } from "../format";
import { BarRow, Note, Stat } from "../ui";

const PER_WINDOW = 100_000_000 / 5288;

export default function Supply() {
  const { z, clock, now } = useChain();
  const s = usePoll(z ? async () => {
    const m = await getMint(z.conn, z.addr.ziranMint, "confirmed");
    const l = await z.ledger();
    return { supply: Number(m.supply) / 1e9, nfts: l.nftCount as number };
  } : null, 4000);
  if (!z || !clock) return null;
  const revealed = clock.kind === "window" ? clock.window : clock.kind === "meditation" ? clock.next : clock.kind === "complete" ? 5288 : z.timing.first;
  const counted = revealed - z.timing.first; // windows that have ended in this run
  const offered = counted * PER_WINDOW;
  const left = (5288 - revealed) * PER_WINDOW;
  // NFTs offered by the draws that have ended (93E, 95D): their slots, from the schedule.
  let nftsOffered = 0;
  for (let w = z.timing.first; w <= Math.min(revealed, 5287); w++) {
    for (let d = 0; d < DRAWS_PER_WINDOW; d++) {
      const dt = drawTimes(z.timing, w, d);
      if (dt && dt.end <= now) nftsOffered += z.slotsIn(w, d);
    }
  }
  const nftsMinted = s?.nfts ?? 0;
  return (
    <div className="page">
      <div className="ph">
        <div>
          <span className="eyebrow">Supply</span>
          <h1>100 million is a ceiling</h1>
          <p>Each window offers 18,910.74 ZIRAN to its seats. Empty seats and the unmatured part of pay are never minted, so the final supply depends on how many seats are filled.</p>
        </div>
      </div>
      <section className="g4">
        <Stat label="Minted so far" value={s ? compact(s.supply) : "…"} sub="ZIRAN in existence" icon="flame" />
        <Stat label="Offered so far" value={compact(offered)} sub={`${counted.toLocaleString()} windows ended`} icon="clock" />
        <Stat label="Still to offer" value={compact(left)} sub={`${(5288 - revealed).toLocaleString()} windows to come`} icon="arrowr" />
        <Stat label="NFTs" value={s ? s.nfts.toLocaleString() : "…"} sub="of 215,859 that can ever exist" icon="gift" />
      </section>
      <section className="card">
        <div className="ch"><h3>How much of what was offered got minted</h3></div>
        <BarRow label="Minted, of what ended windows offered" share={s && offered ? s.supply / offered : 0} right={s && offered ? `${amount(s.supply)} of ${amount(offered)}` : "–"} glow />
        <p className="small muted" style={{ marginTop: 14 }}>The rest was never minted: empty seats, the unmatured part of pay, and seats not settled yet.</p>
      </section>
      <section className="card">
        <div className="ch"><h3>NFTs offered and minted</h3></div>
        <BarRow label="Minted, of what ended draws offered" share={s && nftsOffered ? nftsMinted / nftsOffered : 0} right={s ? `${nftsMinted.toLocaleString()} of ${nftsOffered.toLocaleString()}` : "–"} />
        <p className="small muted" style={{ marginTop: 14 }}>
          A draw mints at most one NFT for every {z.ticketsPerNft} tickets, and never more than its slots.
          {s && nftsOffered > nftsMinted ? ` ${(nftsOffered - nftsMinted).toLocaleString()} not minted: draws with too few tickets, wins not yet minted, and wins never claimed.` : ""}
        </p>
      </section>
      <section className="card">
        <div className="ch"><h3>The most that can still exist</h3></div>
        <BarRow label="Minted + everything still to offer, against 100M" share={s ? (s.supply + left) / 100_000_000 : 0} right={s ? `${compact(s.supply + left)} of 100M` : "–"} />
      </section>
      {z.timing.first > 0 && <Note>This play chain began at character {z.timing.first + 1}, so the windows before it offered nothing.</Note>}
    </div>
  );
}
