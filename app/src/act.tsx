// Acting with the page's wallet (step 6b-ii-a; real wallets since 51B-51D): the gate in
// front of every action, the confirmation step (UUUUUUUUU), and sending a signed
// transaction through the results server's one narrow route (PPPPPPPPP, 51C).
//
// Every action goes the same way: the page builds the transaction (tx.ts), a sheet shows
// what will leave the wallet and what will arrive, and "Sign and send" signs it - with the
// practice wallet on a practice chain, or by asking the connected wallet on devnet, whose
// own window shows the transaction again for its owner to approve.

import { useEffect, useState, type ReactNode } from "react";
import type { Transaction } from "@solana/web3.js";
import { get, post, type PracticeInfo, type Sent } from "./api";
import { useData } from "./data";
import { amount, shortKey, units } from "./format";
import { Icon, NeedsWallet } from "./ui";
import { signWithPracticeWallet } from "./wallet";
import { signWithRealWallet } from "./realwallet";

const base64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

/** Builds with a fresh blockhash, signs with the page's wallet, and sends. Resolves when
 *  the chain has confirmed it; throws the server's (or the chain's, or the wallet's) refusal
 *  in plain words. */
export async function signAndSend(build: (info: PracticeInfo & { blockhash: string }) => Transaction): Promise<Sent> {
  const info = await get<PracticeInfo>("/api/practice");
  const signing = info.signing ?? (info.practice ? "practice" : null);
  if (!signing || !info.blockhash) throw new Error("Nothing can be sent from this page on this network: it only reads.");
  const tx = build({ ...info, blockhash: info.blockhash });
  const signed = signing === "practice" ? signWithPracticeWallet(tx) : await signWithRealWallet(tx);
  return post<Sent>("/api/send", { tx: base64(signed) });
}

/** Whether the page's wallet can do `action` here at all (a practice chain, or devnet with a real wallet). */
export const canAct = (info: PracticeInfo | null, action: string): boolean => !!info && !!(info.signing ?? (info.practice ? "practice" : null)) && info.actions.includes(action);

/**
 * What stands in front of an action. Shows, in order: a locked button where there is no
 * practice chain; "create a practice wallet"; "you're watching another wallet"; "get
 * practice SOL first"; and otherwise the action's own button (`children`).
 * `what` finishes the sentence "... to <what>"; `needs` is the SOL the action takes.
 */
export function Gate({ what, needs, children }: { what: string; needs?: bigint; children: ReactNode }) {
  const d = useData();
  if (!d.signing || !d.practice?.actions.length) return <NeedsWallet>Connect a wallet to {what}</NeedsWallet>;
  const open = (label: string, icon = "wallet") => (
    <button className="btn btn-p block lg" onClick={() => d.openSheet(true)}><Icon name={icon} size={16} />{label}</button>
  );
  const real = d.signing === "wallet";
  if (!d.own) return open(real ? `Connect a wallet to ${what}` : `Create a practice wallet to ${what}`);
  if (!d.isOwn) return open(`You're watching ${shortKey(d.watched ?? "")} — switch to your ${d.ownWord} to ${what}`, "eye");
  if (!d.ownWallet) return <button className="btn btn-d block lg" disabled>Reading your wallet…</button>;
  if (needs !== undefined && BigInt(d.ownWallet.sol) < needs) {
    return open(`Get ${real ? "devnet" : "practice"} SOL to ${what} (needs ${amount(Number(needs) / 1e9)}, you hold ${amount(units(d.ownWallet.sol, 9))})`);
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
          <span className="ptag">{d.signing === "wallet" ? "Devnet" : "Practice"}</span>
        </div>
        <p className="small ink2">
          From your {d.signing === "wallet" ? `wallet${d.real.wallet ? ` (${d.real.wallet.name})` : ""}` : "practice wallet"} <span className="num">{shortKey(d.own ?? "")}</span>.
          {d.signing === "wallet" ? " Sign and send opens your wallet, which shows the transaction again; nothing is sent until you approve it there." : " Nothing is sent until you press Sign and send."}
        </p>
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
                {state.at === "sending" ? (d.signing === "wallet" ? "Approve in your wallet…" : "Sending…") : state.at === "failed" ? "Try again" : twice && armed ? twice : "Sign and send"}
              </button>
            </div>
          )}
      </div>
    </div>
  );
}
