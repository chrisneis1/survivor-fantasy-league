import type { PickWindow, Season } from "@/domain/types";
import { episodeLabel, seasonPath } from "./format";
import { castawayName, teamOf } from "./view";

/**
 * A short update for the league's group chat about a pick window. The link comes first, so in Messages it becomes its
 * own preview card and the text is what shows in the conversation list: who's up, who's next, and the last pick, by
 * first name, with the castaway each turn replaces. `origin` is the site's address for the link.
 */
export function pickChatText(season: Season, w: PickWindow, origin: string): string {
  const member = (teamId: string) => teamOf(season, teamId).member;
  const forOut = (out?: string) => (out ? ` (for ${castawayName(season, out)})` : "");
  const picks = season.transactions.filter((t) => t.windowAfterEpisode === w.afterEpisode).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const last = picks.at(-1);
  const lastLine = last ? `✅ ${member(last.team)} took ${castawayName(season, last.in)} for ${castawayName(season, last.out)}` : "";
  const up = w.status === "OPEN" ? w.turns.find((t) => t.status === "UP_NOW") : undefined;
  if (!up) {
    return [`${origin}${seasonPath(season.id, "/this-week")}`, `🏁 Picks are done for ${episodeLabel(season, w.afterEpisode + 1)}`, ...(lastLine ? [lastLine] : [])].join("\n");
  }
  const next = w.turns.find((t) => t.status === "WAITING" && t.sequence > up.sequence);
  return [
    `${origin}${seasonPath(season.id, "/my")}`,
    `👉 Up now: ${member(up.teamId)}${forOut(up.out)}`,
    next ? `⏭️ Next: ${member(next.teamId)}${forOut(next.out)}` : "⏭️ Next: nobody, last pick",
    ...(lastLine ? [lastLine] : []),
  ].join("\n");
}
