import { describe, it, expect } from "vitest";
import { leaderboardView, summaryEmailLeaderboardParts } from "../src/lib/challengeLeaderboard.js";

// An organisation can switch challenge leaderboards off. The switch has to
// hold in what the server sends, and not only in what the page draws.
const entries = [
  { rank: 1, userId: "u-asha", displayName: "Asha", isMe: false, value: 400, hours: 20, contribution: 20 },
  { rank: 2, userId: "u-me", displayName: "Sam (you)", isMe: true, value: 240, hours: 12, contribution: 12 },
  { rank: 3, userId: "u-lee", displayName: "Lee", isMe: false, value: 100, hours: 5, contribution: 5 },
];

describe("the leaderboard a member is sent", () => {
  it("is everyone's rows while leaderboards are on", () => {
    const view = leaderboardView(entries, true);
    expect(view.leaderboard).toEqual(entries);
    expect(view.myContribution).toEqual(entries[1]);
  });

  it("holds nobody else's name or figures once they are off", () => {
    const view = leaderboardView(entries, false);
    expect(view.leaderboard).toEqual([]);
    expect(JSON.stringify(view)).not.toMatch(/Asha|Lee|u-asha|u-lee/);
  });

  it("keeps the reader's own figures, without their rank, once they are off", () => {
    const view = leaderboardView(entries, false);
    expect(view.myContribution).toMatchObject({ userId: "u-me", contribution: 12, hours: 12, rank: null });
  });

  it("has no own row for someone who has not contributed", () => {
    const others = entries.filter((entry) => !entry.isMe);
    expect(leaderboardView(others, true).myContribution).toBeNull();
    expect(leaderboardView(others, false).myContribution).toBeNull();
  });
});

describe("the end-of-challenge email", () => {
  const base = { me: { contribution: "12 hours", rank: 2 }, participantCount: 3, podiumItems: "<li>Asha</li>" };

  it("shows the rank and the top contributors while leaderboards are on", () => {
    const parts = summaryEmailLeaderboardParts({ ...base, enabled: true });
    expect(parts.myLine).toContain("Your contribution: <strong>12 hours</strong> — ranked #2 of 3.");
    expect(parts.podiumBlock).toContain("Top contributors");
    expect(parts.podiumBlock).toContain("<li>Asha</li>");
  });

  it("keeps the reader's own figure and drops the rest once they are off", () => {
    const parts = summaryEmailLeaderboardParts({ ...base, enabled: false });
    expect(parts.myLine).toContain("Your contribution: <strong>12 hours</strong>.");
    expect(parts.myLine).not.toContain("ranked");
    expect(parts.podiumBlock).toBe("");
  });

  it("has no own line for someone who did not contribute", () => {
    expect(summaryEmailLeaderboardParts({ ...base, me: null, enabled: true }).myLine).toBe("");
  });

  it("says so when nobody contributed", () => {
    const parts = summaryEmailLeaderboardParts({ ...base, me: null, podiumItems: "", enabled: true });
    expect(parts.podiumBlock).toContain("No contributions recorded.");
  });
});
