// Proposals and the person running the simulation (step 6c; decisions 10P, 10T, 10U).
//
// A proposal can't wait for anyone: its voting deadline runs on the chain's clock. So
// instead of pausing, the results server sends a phone alert when a proposal opens and a
// reminder before it closes, and - during a simulation only - the simulated voters hold
// their own votes until the operator's wallet has voted or the last tenth of the voting
// period begins.
//
// "The operator's wallet" is ZIRAN_MY_WALLET in the tower's settings (/etc/ziran/ziran.env): the
// practice wallet's address. Without it the reminder always goes out and nobody waits.
//
// Everything here is plain arithmetic on what was read from the chain - no chain, no
// network - so tests/proposal-watch.ts checks every case.

/** A proposal as the results server lists it (`/api/state` proposals). */
export interface OpenProposal {
  id: number;
  /** The setting's number as text ("0" swap fee ... "6" wind-down). */
  param: string;
  value: string;
  status: string;
  createdAt: number;
  votingEndsAt: number;
}

/** Whether the operator's wallet has voted on a proposal: yes, no, or it can't
 *  (no wallet is set, it isn't blessed, or it was blessed after the proposal opened). */
export type Mine = "voted" | "not yet" | "can't vote" | "none";

/** The reminder goes out, and the simulated voters stop waiting, when this much of the
 *  voting period is left: a tenth. */
export const lastStretch = (p: { createdAt: number; votingEndsAt: number }): number => Math.max(1, Math.floor((p.votingEndsAt - p.createdAt) / 10));

const SETTINGS: Record<string, { name: string; show: (v: string) => string }> = {
  "0": { name: "Swap fee", show: (v) => `${(Number(v) / 100).toFixed(2)}%` },
  "1": { name: "Keeper stake rate", show: (v) => `${(Number(v) / 100).toFixed(2)}%` },
  "2": { name: "Indexer stake rate", show: (v) => `${(Number(v) / 100).toFixed(2)}%` },
  "3": { name: "Keeper uptime", show: (v) => `${(Number(v) / 100).toFixed(0)}%` },
  "4": { name: "Indexer uptime", show: (v) => `${(Number(v) / 100).toFixed(0)}%` },
  "5": { name: "Keepers on duty", show: (v) => v },
  "6": { name: "Wind-down", show: () => "end the protocol" },
  "7": { name: "Code upgrade", show: (v) => `program ${v}` },
  "8": { name: "Emergency code fix", show: (v) => `program ${v}` },
  "9": { name: "Freeze the code", show: () => "for good" },
};

/** "Swap fee to 0.35%", in the words the app uses. */
export function describe(p: { param: string; value: string }): string {
  const s = SETTINGS[p.param];
  return s ? `${s.name} to ${s.show(p.value)}` : `setting ${p.param} to ${p.value}`;
}

/** A length of time for a phone alert: "16.8 hours", "40 minutes", "25 seconds". */
export function howLong(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  if (s >= 5400) return `${(s / 3600).toFixed(1)} hours`;
  if (s >= 90) return `${Math.round(s / 60)} minutes`;
  return `${s} seconds`;
}

export interface ProposalAlert {
  key: string;
  title: string;
  message: string;
  priority: "default" | "high";
}

/**
 * The alerts due now. `sent` holds the keys already sent (each goes out once, ever);
 * `mine` says where the operator's wallet stands on a proposal.
 *  - when a proposal is open for voting: one alert, saying what it is and how long voting lasts;
 *  - in its last tenth: one reminder - unless the operator's wallet has already voted.
 */
export function alertsDue(proposals: OpenProposal[], now: number, sent: (key: string) => boolean, mine: (id: number) => Mine): ProposalAlert[] {
  const due: ProposalAlert[] = [];
  for (const p of proposals) {
    if (p.status !== "voting" || now >= p.votingEndsAt) continue;
    const left = p.votingEndsAt - now;
    const m = mine(p.id);
    const opened = `proposal-opened-${p.id}`, closing = `proposal-closing-${p.id}`;
    const what = `Proposal #${p.id}: ${describe(p)}.`;
    if (!sent(opened)) {
      const you = m === "can't vote" ? " Your wallet can't vote on this one: it must be blessed before a proposal opens."
        : m === "voted" ? " Your wallet has already voted." : " Vote on the Governance page.";
      due.push({ key: opened, title: m === "can't vote" || m === "voted" ? "a proposal opened" : "a proposal needs your vote", priority: "high",
        message: `${what} Voting closes in ${howLong(left)}.${you}` });
    } else if (left <= lastStretch(p) && !sent(closing) && m !== "voted" && m !== "can't vote") {
      due.push({ key: closing, title: "a vote is about to close", priority: "high",
        message: `${what} Voting closes in ${howLong(left)}${m === "not yet" ? " and your wallet hasn't voted" : ""}.` });
    }
  }
  return due;
}

/** Whether a simulated voter holds its vote on a proposal for now (10P): only while the
 *  operator's wallet could still vote and hasn't, and the last tenth hasn't begun. */
export function holdVote(p: { createdAt: number; votingEndsAt: number }, now: number, mine: Mine): boolean {
  return mine === "not yet" && now < p.votingEndsAt - lastStretch(p);
}

/** Where a wallet stands on a proposal, from its blessing and its vote receipt. */
export function standing(wallet: string | null, blessedAtSlot: number | null, proposalCreatedSlot: number, hasVoteReceipt: boolean): Mine {
  if (!wallet) return "none";
  if (hasVoteReceipt) return "voted";
  if (blessedAtSlot === null || blessedAtSlot >= proposalCreatedSlot) return "can't vote";
  return "not yet";
}

/** ZIRAN_MY_WALLET, if it is set and looks like a Solana address. */
export function myWallet(env: Record<string, string | undefined> = process.env): string | null {
  const w = (env.ZIRAN_MY_WALLET ?? "").trim();
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w) ? w : null;
}
