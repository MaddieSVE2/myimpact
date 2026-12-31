/**
 * An organisation can switch challenge leaderboards off (Settings → AI
 * features). The switch has to hold on the server: hiding the table in the
 * page alone leaves every member's name and figures in the response.
 */

interface RankedEntry {
  rank: number;
  isMe: boolean;
}

export interface LeaderboardView<T extends RankedEntry> {
  /** Everyone's rows, or none when leaderboards are off. */
  leaderboard: T[];
  /** The reader's own row. Their rank is left out when leaderboards are off: it is a fact about the others. */
  myContribution: (Omit<T, "rank"> & { rank: number | null }) | null;
}

/** What a member may be sent about a challenge's leaderboard. */
export function leaderboardView<T extends RankedEntry>(entries: T[], enabled: boolean): LeaderboardView<T> {
  const me = entries.find((entry) => entry.isMe) ?? null;
  if (enabled) return { leaderboard: entries, myContribution: me };
  return { leaderboard: [], myContribution: me ? { ...me, rank: null } : null };
}

/**
 * The two leaderboard parts of the end-of-challenge email: the reader's own
 * line and the "Top contributors" block. With leaderboards off, the line
 * keeps their own figure without a rank and the block is left out.
 * `contribution` and `podiumItems` are already formatted and escaped.
 */
export function summaryEmailLeaderboardParts(opts: {
  enabled: boolean;
  me: { contribution: string; rank: number } | null;
  participantCount: number;
  podiumItems: string;
}): { myLine: string; podiumBlock: string } {
  const { enabled, me, participantCount, podiumItems } = opts;
  const ranked = enabled && me ? ` — ranked #${me.rank} of ${participantCount}` : "";
  const myLine = me
    ? `<p style="margin:8px 0 16px;color:#374151;font-size:14px;">Your contribution: <strong>${me.contribution}</strong>${ranked}.</p>`
    : "";
  const podiumBlock = enabled
    ? `<div style="background:white;border-radius:8px;padding:16px 20px;margin:16px 0;">
                <p style="margin:0 0 8px;color:#6b7280;font-size:12px;text-transform:uppercase;letter-spacing:0.5px;font-weight:600;">Top contributors</p>
                <ul style="list-style:none;padding:0;margin:0;">${podiumItems || '<li style="color:#9ca3af;font-size:13px;">No contributions recorded.</li>'}</ul>
              </div>`
    : "";
  return { myLine, podiumBlock };
}
