// Becoming an operator, and looking after one (operator kit; decisions 11P-11Z). Sits
// inside the Keepers page's two cards.
//
// The steps a newcomer takes: get the operator software from this site (with its
// checksum), set the operator up on a machine with one command that carries this wallet's
// ADDRESS, then send its signing address what it needs from this wallet. The operator
// registers itself, naming this wallet as its owner. After that the owner's operators
// show here on their own (11Y), with "send it more SOL" (11Z), Leave and Withdraw (11Q) -
// each signed by the wallet, none of them typed into the machine.

import { useEffect, useState, type ReactNode } from "react";
import { PublicKey } from "@solana/web3.js";
import { Confirm, Gate, canAct, signAndSend } from "../act";
import { API_BASE, at, type Download, type Operator, type OperatorPlan, type WalletView } from "../api";
import { useData, usePoll } from "../data";
import { ago, amount, countdown, duration, shortKey, span } from "../format";
import { Icon, NeedsWallet, Note } from "../ui";
import { MIN_SEND_LAMPORTS, SIGNATURE_FEE, addStakeInstruction, addressOf, leaveInstruction, sendSolProblem, sendSolTransaction, stakeTopUp, transactionOf, withdrawStakeInstruction } from "../tx";

type Role = "keeper" | "indexer";
const an = (role: Role) => (role === "indexer" ? "an indexer" : "a keeper");
// Exact, to the lamport: these are amounts a wallet is about to send.
const solOf = (lamports: number | bigint) => `${(Number(lamports) / 1e9).toFixed(9).replace(/0+$/, "").replace(/\.$/, "")} SOL`;

/** How long the protocol makes a leaving operator wait for its stake, on this build:
 *  7 days; a tenth of that at 10x; 5 seconds on the 60-second test build. */
export const stakeWait = (windowSecs: number) => (windowSecs <= 120 ? "5 seconds" : span((7 * 86_400 * windowSecs) / 10_800));
/** How long a keeper that joins after Genesis has started seasons before it serves (28B):
 *  14 days, at the build's own speed. */
export const seasoningWait = (windowSecs: number) => (windowSecs <= 120 ? "24 seconds" : span((14 * 86_400 * windowSecs) / 10_800));

/** Copies text. Browsers only allow the easy way on https or on the machine itself; on a
 *  home-network address the old way is used; failing both, the text is left selected. */
async function copy(text: string, box: HTMLElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    const t = document.createElement("textarea");
    t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(t);
    if (ok) return true;
  } catch { /* fall through */ }
  if (box) { const r = document.createRange(); r.selectNodeContents(box); const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(r); }
  return false;
}

/** Lines to paste into a terminal, with a copy button. */
export function Cmd({ lines, label }: { lines: string[]; label: string }) {
  const [said, say] = useState("");
  const [box, setBox] = useState<HTMLElement | null>(null);
  useEffect(() => { if (!said) return; const t = setTimeout(() => say(""), 2500); return () => clearTimeout(t); }, [said]);
  return (
    <div className="cmd">
      <pre ref={setBox} aria-label={label}>{lines.join("\n")}</pre>
      <button className="btn btn-g sm" onClick={async () => say((await copy(lines.join("\n"), box)) ? "Copied" : "Selected - press Ctrl+C")}>
        {said === "Copied" && <Icon name="check" size={14} />}{said || "Copy"}
      </button>
    </div>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <div className="ostep">
      <div className={done ? "ostepn done" : "ostepn"}>{done ? <Icon name="check" size={14} /> : n}</div>
      <div className="col" style={{ gap: 10, minWidth: 0 }}><h4>{title}</h4>{children}</div>
    </div>
  );
}

/** "Become a keeper / an indexer": the three steps. */
export function Become({ role, ops }: { role: Role; ops: Operator[] }) {
  const d = useData();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState<{ to: string; lamports: bigint } | null>(null);
  const dlPoll = usePoll<Download>(open ? "/api/download" : null, 60_000);
  const dl = dlPoll.data;
  const plan = usePoll<OperatorPlan>(open ? `/api/operator-plan?role=${role}` : null, 15_000).data;
  const to = addressOf(text);
  const target = usePoll<WalletView>(open && to ? `/api/wallet?address=${to.toBase58()}` : null, 3000).data;

  // Only where the page's wallet can act (a practice chain today; a real wallet on devnet).
  if (!canAct(d.practice, "send SOL")) return <NeedsWallet>Connect a wallet to stake and become {an(role)}</NeedsWallet>;
  if (!open) return <button className="btn btn-p block lg" onClick={() => setOpen(true)}><Icon name="plus" size={16} />Become {an(role)}</button>;

  // The operator reports to the results server (21A): its own address when the page is hosted elsewhere (52A).
  const site = API_BASE ? API_BASE.replace(/\/+$/, "") : window.location.origin;
  const op = to ? ops.find((o) => o.address === to.toBase58()) : undefined;
  const held = target && to && target.address === to.toBase58() ? BigInt(target.sol) : null;
  const need = plan && held !== null ? BigInt(plan.total) - held : null;
  const why = !to ? (text.trim() ? "That isn't a Solana address." : "") : to.toBase58() === d.own ? "That is your wallet's own address. Paste the signing address the machine printed." : "";
  return (
    <div className="osteps">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <span className="sec">Become {an(role)}</span>
        <button className="btn btn-g sm" onClick={() => setOpen(false)} aria-label="Close these steps"><Icon name="x" size={14} /></button>
      </div>
      <p className="small ink2">
        {role === "keeper" ? "A keeper" : "An indexer"} is a program that runs around the clock on a machine of yours. Your wallet stakes for it and is the only one that can take the stake back out;
        the machine never sees your wallet's key.
      </p>

      <Step n={1} title="Get the operator software onto the machine">
        {!dl && dlPoll.error ? <p className="small ink2">The operator download isn't offered on the public site yet; it opens with the testers' piece.</p> : !dl ? <p className="small muted">Reading…</p> : !dl.file ? <p className="small ink2">This site hasn't built its download yet.</p> : (
          <>
            <p className="small ink2">For Linux (x86_64; also inside WSL on Windows). On the machine, in a terminal:</p>
            <Cmd label="Download and install" lines={[
              `curl -fsSLO ${site}/download/${dl.file}`,
              `echo "${dl.sha256}  ${dl.file}" | sha256sum -c -`,
              `tar xzf ${dl.file}`,
              `sudo ./ziran-operator/install.sh --site ${site}`,
            ]} />
            <p className="small muted">
              <a className="cy" href={at(`/download/${dl.file}`)}>Or download it here</a> ({amount((dl.bytes ?? 0) / 1e6)} MB, version <span className="num">{dl.version}</span>).
              The second line checks the file against this checksum: <span className="num osum">{dl.sha256}</span>. Source code: published at launch.
            </p>
          </>
        )}
      </Step>

      <Step n={2} title={`Set up your ${role} there`}>
        {!d.own ? (
          <button className="btn btn-p" onClick={() => d.openSheet(true)}><Icon name="wallet" size={16} />{d.signing === "wallet" ? "Connect your wallet first" : "Create a practice wallet first"}</button>
        ) : (
          <>
            <p className="small ink2">This command carries your wallet's address (not its key). It makes the {role}'s own signing key, locks it to that machine, starts it, and prints its <b>signing address</b>.</p>
            <Cmd label={`Set up the ${role}`} lines={[`sudo ziran-operator join ${role} --owner ${d.own}`]} />
            {role === "indexer" && (
              <p className="small ink2">
                It also asks once for <b>that machine's address</b>. Keepers read an indexer's reports over the network, so the machine needs an address they can reach, with the indexer's port open to it
                (the command shows the port; the first indexer uses 8765). At home that usually means forwarding the port on your router. The indexer records the address on the chain itself.
                One that can't be reached still runs, but no keeper reads it - this page says so under "Your indexers".
              </p>
            )}
            {!d.isOwn && <p className="small muted">The owner will be your {d.ownWord} <span className="num">{shortKey(d.own)}</span>, not the wallet you are watching.</p>}
          </>
        )}
      </Step>

      <Step n={3} title="Fund it from your wallet" done={!!op && op.owner === d.own}>
        <p className="small ink2">Paste the signing address the machine printed. Your {role} registers itself within seconds of this arriving, with your wallet as its owner.</p>
        <input className="txt num" placeholder={`Your ${role}'s signing address`} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Your ${role}'s signing address`} />
        {why && <span className="small down" role="alert">{why}</span>}
        {plan && (
          <div className="rows">
            <div className="row"><span className="k">Stake required today <span className="muted">· returns when you leave</span></span><span className="num">{solOf(plan.stake)}</span></div>
            <div className="row"><span className="k">Deposits for its records</span><span className="num">{solOf(plan.deposits)}</span></div>
            <div className="row"><span className="k">Running money for fees <span className="muted">· {plan.measured ? "about 30 days at this chain's measured rate" : "the least asked"}</span></span><span className="num">{solOf(plan.running)}</span></div>
            {role === "keeper" && <div className="row"><span className="k">Working money <span className="muted">· deposits a keeper fronts and gets back</span></span><span className="num">{solOf(plan.working)}</span></div>}
            <div className="row"><span className="k"><b>In all</b></span><span className="num"><b>{solOf(plan.total)}</b></span></div>
            {to && !why && <div className="row"><span className="k">That address holds</span><span className="num">{held === null ? "…" : solOf(held)}</span></div>}
          </div>
        )}
        {to && !why && plan && held !== null && (
          op ? (
            op.owner === d.own
              ? <Note icon="check">Registered: your {role} is {op.status}, with {solOf(BigInt(op.stake))} staked. It is listed under "Your {role}s".</Note>
              : <div className="note bad" role="alert"><Icon name="alert" size={16} /><span>That address is already {an(role)} owned by another wallet ({shortKey(op.owner)}). Don't send to it.</span></div>
          ) : need !== null && need >= BigInt(MIN_SEND_LAMPORTS) ? (
            <Gate what={`fund your ${role}`} needs={need + BigInt(SIGNATURE_FEE)}>
              <button className="btn btn-p block lg" onClick={() => setSending({ to: to.toBase58(), lamports: need })}><Icon name="arrowr" size={16} />Send {solOf(need)} to your {role}</button>
            </Gate>
          ) : (
            <Note>It holds what it needs. Waiting for it to register itself… (on the machine: <span className="num">sudo ziran-operator status</span>)</Note>
          )
        )}
      </Step>

      {sending && d.own && (
        <Confirm
          title={`Fund your ${role}`}
          leaves={[["SOL sent", solOf(sending.lamports)], ["Transaction fee", solOf(SIGNATURE_FEE)]]}
          arrivesHead="Arrives at your operator's signing address"
          arrives={[[sending.to, solOf(sending.lamports)]]}
          note={`Check the address against what the machine printed: a send can't be undone. The stake part (${plan ? solOf(plan.stake) : "…"}) returns to your wallet when you leave and withdraw.`}
          done={`Sent. Your ${role} registers itself in a few seconds.`}
          run={() => signAndSend((info) => sendSolTransaction(new PublicKey(d.own!), new PublicKey(sending.to), sending.lamports, info.blockhash))}
          close={() => setSending(null)}
        />
      )}
    </div>
  );
}

/** The operators the shown wallet owns, with what their owner can do. */
export function Mine({ role, ops, windowSecs, required }: { role: Role; ops: Operator[]; windowSecs: number; required?: string }) {
  const d = useData();
  const [act, setAct] = useState<{ kind: "leave" | "withdraw" | "send" | "stake"; op: Operator; lamports?: bigint } | null>(null);
  const [topUp, setTopUp] = useState<{ address: string; text: string } | null>(null);
  const mine = d.watched ? ops.filter((o) => o.owner === d.watched) : [];
  // (A confirmation stays open after its operator has gone from the list - a withdrawn one does.)
  if (!mine.length && !act) return null;
  const can = d.isOwn && !!d.own && !!d.practice?.actions.includes(`leave as ${role}`);
  // 75A: adding to a stake, where this site passes it on.
  const canStake = d.isOwn && !!d.own && !!d.practice?.actions.includes(`add ${role} stake`);
  const need = required ? BigInt(required) : null;
  const own = d.own ? new PublicKey(d.own) : null;
  const held = BigInt(d.ownWallet?.sol ?? "0");
  return (
    <div className="col" style={{ gap: 12 }}>
      {mine.length > 0 && <span className="sec">{d.isOwn ? "Your" : "This wallet's"} {role}{mine.length === 1 ? "" : "s"}</span>}
      {mine.map((o) => {
        const left = o.unlocksAt - d.now;
        const low = o.status === "active" && Number(o.balance) < 50_000_000;
        const amountTyped = topUp?.address === o.address && /^\d*\.?\d{0,9}$/.test(topUp.text.trim()) && topUp.text.trim() !== "" && topUp.text.trim() !== "." ? BigInt(Math.round(Number(topUp.text) * 1e9)) : null;
        const sendWhy = own && amountTyped !== null ? sendSolProblem(own, new PublicKey(o.address), amountTyped, held) : "";
        // 75A/75B: short of the requirement - the program's mark, or plainly below it before
        // anyone has had the program look - and how long its pay lasts.
        const short = o.status === "active" && need !== null && BigInt(o.stake) < need;
        const stopsIn = short && o.payStopsAt ? o.payStopsAt - d.now : null;
        const topUp75 = short && need !== null ? stakeTopUp(BigInt(o.stake), need) : BigInt(0);
        return (
          <div className="omine" key={o.address}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span className="num" title={o.address}>{shortKey(o.address)}{o.onDuty && o.status === "active" && <> <span className="tag c">on duty</span></>}</span>
              {o.status === "active" ? <span className="tag g"><Icon name="check" size={12} />Active</span> : o.status === "unstaking" ? <span className="tag w">Left · stake waiting</span> : <span className="tag r">{o.status === "slashed" ? "Slashed · stake lost" : o.status}</span>}
            </div>
            <div className="rows">
              <div className="row"><span className="k">Staked</span><span className="num">{solOf(BigInt(o.stake))}</span></div>
              <div className="row"><span className="k">Its signing key holds</span><span className="num">{solOf(BigInt(o.balance))}{low && <> <span className="tag w">low</span></>}</span></div>
              {o.status === "active" && <div className="row"><span className="k">Last heartbeat · {o.kind === "indexer" ? "uptime for pay" : "uptime"}</span><span className="num">{o.heartbeatAgo <= 0 ? "this period" : ago(o.heartbeatAgo)} · {o.uptime.toFixed(1)}%</span></div>}
              {o.kind === "keeper" && o.status === "active" && o.stoodDown && <div className="row"><span className="k">Stood down · no heartbeat for 8 periods in a row</span><span className="num"><span className="tag r">off the duty list until it runs again</span></span></div>}
              {o.kind === "keeper" && o.status === "active" && o.seasoned === false && !o.stoodDown && <div className="row"><span className="k">Seasoning · joins the duty list, and is paid, after {seasoningWait(windowSecs)}</span><span className="num">{o.seasonsIn ? `in ${duration(o.seasonsIn)}` : "once its uptime is at 90%"}</span></div>}
              {o.kind === "indexer" && o.status === "active" && <div className="row"><span className="k">Reached by keepers · counts for pay</span><span className="num">{o.reachedNow ? "this period" : `${o.marksNow ?? 0} marked so far`}{!o.reachedNow && !o.reachedBefore && <> <span className="tag w">not last period</span></>}</span></div>}
              {o.kind === "indexer" && !!o.strikes && <div className="row"><span className="k">Strikes for false reports</span><span className="num"><span className="tag r">{o.strikes} of 3</span></span></div>}
              {o.kind === "indexer" && o.status === "active" && <div className="row"><span className="k">Read by keepers</span><span className="num">{!o.readable ? "checking…" : o.readable.ok ? <>at {o.endpoint}</> : <span className="tag r"><Icon name="alert" size={12} />Not being read</span>}</span></div>}
              {o.status === "unstaking" && <div className="row"><span className="k">Stake can be withdrawn</span><span className="num">{left > 0 ? `in ${countdown(left)}` : "now"}</span></div>}
            </div>
            {short && need !== null && (
              <div className="note bad" role="alert">
                <Icon name="alert" size={16} />
                <span>
                  Stake short: {solOf(BigInt(o.stake))} staked, {solOf(need)} required now (it rises with the protocol's assets).{" "}
                  {stopsIn === null ? "Its pay stops 14 days after the keepers mark it short, unless the stake is topped up." : stopsIn > 0 ? <>Its pay stops in <b>{stopsIn > 7200 ? duration(stopsIn) : countdown(stopsIn)}</b> unless the stake is topped up.</> : <b>Its pay has stopped until the stake is topped up.</b>}
                  {" "}Topping up to the requirement plus 10% takes {solOf(topUp75)}; it comes back to the owner's wallet with the rest of the stake on leaving.
                </span>
              </div>
            )}
            {o.kind === "indexer" && o.status === "active" && o.readable && !o.readable.ok && (
              <p className="small" style={{ color: "#E5534B" }}>
                Keepers can't read this indexer: {o.readable.why}. It still heartbeats, but its reports aren't used until this is fixed.
                On its machine, <span className="num">sudo ziran-operator status</span> shows the same, and <span className="num">sudo ziran-operator address &lt;its address&gt;</span> changes the address it records.
              </p>
            )}
            {can && own && (
              topUp?.address === o.address ? (
                <form style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }} onSubmit={(e) => { e.preventDefault(); if (sendWhy === null && amountTyped !== null) { setAct({ kind: "send", op: o, lamports: amountTyped }); setTopUp(null); } }}>
                  <input className="txt num" style={{ flex: 1, minWidth: 110 }} inputMode="decimal" placeholder="SOL" value={topUp.text} onChange={(e) => setTopUp({ address: o.address, text: e.target.value })} aria-label="SOL to send to its signing key" autoFocus />
                  <button className="btn btn-p sm" disabled={sendWhy !== null || amountTyped === null}>Review</button>
                  <button type="button" className="btn btn-g sm" onClick={() => setTopUp(null)}>Cancel</button>
                  {sendWhy && <span className="small down" role="alert" style={{ flexBasis: "100%" }}>{sendWhy}</span>}
                </form>
              ) : (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {short && canStake && topUp75 > BigInt(0) && <button className="btn btn-p sm" disabled={held < topUp75 + BigInt(SIGNATURE_FEE)} title={held < topUp75 + BigInt(SIGNATURE_FEE) ? `This wallet holds ${solOf(held)}` : undefined} onClick={() => setAct({ kind: "stake", op: o, lamports: topUp75 })}>Add {solOf(topUp75)} to its stake</button>}
                  {o.status === "active" && <button className="btn btn-g sm" onClick={() => setTopUp({ address: o.address, text: "0.5" })}>Send it more SOL</button>}
                  {o.status === "active" && <button className="btn btn-g sm warn" onClick={() => setAct({ kind: "leave", op: o })}>Leave</button>}
                  {o.status === "unstaking" && <button className="btn btn-p sm" disabled={left > 0} onClick={() => setAct({ kind: "withdraw", op: o })}>Withdraw stake</button>}
                </div>
              )
            )}
            {!can && d.isOwn && <span className="small muted">Leaving and withdrawing aren't open on this site.</span>}
          </div>
        );
      })}
      {act && own && act.kind === "send" && (
        <Confirm
          title={`Send your ${role} more SOL`}
          leaves={[["SOL sent", solOf(act.lamports!)], ["Transaction fee", solOf(SIGNATURE_FEE)]]}
          arrivesHead="Arrives at its signing address"
          arrives={[[act.op.address, solOf(act.lamports!)]]}
          note="This tops up the money it pays its fees and deposits from. It isn't added to the stake."
          done="Sent."
          run={() => signAndSend((info) => sendSolTransaction(own, new PublicKey(act.op.address), act.lamports!, info.blockhash))}
          close={() => setAct(null)}
        />
      )}
      {act && own && act.kind === "stake" && (
        <Confirm
          title={`Add to your ${role}'s stake`}
          leaves={[["Added to its stake", solOf(act.lamports!)], ["Transaction fee", solOf(SIGNATURE_FEE)]]}
          arrivesHead="Its stake"
          arrives={[["Now", solOf(BigInt(act.op.stake))], ["After", solOf(BigInt(act.op.stake) + act.lamports!)], ["Required now", need !== null ? solOf(need) : "—"]]}
          note="The stake isn't spent: it comes back to this wallet when you leave and withdraw. Topped up past the requirement, the stake-short mark is cleared and its pay carries on."
          done="Added. The stake-short mark is cleared."
          run={() => signAndSend((info) => transactionOf(addStakeInstruction(info.programs, role, own, new PublicKey(act.op.address), act.lamports!), own, info.blockhash))}
          close={() => setAct(null)}
        />
      )}
      {act && own && act.kind === "leave" && (
        <Confirm
          title={`Leave as ${role}`}
          leaves={[["Transaction fee", solOf(SIGNATURE_FEE)]]}
          arrivesHead="What happens"
          arrives={[["Comes off the active list", "at once"], ["Earns", "no more pay"], [`Its stake of ${solOf(BigInt(act.op.stake))}`, `can be withdrawn after ${stakeWait(windowSecs)}`]]}
          warn={`Leaving can't be undone: ${shortKey(act.op.address)} stops being ${an(role)}. To take part again you set up a new one.`}
          twice="Yes, leave"
          done={`Left. The stake can be withdrawn after ${stakeWait(windowSecs)}.`}
          run={() => signAndSend((info) => transactionOf(leaveInstruction(info.programs, role, own, new PublicKey(act.op.address), info.lastKeeper ? new PublicKey(info.lastKeeper) : null), own, info.blockhash))}
          close={() => setAct(null)}
        />
      )}
      {act && own && act.kind === "withdraw" && (
        <Confirm
          title={`Withdraw your ${role}'s stake`}
          leaves={[["Transaction fee", solOf(SIGNATURE_FEE)]]}
          arrives={[["The stake", solOf(BigInt(act.op.stake))], ["Its record's deposit", role === "indexer" ? "about 0.006 SOL" : "about 0.002 SOL"]]}
          note={<>Afterwards, on its machine, <span className="num">sudo ziran-operator remove &lt;its name&gt;</span> sends what its signing key still holds ({solOf(BigInt(act.op.balance))}) to this wallet and removes the key.</>}
          done="Withdrawn. Now finish on its machine: sudo ziran-operator remove <its name>"
          run={() => signAndSend((info) => transactionOf(withdrawStakeInstruction(info.programs, role, own, new PublicKey(act.op.address)), own, info.blockhash))}
          close={() => setAct(null)}
        />
      )}
    </div>
  );
}
