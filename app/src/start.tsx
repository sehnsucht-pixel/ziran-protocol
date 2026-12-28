// Start here (177B): what a newcomer needs, in order, what it costs, and how things stand now.
import { PLAY_BUILD, WALLET_CHAIN } from "./buildenv";
import { chapterOf, drawIndex, windowStart } from "../../client/src";
import { useChain } from "./chain";
import { COSTS, START_SOL, rightNow } from "./startwords";
import { Note } from "./ui";

function RightNow() {
  const { z, now, clock, view } = useChain();
  if (!z || !clock) return null;
  let words: string | null = null;
  if (clock.kind === "meditation") words = rightNow({ chapter: chapterOf(clock.next)?.chapter ?? null, perNft: z.ticketsPerNft });
  else if (clock.kind === "window" && view) {
    const w = clock.window;
    const d = Math.min(5, Math.floor((now - windowStart(z.timing, w)!) / (z.timing.windowSecs / 6)));
    const rec = view.drawRecord(w, d), bits = view.ticketDifficulty(w, d);
    if (rec !== undefined && bits !== undefined) {
      const tickets = rec && rec.inUse && rec.draw.toNumber() === drawIndex(w, d) ? rec.tickets : 0;
      words = rightNow({ chapter: null, draw: { tickets, bits, slots: z.slotsIn(w, d) }, perNft: z.ticketsPerNft });
    }
  }
  return words ? <div style={{ marginTop: 14 }}><Note icon="clock"><b>Right now:</b> {words}</Note></div> : null;
}

export function StartHere() {
  return (
    <>
      <p>You don't buy anything here. Your computer does the work, and the work earns the NFTs and the ZIRAN. A laptop or desktop is best, and a phone works too, slower.</p>
      {PLAY_BUILD && <Note icon="info">This is a practice chain: its wallet and SOL are free, in the wallet panel, and it needs no node of your own. The steps below are for the real one.</Note>}
      <RightNow />
      <ol className="howlist">
        <li><b>Get a Solana wallet,</b> such as Phantom, Backpack or Solflare. A new one just for this is safest: then nothing else you own is in it.</li>
        <li><b>Put about {START_SOL} SOL in it.</b> A first NFT uses up about 0.005 of that. Most of the rest goes out as your tickets' rent and comes back.</li>
        <li><b>Get a free node address.</b> A node is how the site talks to the chain, and mining needs one of your own. Sign up with a provider such as Helius or Alchemy, make a Solana {WALLET_CHAIN.endsWith("mainnet") ? "mainnet" : "devnet"} endpoint, and copy its https:// address.</li>
        <li><b>Connect.</b> Open the wallet button (top right), connect your wallet, then paste the node address there and test it.</li>
        <li><b>Turn on mining while you're away,</b> on <a href="#/mint">Mint</a>. It puts 0.05 SOL on a key kept in this browser, so your wallet doesn't ask about every ticket. That SOL stays yours to take back.</li>
        <li><b>Start making tickets,</b> also on Mint. A draw lasts 30 minutes and its result comes a few minutes after it ends. In a quiet draw, ten tickets of your own are enough, so a first NFT can take less than an hour. In a busy one it's luck, and can take many draws.</li>
        <li><b>Mine with it,</b> on <a href="#/mine">Mine</a>. Leave that tab open and your NFT earns ZIRAN each window its seat is filled.</li>
      </ol>
      <h3 style={{ marginTop: 20 }}>What it costs</h3>
      <div className="rows" style={{ marginTop: 6 }}>
        {COSTS.map(([k, v]) => <div className="row" key={k}><span className="k">{k}</span><span className="small">{v}</span></div>)}
      </div>
      <p className="small muted" style={{ marginTop: 10 }}>It goes to the chain, and a small part to Metaplex, whose program makes the NFTs; none goes to Ziran. As measured in December 2026; the chain can change what it charges.</p>
      <p style={{ marginTop: 14 }}><b>Before you begin:</b> ZIRAN and the NFTs may be worth nothing. Don't put in SOL you can't afford to lose, and mint only as many NFTs as you can mine. Nobody from Ziran will ever ask for your wallet's recovery phrase.</p>
    </>
  );
}
