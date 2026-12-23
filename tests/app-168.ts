// 168A-168D: refunds that can't be stopped silently - a refund command for the chore runner,
// the page saying a refusal, a failed read no longer blocking refunds, and transaction
// lookups that fit a node allowing only one a batch (PublicNode).
import { assert } from "chai";
import * as fs from "fs";
import { Connection, PublicKey } from "@solana/web3.js";
import { closable, ticketFate } from "../client/src/refunds";
import { isWinner } from "../client/src/puzzles";
import { batchCap, eachTransactionPage, forgetBatchCap } from "../client/src/pacing";
import { CLOSES_PER_TX, chainWords, idlPath } from "../client/bin/refund";

const pk = (n: number) => new PublicKey(Buffer.alloc(32, n));
const roll = Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
const TICKETS = 90, WINNERS = 1;
const winner = Array.from({ length: TICKETS }, (_, i) => i).find((i) => isWinner(roll, TICKETS, WINNERS, i))!;
const loser = Array.from({ length: TICKETS }, (_, i) => i).find((i) => !isWinner(roll, TICKETS, WINNERS, i))!;

const ticket = (draw: number, number: number) => ({ publicKey: pk(1), account: { owner: pk(2), payer: pk(3), draw: { toString: () => String(draw) }, position: draw % 32, number } });
const record = (draw: number, rollCaptured = true) => ({ draw: { toString: () => String(draw) }, rollCaptured, roll, tickets: TICKETS, winners: WINNERS });

describe("168A: which tickets can be refunded - the program's rules for close_ticket", () => {
  const draw = 445; // window 74 (0-based), its second draw

  it("a record moved on to a later draw: expired, refundable", () => {
    assert.equal(ticketFate(ticket(draw, loser), record(draw + 32), null), "expired");
  });
  it("its roll not in yet: waiting, not refundable", () => {
    assert.equal(ticketFate(ticket(draw, loser), record(draw, false), null), "waiting");
  });
  it("its roll in, not a winner: lost, refundable", () => {
    assert.equal(ticketFate(ticket(draw, loser), record(draw), 44), "lost");
  });
  it("a winner its wallet may still mint: won, not refundable", () => {
    assert.equal(ticketFate(ticket(draw, winner), record(draw), 44), "won");
  });
  it("a winner in a window the wallet has minted in since: lapsed, refundable", () => {
    assert.equal(ticketFate(ticket(draw, winner), record(draw), 74), "lapsed");
  });
  it("its record unread: unknown, never refunded on a guess", () => {
    assert.equal(ticketFate(ticket(draw, loser), null, 44), "unknown");
  });
  it("closable: expired, lost and lapsed only", () => {
    assert.deepEqual((["expired", "lost", "lapsed", "won", "waiting", "unknown"] as const).filter(closable), ["expired", "lost", "lapsed"]);
  });

  it("the command: five a transaction, the IDL found with or without a local build, the chain's words kept", () => {
    assert.equal(CLOSES_PER_TX, 5);
    assert.equal(idlPath((p) => p === "deploy/mainnet/ziran.json"), "deploy/mainnet/ziran.json");
    assert.equal(idlPath(() => true), "target/idl/ziran.json");
    assert.throws(() => idlPath(() => false), /no IDL found/);
    assert.equal(chainWords({ logs: ["Program log: x", "Program log: AnchorError caused by account: ticket. Error Code: NotTheOwner.", "Program X failed: custom program error: 0x1772"] }),
      "Program log: AnchorError caused by account: ticket. Error Code: NotTheOwner. | Program X failed: custom program error: 0x1772");
    assert.equal(chainWords(new Error("blockhash not found")), "blockhash not found");
  });

  it("the command refuses without its four inputs and keeps --go to send", () => {
    const src = fs.readFileSync("client/bin/refund.ts", "utf8");
    assert.include(src, "usage: refund.ts <rpc-url> <keypair.json> <program-id> <wallet> [--go]");
    assert.include(src, "keyRefusal(keyPath");
    assert.include(src, "if (!go)");
  });
});

describe("168B-168C: the page says refusals, and a failed read doesn't block refunds", () => {
  const a = fs.readFileSync("app/src/activity.tsx", "utf8");
  it("a refused refund is said, with the reason", () => {
    assert.include(a, "`Refunding - ${list.length - back} of ${list.length} refused: ${problemOf(no.error)}`");
    assert.include(a, "say(`Refunding - ${problemOf(err)}`, \"bad\")");
  });
  it("the ticket scan, the draws' reads and the last mint each fail on their own", () => {
    assert.include(a, "168C: a reading the node refuses leaves the last good list in place");
    assert.include(a, "168C: unread this pass, a ticket's draw is left undecided");
    assert.include(a, "lastMintKnown = { value: await limit(z.lastMintWindow(me)");
  });
  it("a win is only taken as lapsed when the last mint was actually read", () => {
    assert.include(a, "const lapsed = won === true && lastMintKnown !== null && !mayMintIn(");
  });
});

describe("168D: lookups fit a node allowing fewer in a batch", () => {
  afterEach(() => forgetBatchCap());
  const capError = () => new Error("400 Bad Request: {\"jsonrpc\":\"2.0\",\"error\":{\"code\":-32600,\"message\":\"Maximum number of 'getTransaction' calls in a batch request is 1. To increase limits, get a personal token here: https://www.allnodes.com/publicnode\"}}");

  it("reads PublicNode's own words", () => {
    assert.equal(batchCap(capError()), 1);
    assert.isNull(batchCap(new Error("429 Too Many Requests")));
  });

  function capped(cap: number) {
    const conn = new Connection("http://127.0.0.1:1");
    const sizes: number[] = [];
    (conn as any).getTransactions = async (s: string[]) => {
      if (s.length > cap) throw capError();
      sizes.push(s.length);
      return s.map(() => null);
    };
    return { conn, sizes };
  }

  it("asks one at a time once told, every signature still read, at the same pace", async () => {
    const { conn, sizes } = capped(1);
    const slept: number[] = [];
    const offsets: number[] = [];
    await eachTransactionPage(conn, ["a", "b", "c"], (_t, o) => { offsets.push(o); }, { sleep: async (ms) => { slept.push(ms); } });
    assert.deepEqual(sizes, [1, 1, 1]);
    assert.deepEqual(offsets, [0, 1, 2]);
    assert.deepEqual(slept, [150, 150]); // 1.5 s for 10, so 0.15 s for 1
  });

  it("remembered for the next read: no refused batch first", async () => {
    const first = capped(1);
    await eachTransactionPage(first.conn, ["a", "b"], () => {}, { sleep: async () => {} });
    let refused = 0;
    const conn = new Connection("http://127.0.0.1:1");
    (conn as any).getTransactions = async (s: string[]) => { if (s.length > 1) { refused++; throw capError(); } return s.map(() => null); };
    await eachTransactionPage(conn, ["a", "b", "c"], () => {}, { sleep: async () => {} });
    assert.equal(refused, 0);
  });

  it("a node without a cap: 10 a batch, as before", async () => {
    const { conn, sizes } = capped(100);
    await eachTransactionPage(conn, Array.from({ length: 12 }, (_, i) => `s${i}`), () => {}, { sleep: async () => {} });
    assert.deepEqual(sizes, [10, 2]);
  });
});
