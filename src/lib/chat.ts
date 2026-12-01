import type { PickWindow, Season } from "@/domain/types";
import { episodeLabel, seasonPath } from "./format";
import { castawayName, teamOf } from "./view";

/**
 * A short update for the league's group chat about a pick window: who's up (first, so it's what the conversation list
 * shows), the link, who's next and the last pick, by first name, with the castaway each turn replaces. The link must not
 * come first: iPhone Messages pastes text that starts with a link as the link alone. `origin` is the site's address.
 */
export function pickChatText(season: Season, w: PickWindow, origin: string): string {
  const member = (teamId: string) => teamOf(season, teamId).member;
  const forOut = (out?: string) => (out ? ` (for ${castawayName(season, out)})` : "");
  const picks = season.transactions.filter((t) => t.windowAfterEpisode === w.afterEpisode).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const last = picks.at(-1);
  const lastLine = last ? `✅ ${member(last.team)} took ${castawayName(season, last.in)} for ${castawayName(season, last.out)}` : "";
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
