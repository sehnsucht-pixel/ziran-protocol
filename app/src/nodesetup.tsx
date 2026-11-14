// Your own node, set up in the page (136B): paste an address, test it, save it here. Shown in
// the wallet panel, and in place of Start on Mint, Mine and Community's helper until set.
import { useState } from "react";
import { WALLET_CHAIN } from "./buildenv";
import { shownRpc } from "./build";
import { ownNode } from "./chain";
import { forgetNode, saveNode, testNode, type NodeTest } from "./ownnode";
import { browserStore } from "./proofstore";
import { Note } from "./ui";

const network = WALLET_CHAIN.endsWith("mainnet") ? "mainnet" : "devnet";

export function NodeSetup() {
  const own = ownNode();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<NodeTest | null>(null);
  const [editing, setEditing] = useState(false);
  const save = () => { saveNode(browserStore(), WALLET_CHAIN, url); location.reload(); };
  if (own && !editing) {
    return (
      <div className="rows">
        <div className="row"><span className="k">Your node</span><span className="num" style={{ fontSize: 13 }}>{shownRpc(own)}</span></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          <button className="btn btn-g" style={{ minHeight: 32, padding: "0 10px", fontSize: 13 }} onClick={() => setEditing(true)}>Change</button>
          <button className="btn btn-g" style={{ minHeight: 32, padding: "0 10px", fontSize: 13 }} onClick={() => { forgetNode(browserStore(), WALLET_CHAIN); location.reload(); }}>Remove - look only</button>
        </div>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <p className="small muted" style={{ margin: 0 }}>
        Making tickets, mining and helping need your own chain node: the site keeps none for its visitors. Get a free one - sign up with a provider such as
        Helius or QuickNode, make a {network} endpoint, and paste its https:// address here. It stays in this browser only. Free plans have a monthly limit
        (Helius's was about 1 million credits a month when this was written - check their page); Community's Health card shows what your mining uses,
        and mining all day usually needs more than a free plan.
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input type="url" value={url} onChange={(e) => { setUrl(e.target.value); setTest(null); }} placeholder={`https://… (a ${network} endpoint)`} aria-label="Your node's address"
          style={{ flex: "1 1 260px", minHeight: 36, background: "transparent", color: "inherit", border: "1px solid var(--line, #333)", borderRadius: 8, padding: "0 10px", font: "13px 'Geist Mono', monospace" }} />
        <button className="btn btn-g" disabled={busy || !url.trim()} onClick={async () => { setBusy(true); setTest(await testNode(url)); setBusy(false); }}>{busy ? "Testing…" : "Test"}</button>
        {own && <button className="btn btn-g" onClick={() => setEditing(false)}>Cancel</button>}
      </div>
      {test && !test.ok && <p className="small" role="status" style={{ margin: 0 }}>{test.problem}</p>}
      {test?.ok && (
        <>
          <p className="small" role="status" style={{ margin: 0 }}>
            It answers.{" "}
            {test.nftLookup ? "It has the NFT lookup too, so it can do everything." : "It doesn't have the NFT lookup (getAssetsByOwner): it works for tickets, but can't list your NFTs, so you can't mine with it. Helius has the lookup; another provider may need it added."}
          </p>
          <div><button className="btn btn-p" onClick={save}>Save and reload</button></div>
        </>
      )}
    </div>
  );
}

/** In place of Start, until your own node is set (136B). */
export function NodeNeeded({ what }: { what: string }) {
  return (
    <Note icon="info">
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <span>{what} needs your own node. Without one, the site only looks, through the chain's public node.</span>
        <NodeSetup />
      </div>
    </Note>
  );
}
