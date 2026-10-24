// Proposal alerts and the simulated voters' wait (daemons/src/proposalwatch.ts; step 6c,
// decisions 10P, 10T, 10U). No chain.

import { assert } from "chai";
import { OpenProposal, alertsDue, describe as say, holdVote, howLong, lastStretch, myWallet, standing } from "../daemons/src/proposalwatch";

// Voting at the 10x pace: 16.8 hours = 60,480 seconds; its last tenth is 6,048 seconds.
const p: OpenProposal = { id: 3, param: "0", value: "35", status: "voting", createdAt: 1_000, votingEndsAt: 61_480 };
const none = () => false;

describe("proposal alerts, and the simulated voters waiting for the operator's vote", () => {
  it("one alert when a proposal opens, saying what it is and how long voting lasts", () => {
    const due = alertsDue([p], 1_010, none, () => "not yet");
    assert.equal(due.length, 1);
    assert.equal(due[0].key, "proposal-opened-3");
    assert.equal(due[0].title, "a proposal needs your vote");
    assert.equal(due[0].message, "Proposal #3: Swap fee to 0.35%. Voting closes in 16.8 hours. Vote on the Governance page.");
    // Once sent, never again - and nothing more until the last tenth.
    const sent = new Set(["proposal-opened-3"]);
    assert.deepEqual(alertsDue([p], 30_000, (k) => sent.has(k), () => "not yet"), []);
    // Nothing for a proposal that isn't being voted on, or whose voting is over.
    assert.deepEqual(alertsDue([{ ...p, status: "passed" }], 1_010, none, () => "not yet"), []);
    assert.deepEqual(alertsDue([p], 61_480, none, () => "not yet"), []);
  });

  it("says so when the operator's wallet can't vote on it, or already has", () => {
    assert.include(alertsDue([p], 1_010, none, () => "can't vote")[0].message, "Your wallet can't vote on this one");
    assert.equal(alertsDue([p], 1_010, none, () => "can't vote")[0].title, "a proposal opened");
    assert.include(alertsDue([p], 1_010, none, () => "voted")[0].message, "already voted");
    // No wallet set: the plain alert.
    assert.equal(alertsDue([p], 1_010, none, () => "none")[0].title, "a proposal needs your vote");
  });

  it("a reminder in the last tenth - unless the operator's wallet has voted", () => {
    const sent = new Set(["proposal-opened-3"]);
    const has = (k: string) => sent.has(k);
    assert.equal(lastStretch(p), 6_048);
    assert.deepEqual(alertsDue([p], 61_480 - 6_049, has, () => "not yet"), [], "a second too early");
    const due = alertsDue([p], 61_480 - 6_048, has, () => "not yet");
    assert.deepEqual(due.map((x) => x.key), ["proposal-closing-3"]);
    assert.equal(due[0].message, "Proposal #3: Swap fee to 0.35%. Voting closes in 1.7 hours and your wallet hasn't voted.");
    assert.deepEqual(alertsDue([p], 61_000, has, () => "voted"), [], "it has voted: no reminder");
    assert.deepEqual(alertsDue([p], 61_000, has, () => "can't vote"), [], "it can't vote: no reminder");
    assert.equal(alertsDue([p], 61_000, has, () => "none").length, 1, "no wallet set: always reminded");
    sent.add("proposal-closing-3");
    assert.deepEqual(alertsDue([p], 61_400, has, () => "not yet"), [], "the reminder goes out once");
  });

  it("simulated voters hold their votes only while the operator's wallet could still vote and hasn't, and not into the last tenth", () => {
    assert.isTrue(holdVote(p, 1_010, "not yet"));
    assert.isTrue(holdVote(p, 61_480 - 6_049, "not yet"));
    assert.isFalse(holdVote(p, 61_480 - 6_048, "not yet"), "the last tenth: they vote regardless");
    assert.isFalse(holdVote(p, 1_010, "voted"));
    assert.isFalse(holdVote(p, 1_010, "can't vote"));
    assert.isFalse(holdVote(p, 1_010, "none"), "no wallet set: nobody waits");
  });

  it("where a wallet stands on a proposal, and the setting it comes from", () => {
    const w = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
    assert.equal(standing(null, 5, 10, false), "none");
    assert.equal(standing(w, 5, 10, true), "voted");
    assert.equal(standing(w, 5, 10, false), "not yet");
    assert.equal(standing(w, 10, 10, false), "can't vote", "blessed in the proposal's own slot");
    assert.equal(standing(w, 11, 10, false), "can't vote", "blessed after it opened");
    assert.equal(standing(w, null, 10, false), "can't vote", "not blessed");
    assert.equal(myWallet({ ZIRAN_MY_WALLET: ` ${w} ` }), w);
    assert.isNull(myWallet({}));
    assert.isNull(myWallet({ ZIRAN_MY_WALLET: "not an address" }));
  });

  it("the words: each setting as the app names it, and lengths of time", () => {
    assert.equal(say({ param: "5", value: "5" }), "Keepers on duty to 5");
    assert.equal(say({ param: "3", value: "9000" }), "Keeper uptime to 90%");
    assert.equal(say({ param: "6", value: "1" }), "Wind-down to end the protocol");
    assert.equal(say({ param: "42", value: "7" }), "setting 42 to 7");
    assert.equal(howLong(60_470), "16.8 hours");
    assert.equal(howLong(2_400), "40 minutes");
    assert.equal(howLong(38), "38 seconds");
  });
});
