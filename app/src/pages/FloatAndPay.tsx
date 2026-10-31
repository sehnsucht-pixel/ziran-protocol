// Two cards for the Keepers page (site and wallets, piece 2: 52G, 52H; dev, 2026-10-23):
// giving SOL to the deposit float, and whether operating is paying.

import { useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Confirm, Gate, canAct, signAndSend } from "../act";
import type { OperatorPnlView } from "../api";
import { OperatorPnlTable } from "../components/OperatorPnl";
import { useData, usePoll } from "../data";
import { coversText } from "../float";
import { toUnits } from "../math";
import { sol } from "../format";
import { SIGNATURE_FEE, sendSolProblem, sendSolTransaction } from "../tx";
import { Icon, Note, Row } from "../ui";

const solOf = (lamports: bigint) => `${(Number(lamports) / 1e9).toFixed(9).replace(/0+$/, "").replace(/\.$/, "")} SOL`;

/** 52G: the deposit float, and giving to it. A gift is a plain SOL transfer to the float's
 *  address: nothing in any program takes SOL out of it except the rent of keepers' records,
 *  which comes back to it when they close. */
export function FloatCard() {
  const d = useData();
  const f = d.s?.treasury?.float;
  const [text, setText] = useState("");
  const [giving, setGiving] = useState<bigint | null>(null);
  if (!f) return null;
  const balance = BigInt(f.balance);
  const lamports = toUnits(text, 9);
  const to = f.address ? new PublicKey(f.address) : null;
  const problem = !text.trim() || !d.own || !d.ownWallet || !to ? null
    : lamports === null ? "That isn't an amount."
    : sendSolProblem(new PublicKey(d.own), to, lamports, BigInt(d.ownWallet.sol));
  return (
    <section className="card col" style={{ gap: 14 }}>
      <div className="ch"><h3>The deposit float</h3></div>
      <p className="small ink2">
        Keepers open records on the chain for every wallet in a window - its tally and its payout record (and, in windows counted one transaction at a time, one for every transaction) - and each record holds a little SOL as rent.
        The float pays that rent so operators don't have to, and gets it back when each record closes. It is filled from blessings before they are paired - and anyone can give to it.
      </p>
      <div className="rows">
        <Row k="In the float now">{sol(f.balance)} SOL</Row>
        <Row k="How far it goes">{coversText(balance, BigInt(f.busiestWindow ?? 0))}</Row>
        <Row k="Paid for records so far">{sol(f.reimbursed)} SOL <span className="muted small">· comes back as they close</span></Row>
        {f.shortfalls > 0 && <Row k="Records it couldn't cover"><span className="warn-text">{f.shortfalls}</span> <span className="muted small">· their keeper paid, and gets it back</span></Row>}
      </div>
      {to && canAct(d.practice, "send SOL") && (
        <>
          <input className="txt num" placeholder="SOL to give" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} aria-label="SOL to give to the float" />
          {problem && <span className="small down" role="alert">{problem}</span>}
          <Gate what="give to the float" needs={(lamports ?? BigInt(0)) + BigInt(SIGNATURE_FEE)}>
            <button className="btn btn-p block lg" disabled={!lamports || !!problem} onClick={() => lamports && setGiving(lamports)}>
              <Icon name="arrowr" size={16} />Give {lamports && !problem ? solOf(lamports) : ""} to the float
            </button>
          </Gate>
        </>
      )}
      {giving !== null && to && d.own && (
        <Confirm
          title="Give to the float"
          leaves={[["SOL given", solOf(giving)], ["Transaction fee", solOf(BigInt(SIGNATURE_FEE))]]}
          arrivesHead="Arrives in the deposit float"
          arrives={[[to.toBase58(), solOf(giving)]]}
          note="A gift can't be taken back, by you or anyone: the float only pays keepers' record rent, which comes back to it. It is not a stake and earns nothing."
          done="Given. Thank you - the float's balance updates within a few seconds."
          run={() => signAndSend((info) => sendSolTransaction(new PublicKey(d.own!), to, giving, info.blockhash))}
          close={() => { setGiving(null); setText(""); }}
        />
      )}
    </section>
  );
}

/** 52H: is operating paying? The same figures as the Results page's table, for everyone. */
export function OperatorPay() {
  const v = usePoll<OperatorPnlView>("/api/operator-pnl", 60_000).data;
  return (
    <section className="card">
      <div className="ch"><h3>Is operating paying?</h3>
        {v?.ready && <span className="small muted">costs from {v.reporting.keepers} keeper{v.reporting.keepers === 1 ? "" : "s"} and {v.reporting.indexers} indexer{v.reporting.indexers === 1 ? "" : "s"} reporting</span>}</div>
      {!v ? <p className="small muted">Reading…</p>
        : !v.ready || !v.pnl ? <Note>{v.why ?? "Not measured yet."} Operators' software reports its costs to the site once a minute; pay shows from the first payout day.</Note>
        : <OperatorPnlTable p={v.pnl} publicView />}
    </section>
  );
}
