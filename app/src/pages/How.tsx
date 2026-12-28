// How it works (108A-108H): the protocol explained on the site, for people who don't read the
// documents or use Discord. Written from the Vision Whitepaper v3 in the site's own words;
// its numbers are checked against the program by tests/docs-numbers.ts (108D), and its
// section links by tests/app-how.ts (108H).
import { useEffect } from "react";
import { useChain } from "../chain";
import { PLAY_BUILD, WALLET_CHAIN } from "../buildenv";
import { Icon, Note } from "../ui";
import { PRODUCTION_RULES, referenceLines } from "../../../client/src";
import { StartHere } from "../start";
import { DISCORD_URL, MINER_URL, REPO_URL, explorerUrl, officialAddresses } from "../links";

/** The sections, in order: their link names (#/how/<id>) and titles (108C). */
export const SECTIONS = [
  { id: "start", title: "Start here" },
  { id: "what", title: "What it is" },
  { id: "windows", title: "The windows" },
  { id: "tickets", title: "Earning an NFT" },
  { id: "seats", title: "Mining" },
  { id: "pay", title: "Pay" },
  { id: "chores", title: "Who runs it" },
  { id: "fairness", title: "Fairness, and its limits" },
  { id: "supply", title: "The supply" },
  { id: "not", title: "What it is not" },
  { id: "end", title: "The end of Genesis" },
  { id: "questions", title: "Questions" },
  { id: "reference", title: "Quick reference" },
  { id: "links", title: "Official links" },
] as const;

/** 108F: the documents are linked, now the repository is public (174). */
const DOCS_BASE = `${REPO_URL}/blob/main/docs/`;
const DOC_LINKS: [string, string][] = [
  ["Vision Whitepaper", "ZIRAN-Vision-Whitepaper-v3.md"],
  ["Tokenomics", "ZIRAN-Tokenomics-v3.md"],
  ["User Guide", "ZIRAN-User-Guide-v3.md"],
  ["Threat model", "THREAT-MODEL.md"],
];

/** "1 minute", "10 seconds", "3 hours": the practice chain's clock in words (108D). */
export function inWords(secs: number): string {
  const [n, unit] = secs % 3600 === 0 ? [secs / 3600, "hour"] : secs % 60 === 0 ? [secs / 60, "minute"] : [secs, "second"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

const titleOf = (id: (typeof SECTIONS)[number]["id"]) => SECTIONS.find((s) => s.id === id)!.title;

function Part({ id, children }: { id: (typeof SECTIONS)[number]["id"]; children: React.ReactNode }) {
  return (
    <section className="card how" id={`how-${id}`} aria-labelledby={`how-${id}-h`}>
      <div className="ch"><h2 id={`how-${id}-h`}>{titleOf(id)}</h2></div>
      {children}
    </section>
  );
}

/** One window, drawn (108E): six draws side by side, the seats under them all window, and
 *  what happens after it ends. HTML rather than a picture, so it reflows on a phone. */
function OneWindow() {
  return (
    <figure className="tl" aria-label="One window: six draws for tickets, seats mined all window, then the character is revealed, a roll is taken and seats are paid.">
      <div className="tl-draws">
        {[1, 2, 3, 4, 5, 6].map((d) => (
          <div className="tl-draw" key={d}>
            <span className="sec">Draw {d}</span>
            <span className="small">tickets in</span>
            <span className="small muted">winners mint</span>
          </div>
        ))}
      </div>
      <div className="tl-seats">
        <span className="small"><b>Seats</b> · every NFT mines up to 50 proofs, all window long</span>
      </div>
      <div className="tl-after">
        <span className="tl-step"><Icon name="book" size={14} />window ends: the character is revealed</span>
        <Icon name="arrowr" size={14} />
        <span className="tl-step"><Icon name="clock" size={14} />its roll, from blocks nobody could see</span>
        <Icon name="arrowr" size={14} />
        <span className="tl-step"><Icon name="check" size={14} />seats paid in ZIRAN</span>
      </div>
      <figcaption className="small muted">One window of three hours. The draws make new NFTs; the seats pay the NFTs that already exist.</figcaption>
    </figure>
  );
}

const QUESTIONS: [string, string][] = [
  ["Why didn't my ticket win?", "Most don't: at best 1 in 10. A busy draw shares its slots among more tickets, so each one's chance is lower."],
  ["Why did my ticket win but not mint?", "A wallet mints at most one NFT a window. Once yours has minted in a window, a second win there can't be minted; its rent comes back. The site stops making tickets after a mint until the next window starts."],
  ["Why is my pay lower than the budget?", "Three reasons: the seat wasn't full (participation and hash chances scale with proofs), no proof's byte matched the roll (hash wins are 1 in 64 a proof; the window's hash pool is shared by all its winning proofs, so a match is worth less in a lucky window and more in an unlucky one), or the NFT isn't fully matured (pay scales from 50% to 100% over 70 days)."],
  ["What if I stop for a while?", "Nothing is lost. An NFT that doesn't mine a window simply earns nothing for it; its last seat can be paid any time until 90 days after Genesis ends."],
  ["What is transmuting?", "An NFT is minted sealed: in a wallet it shows a card with its chapter and a \"?\", nothing of the text. Once its chapter is complete, its holder can transmute it: it then shows the chapter opened, in the chapter page's colours. It burns about 233.47 ZIRAN, which nobody receives, and can't be undone. It changes how the NFT looks, nothing else: no mining or pay benefit."],
  ["Should I burn an NFT?", "Only one you can't fill. An idle NFT earns nothing and lowers everyone's share; burning it raises everyone's, yours included. An NFT you fill is earning its share. A burn can't be undone."],
  ["I closed the tab mid-window. Are my proofs gone?", "Not if you come back before the window ends: the site keeps them on your device and picks them up. Proofs count only once they're on the chain before the window closes, so if you won't be back, press Send what I have now on Mine first - and with a wallet, approve it within about a minute: a slower approval is built again and asked once more."],
  ["Does mining on my phone and laptop at once help?", "For tickets, always. For seats, only when you hold more NFTs than one device fills in a window: a seat takes 50 proofs whoever finds them, and more speed only fills it sooner."],
  ["Can someone take my NFT or my pay?", "No. Only the NFT's holder can mine it, and a seat's pay can only go to the wallet that mined it. The program checks both."],
  ["Who runs this?", "Nobody has to. Any step that moves the protocol along can be done by anyone and is checked by the program. Anyone can switch on Help keep it moving on the Community page, and helpers take turns."],
];

// The quick reference is written from the rules the chain's genesis record states (146C), so it
// shows what is deployed; production's until the page is connected.

export default function How() {
  const { z } = useChain();

  // #/how/<section> jumps to that section (108C, 108G); the page itself opens at the top.
  useEffect(() => {
    const go = () => {
      const part = window.location.hash.replace(/^#\/?/, "").split("/")[1];
      if (!part) return;
      setTimeout(() => document.getElementById(`how-${part}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, []);

  // 108D: the practice chain's faster clock, read from the chain itself.
  const fast = PLAY_BUILD && z && z.timing.windowSecs !== 3 * 3600 ? z.timing : null;

  return (
    <div className="page">
      <div className="ph">
        <div>
          <span className="eyebrow">How it works</span>
          <h1>The text, revealed by work</h1>
          <p>What the protocol is, how NFTs are earned and mined, how pay works, and what it doesn't promise.</p>
        </div>
      </div>

      {fast && (
        <Note icon="clock">This practice chain runs faster: windows of {inWords(fast.windowSecs)}, draws of {inWords(fast.windowSecs / 6)}. The page below gives the real protocol's numbers.</Note>
      )}

      <nav className="howjump" aria-label="Sections">
        {SECTIONS.map((s) => <a key={s.id} className="tab" href={`#/how/${s.id}`}>{s.title}</a>)}
      </nav>

      {/* 177B: for someone new, first. */}
      <Part id="start"><StartHere /></Part>

      <Part id="what">
        <p>Ziran Protocol reveals the Tao Te Ching on the Solana chain, one character at a time. Its 81 chapters hold 5,288 characters, and each has its own window of work. When a window ends, its character is revealed for good.</p>
        <p>Two kinds of work keep it going. <b>Tickets</b> earn chapter NFTs. <b>Proofs</b>, mined with those NFTs, earn ZIRAN, the protocol's token. Every ZIRAN that will ever exist is mined this way: there was no sale, no team share and no treasury.</p>
        <OneWindow />
      </Part>

      <Part id="windows">
        <p>Genesis is 5,288 windows of three hours, one for each character, in order. After each chapter's last character comes a 12-hour meditation, a pause before the next chapter. All of Genesis takes about 701 days.</p>
        <p>The Home page shows the character being revealed now, its chapter and the time left. The Chapters page shows every chapter as far as it has been revealed, with the English unfolding alongside: a clause at a time, once all of its characters are in, so the English never runs ahead of the text.</p>
      </Part>

      <Part id="tickets">
        <p>Each window has six draws of thirty minutes. A window offers 82 − chapter NFTs: 81 in each of chapter 1's windows, down to 1 in chapter 81's. Over the whole text that is 215,859 NFTs, the most there can ever be.</p>
        <ul className="howlist">
          <li><b>A ticket is work.</b> When a draw opens, its puzzle exists for the first time. Your device solves it to make a ticket. A solution is tied to the draw and to your wallet, so it can't be copied or worked on early.</li>
          <li><b>The draw is a lottery.</b> When the draw ends, blocks nobody could see when the tickets went in decide which tickets win. A draw mints at most one NFT for every ten tickets, so even a quiet draw is a lottery, and every ticket in it has the same chance.</li>
          <li><b>The difficulty follows the crowd.</b> A busy draw makes the next one's tickets harder; a quiet one makes them easier. A draw takes at most 81 tickets per NFT slot, so no flood can fill it.</li>
          <li><b>The winner mints.</b> A winning ticket's owner mints the NFT, paying only what the chain charges for it. Losing tickets' rent comes back.</li>
        </ul>
        <p>Each NFT carries the chapter it was drawn in, and its art is that chapter's page. It's yours to keep or sell anywhere: the protocol adds no royalties and no freezes.</p>
        <p className="small muted">The browser works on all its threads but one, or half on Gentle - once warm, many laptops and phones run about as fast on Gentle, and cooler. Laptops and desktops can run the free native miner, many times faster than a browser: <a href="#/mint">download it on Mint</a> or build it from <a href={MINER_URL} target="_blank" rel="noreferrer">its public source</a>. A second device always makes more tickets. Mint only what you can mine: see the next section.</p>
      </Part>

      <Part id="seats">
        <p>During each window, every NFT has a <b>seat</b>: room for up to 50 proofs. A proof is a hash, tied to the window, the NFT and the character being revealed, whose first 25 bits match the character's own. Searching for them is the work of revealing the character.</p>
        <p>The cap of 50 is the heart of the design. Past 50 proofs a window, more hashing earns nothing. A faster machine fills its seat sooner; it doesn't fill more seats than the NFTs it holds. The site's miner fills your seats for you while it's open.</p>
        <ul className="howlist">
          <li><b>Proofs count once they're on the chain, before the window closes.</b> The site sends a seat when it's full, and what it has near the window's end. There is no grace period after the close.</li>
          <li><b>Found proofs are kept on your device.</b> A reload, a closed tab or a phone put away picks them up again if you're back before the window ends. If you're leaving, press <b>Send what I have now</b> on Mine: the seats that aren't full keep mining.</li>
          <li><b>A second device fills more seats only past what one fills.</b> Two devices on the same NFT find the same proofs, and the first to send them wins. A second device helps when you hold more NFTs than one device fills in a window; the site starts each device on different NFTs where it can. Two tabs on one device share its cores and add nothing.</li>
        </ul>
      </Part>

      <Part id="pay">
        <p>Each window offers about 18,910.74 ZIRAN (100,000,000 shared over 5,288 windows). Every NFT that exists when the window closes has an equal budget: the window's offer divided by the number of NFTs. A burned NFT no longer exists, and no longer divides it.</p>
        <div className="g3" style={{ margin: "14px 0" }}>
          <div className="howsplit"><span className="num">60%</span><span className="small"><b>Hash wins.</b> After the window closes, a roll from blocks nobody could see picks a value. Each proof that matches it wins: a 1 in 64 chance per proof. The window's hash share is one pool, shared equally among its winning proofs.</span></div>
          <div className="howsplit"><span className="num">35%</span><span className="small"><b>Participation.</b> A share for every proof in the seat.</span></div>
          <div className="howsplit"><span className="num">5%</span><span className="small"><b>The lottery.</b> One seat, drawn from all the seats that mined.</span></div>
        </div>
        <p>Pay is scaled by <b>maturation</b>: an NFT starts at 50% with each new holder and rises evenly to 100% over 70 days. A full seat of a fully matured NFT expects its whole budget, and a window never pays more than it offers. What isn't earned (empty seats, the unmatured share) is never minted.</p>
        <p>Anyone can settle a seat, and the ZIRAN always goes to the wallet that mined it; a wallet's first payment needs its ZIRAN account, which only that wallet or the NFT's next holder may make. An NFT sold mid-window keeps that window's seat with its seller; the buyer starts with the next window, at 50% maturation.</p>
      </Part>

      <Part id="chores">
        <p>There are no operators. Opening and closing windows and draws, taking their rolls, counting burns and settling seats are chores that anyone can do, and the program checks each one. Nobody is paid for them; each costs a transaction fee.</p>
        <p>Anyone can switch on <a href="#/community">Help keep it moving</a> on the Community page: the browser then takes its turn at the chores while the site is open, with other helpers taking theirs. Always-on computers can run the same chores from the command line. The Community page's Health card shows whether each window and draw was kept on time.</p>
      </Part>

      <Part id="fairness">
        <p>Fairness here means the rules are the same for everyone and anyone can check them. It doesn't mean every outcome is equal.</p>
        <h3 className="howh">What the design does</h3>
        <ul className="howlist">
          <li><b>Seats are equal.</b> Once held, a phone's NFT and a server farm's NFT have the same 50-proof seat and the same budget.</li>
          <li><b>Tickets are bound to the wallet and the draw.</b> No copying, no working ahead, no flood past the cap.</li>
          <li><b>The randomness can't be aimed.</b> Winners are decided by blocks produced after the tickets and proofs are in, read by the program itself.</li>
          <li><b>Ordinary computers can compete for tickets.</b> The ticket puzzle favours ordinary processors over graphics cards, and the free native miner makes a laptop many times faster than a browser.</li>
        </ul>
        <h3 className="howh">What it doesn't do</h3>
        <ul className="howlist">
          <li><b>More machines win more tickets.</b> Ticket work is work: a farm running around the clock gets more NFTs than a phone opened once a day. In the simulator, always-on multi-machine miners keep the largest share of NFTs, the native miner takes laptops to 12-19%, and phones stay near nothing.</li>
          <li><b>One person can hold many wallets.</b> Nothing on a chain can tell them apart.</li>
          <li><b>Randomness from blocks has a known edge.</b> The validators producing a roll's last blocks could skip theirs to nudge it. It only pays if they also hold tickets or seats in that draw, and costs them their block rewards. It's recorded and accepted.</li>
        </ul>
        <p className="small muted">The Community page shows how NFTs are actually spread across wallets, so anyone can watch whether the design is holding.</p>
      </Part>

      <Part id="supply">
        <p><b>100,000,000 ZIRAN is a ceiling, not a target.</b> Every unit is minted to a seat by the pay rule, and the mint is closed for good after Genesis. The ceiling counts everything ever minted, so ZIRAN burned later never makes room for more, and each window pays at most its own offer: what a window doesn't pay comes off the 100M for good.</p>
        <p>How much is actually minted depends on how many seats are filled, and by how matured their NFTs are. If most seats are filled by matured NFTs, the final supply comes close to 100M; if few are, it ends well below. The Community page shows, live, what has been minted against what has been offered.</p>
      </Part>

      <Part id="not">
        <ul className="howlist">
          <li><b>Not a seller.</b> It never sells ZIRAN or NFTs. You pay the chain's own costs: a fee per transaction, and rent, most of which comes back.</li>
          <li><b>Not a bank.</b> It holds no deposits and owes no one anything.</li>
          <li><b>Not a government.</b> There are no votes, no proposals and no treasury to fund.</li>
          <li><b>Not audited.</b> No outside firm has audited the program. It has had the project's own reviews, property tests of thousands of random cases, an attack suite and weeks on devnet; its source is public and its build can be checked against what's deployed - but treat it as unaudited code.</li>
          <li><b>Not a promise of value.</b> ZIRAN and the NFTs are worth what people choose to pay for them, which may be nothing. This is a work of revealing a text, with a token paid for that work, not an investment.</li>
        </ul>
      </Part>

      <Part id="end">
        <p>When the last window has ended and the final meditation is over, every character has been revealed. Pay can still be claimed for 90 days after that. Then anyone can close the mint, and no ZIRAN can ever be minted again.</p>
        <p>What remains: the full text on the chain; the record of every window, with its seats, its proofs and its roll; and the NFTs, each carrying its chapter and its lifetime record of what it earned.</p>
      </Part>

      <Part id="questions">
        <div className="howqa">
          {QUESTIONS.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <p className="small">{a}</p>
            </details>
          ))}
        </div>
      </Part>

      <Part id="reference">
        <div className="rows">
          {referenceLines(z?.rules ?? PRODUCTION_RULES).map(([k, v]) => <div className="row" key={k}><span className="k">{k}</span><span className="small">{v}</span></div>)}
        </div>
        <p className="small" style={{ marginTop: 14 }}>
          The full documents: {DOC_LINKS.map(([t, f], i) => <span key={f}>{i > 0 && " · "}<a href={DOCS_BASE + f} target="_blank" rel="noreferrer">{t}</a></span>)}
        </p>
      </Part>

      {/* 151: the official links, and the addresses as this build's own chain has them. */}
      <Part id="links">
        <p>Anything not listed here isn't Ziran. Check an address against this page before you sign anything.</p>
        <div className="rows">
          <div className="row"><span className="k">Discord</span><span className="small"><a href={DISCORD_URL} target="_blank" rel="noreferrer">{DISCORD_URL.replace(/^https:\/\//, "")}</a></span></div>
          <div className="row"><span className="k">X</span><span className="small">none yet - an account claiming to be Ziran isn't</span></div>
          <div className="row"><span className="k">Source code</span><span className="small"><a href={REPO_URL} target="_blank" rel="noreferrer">{REPO_URL.replace(/^https:\/\//, "")}</a></span></div>
          {z && officialAddresses(z.program.programId).map((o) => (
            <div className="row" key={o.label}>
              <span className="k">{o.label}</span>
              <span className="small num" style={{ wordBreak: "break-all" }}><a href={explorerUrl(o.address, WALLET_CHAIN)} target="_blank" rel="noreferrer">{o.address}</a></span>
            </div>
          ))}
        </div>
        {!z && <p className="small muted">The program's addresses show once the page has reached the chain.</p>}
      </Part>
    </div>
  );
}
