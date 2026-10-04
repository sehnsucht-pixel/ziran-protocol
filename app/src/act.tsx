// Acting with the practice wallet (step 6b-ii-a): the gate in front of every action, the
// confirmation step (UUUUUUUUU), and sending a signed transaction through the results
// server's one narrow route (PPPPPPPPP).
//
// Every action goes the same way: the page builds the transaction (tx.ts), a sheet shows
// what will leave the wallet and what will arrive, and only "Sign and send" signs it -
// the step a real wallet's approval window will take over on devnet and mainnet.

import { useEffect, useState, type ReactNode } from "react";
import type { Transaction } from "@solana/web3.js";
import { get, post, type PracticeInfo, type Sent } from "./api";
import { useData } from "./data";
import { amount, shortKey, units } from "./format";
import { Icon, NeedsWallet } from "./ui";
import { signWithPracticeWallet } from "./wallet";

const base64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

/** Builds with a fresh blockhash, signs with the practice wallet, and sends. Resolves when
 *  the chain has confirmed it; throws the server's (or the chain's) refusal in plain words. */
export async function signAndSend(build: (info: PracticeInfo & { blockhash: string }) => Transaction): Promise<Sent> {
  const info = await get<PracticeInfo>("/api/practice");
  if (!info.practice || !info.blockhash) throw new Error("This isn't a practice chain: the practice wallet can't be used here.");
  const signed = signWithPracticeWallet(build({ ...info, blockhash: info.blockhash }));
  return post<Sent>("/api/send", { tx: base64(signed) });
}

/**
 * What stands in front of an action. Shows, in order: a locked button where there is no
 * practice chain; "create a practice wallet"; "you're watching another wallet"; "get
 * practice SOL first"; and otherwise the action's own button (`children`).
 * `what` finishes the sentence "... to <what>"; `needs` is the SOL the action takes.
 */
export function Gate({ what, needs, children }: { what: string; needs?: bigint; children: ReactNode }) {
  const d = useData();
  if (!d.practice?.practice || !d.practice.actions.length) return <NeedsWallet>Connect a wallet to {what}</NeedsWallet>;
  const open = (label: string, icon = "wallet") => (
    <button className="btn btn-p block lg" onClick={() => d.openSheet(true)}><Icon name={icon} size={16} />{label}</button>
  );
  if (!d.own) return open(`Create a practice wallet to ${what}`);
  if (!d.isOwn) return open(`You're watching ${shortKey(d.watched ?? "")} — switch to your practice wallet to ${what}`, "eye");
  if (!d.ownWallet) return <button className="btn btn-d block lg" disabled>Reading your wallet…</button>;
  if (needs !== undefined && BigInt(d.ownWallet.sol) < needs) {
    return open(`Get practice SOL to ${what} (needs ${amount(Number(needs) / 1e9)}, you hold ${amount(units(d.ownWallet.sol, 9))})`);
  }
  return <>{children}</>;
}

/**
 * The confirmation step: what leaves the wallet, what arrives, what it costs - then
 * "Sign and send". Stays open to say how it went.
 */
export function Confirm({ title, leaves, arrives, arrivesHead, warn, twice, note, done, run, close }: {
  title: string;
  /** What leaves the wallet: [what, how much]. */
  leaves: [string, string][];
  arrives: [string, string][];
  /** The heading over `arrives`, when it isn't this wallet that receives ("You receive"). */
  arrivesHead?: string;
  /** Something to think twice about (YYYYYYYYY: a swap that moves the price a lot). It warns; it doesn't block. */
  warn?: string;
  /** For something that can't be taken lightly (IIIIIIIIII: a wind-down proposal): "Sign and
   *  send" must be pressed twice, and after the first press the button says this instead. */
  twice?: string;
  note?: ReactNode;
  /** Said when it went through. */
  done: string;
  run: () => Promise<Sent>;
  close: () => void;
}) {
  const d = useData();
  const [state, set] = useState<{ at: "ask" | "sending" | "done" | "failed"; text?: string; signature?: string }>({ at: "ask" });
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === "Escape" && state.at !== "sending") close(); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [close, state.at]);
  const [armed, arm] = useState(false);
  const go = async () => {
    if (twice && !armed) return arm(true);
    set({ at: "sending" });
    try {
      const sent = await run();
      d.refresh();
      set({ at: "done", signature: sent.signature });
    } catch (e: any) {
      set({ at: "failed", text: String(e?.message ?? e) });
    }
  };
  const list = (head: string, rows: [string, string][]) => (
    <div>
      <div className="sec" style={{ marginBottom: 6 }}>{head}</div>
      <div className="rows">{rows.map(([k, v]) => <div className="row" key={k}><span className="k">{k}</span><span className="num">{v}</span></div>)}</div>
    </div>
  );
  return (
    <div className="scrim" onClick={(e) => { if (e.target === e.currentTarget && state.at !== "sending") close(); }}>
      <div className="sheet" role="dialog" aria-label={title}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h2 style={{ fontSize: 20, fontWeight: 500 }}>{title}</h2>
          <span className="ptag">Practice</span>
        </div>
        <p className="small ink2">From your practice wallet <span className="num">{shortKey(d.own ?? "")}</span>. Nothing is sent until you press Sign and send.</p>
        {list("Leaves your wallet", leaves)}
        {list(arrivesHead ?? "You receive", arrives)}
        {warn && state.at !== "done" && <div className="note bad" role="alert"><Icon name="alert" size={16} /><span>{warn}</span></div>}
        {note && <p className="small muted">{note}</p>}
        {state.at === "failed" && <div className="note" role="alert"><Icon name="alert" size={16} /><span><b>Not done.</b> {state.text}</span></div>}
        {state.at === "done" && <div className="note" role="status"><Icon name="check" size={16} /><span><b>{done}</b> <span className="num muted">Transaction {shortKey(state.signature ?? "")}</span></span></div>}
        {state.at === "done"
          ? <button className="btn btn-p block lg" onClick={close}>Done</button>
          : (
            <div style={{ display: "flex", gap: 10 }}>
              <button className="btn btn-g" style={{ flex: 1 }} onClick={close} disabled={state.at === "sending"}>Cancel</button>
              <button className="btn btn-p" style={{ flex: 2 }} onClick={go} disabled={state.at === "sending"}>
                {state.at === "sending" ? "Sending…" : state.at === "failed" ? "Try again" : twice && armed ? twice : "Sign and send"}
              </button>
            </div>
          )}
      </div>
    </div>
  );
}
