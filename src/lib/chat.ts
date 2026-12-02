import type { PickTurn, PickWindow, Season, Transaction } from "@/domain/types";
import { episodeLabel, seasonPath } from "./format";
import { castawayName, teamOf } from "./view";

/**
 * A short update for the league's group chat about a pick window: who's up (first, so it's what the conversation list
 * shows), the link, who's next and the last pick, by first name, with the castaway each turn replaces. The link must not
 * come first: iPhone Messages pastes text that starts with a link as the link alone. `origin` is the site's address.
 */
/** The last thing a member did in a pick window: a pick, or passing their turn. */
export type LastMove = { teamId: string; at: string } & ({ kind: "pick"; tx: Transaction } | { kind: "pass"; turn: PickTurn });

export function lastMove(season: Season, w: PickWindow): LastMove | undefined {
  const picks: LastMove[] = season.transactions
    .filter((t) => t.windowAfterEpisode === w.afterEpisode)
    .map((tx) => ({ kind: "pick", tx, teamId: tx.team, at: tx.at ?? w.openedAt }));
  // A pass is the member's own "Done / Pass"; a commissioner's skip or an auto-skip isn't theirs to announce.
  const passes: LastMove[] = w.turns
    .filter((t) => t.status === "PASSED" && !t.skipReason && t.completedAt)
    .map((turn) => ({ kind: "pass", turn, teamId: turn.teamId, at: turn.completedAt! }));
  // Latest first by time; among picks made at the same moment, the later pick order wins.
  return [...picks, ...passes].sort((a, b) => a.at.localeCompare(b.at) || (a.kind === "pick" && b.kind === "pick" ? (a.tx.order ?? 0) - (b.tx.order ?? 0) : 0)).at(-1);
}

export function pickChatText(season: Season, w: PickWindow, origin: string): string {
  const member = (teamId: string) => teamOf(season, teamId).member;
  const forOut = (out?: string) => (out ? ` (for ${castawayName(season, out)})` : "");
  const last = lastMove(season, w);
  const lastLine = !last
    ? ""
    : last.kind === "pick"
      ? `✅ ${member(last.teamId)} took ${castawayName(season, last.tx.in)} for ${castawayName(season, last.tx.out)}`
      : `🙅 ${member(last.teamId)} passed${forOut(last.turn.out)}`;
  const up = w.status === "OPEN" ? w.turns.find((t) => t.status === "UP_NOW") : undefined;
  if (!up) {
    return [`🏁 Picks are done for ${episodeLabel(season, w.afterEpisode + 1)}`, ...(lastLine ? [lastLine] : []), `${origin}${seasonPath(season.id, "/this-week")}`].join("\n");
  }
  const next = w.turns.find((t) => t.status === "WAITING" && t.sequence > up.sequence);
  return [
    `👉 Up now: ${member(up.teamId)}${forOut(up.out)}`,
    `Pick here: ${origin}${seasonPath(season.id, "/my")}`,
    next ? `⏭️ Next: ${member(next.teamId)}${forOut(next.out)}` : "⏭️ Next: nobody, last pick",
    ...(lastLine ? [lastLine] : []),
  ].join("\n");
}
