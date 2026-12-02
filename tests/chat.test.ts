// The group-chat update copied from the pick window.
import { test } from "node:test";
import assert from "node:assert/strict";
import survivor50 from "../src/data/seasons/survivor-50.json";
import type { Season } from "../src/domain/types";
import { closePickWindow, endTurn, makeReplacement, openPickWindow } from "../src/domain/picks";
import { publishEpisode, saveDraft } from "../src/domain/scoring";
import { activateSeason, createSeason } from "../src/domain/setup";
import { lastMove, pickChatText } from "../src/lib/chat";

const T0 = "2026-01-15T20:00:00.000Z";

function opened(): Season {
  const s = createSeason(survivor50 as unknown as Season, "s", "Survivor 51");
  s.castaways = ["a1", "a2", "a3", "b1", "b2", "b3", "v1", "v2", "v3"].map((id, i) => ({ id, name: id.toUpperCase(), initialTribeId: id[0] === "a" ? "cila" : id[0] === "b" ? "kalo" : "vatu", order: i + 1 }));
  s.teams = ["x", "y", "z"].map((id) => ({ id, member: id.toUpperCase(), name: `Team ${id}`, draft: ["", "", "", ""] }));
  s.config.openingSeed = ["x", "y", "z"];
  s.config.ownershipCap = 2;
  s.episodes = s.episodes.slice(0, 4);
  s.episodes[3].phase = "finale";
  s.teams[0].draft = ["a1", "a2", "b1", "v1"];
  s.teams[1].draft = ["b2", "a3", "b3", "v2"];
  s.teams[2].draft = ["a1", "a2", "b2", "v3"];
  let a = activateSeason(s, "t").season;
  a = saveDraft(a, { episode: 1, rows: [{ castaway: "a1", inputs: {}, exit: { type: "VOTED_OUT" } }, { castaway: "b1", inputs: {}, exit: { type: "MEDICAL_EVACUATION" } }] }, T0);
  a = publishEpisode(a, 1, "t").season;
  return openPickWindow(a, 1, T0, "c").season;
}

test("who's up first (never the link: Messages would paste only the link), then the link, who's next and the last pick", () => {
  let s = opened(); // x for B1, z for A1, x for A1
  assert.equal(pickChatText(s, s.windows[0], "https://league.example"), ["👉 Up now: X (for B1)", "Pick here: https://league.example/s/my", "⏭️ Next: Z (for A1)"].join("\n"));
  s = makeReplacement(s, "x", 2, "b3", "x", T0).season;
  assert.equal(pickChatText(s, s.windows[0], "https://league.example"), ["👉 Up now: Z (for A1)", "Pick here: https://league.example/s/my", "⏭️ Next: X (for A1)", "✅ X took B3 for B1"].join("\n"));
  s = makeReplacement(s, "z", 0, "a3", "z", T0).season;
  assert.match(pickChatText(s, s.windows[0], "https://league.example"), /⏭️ Next: nobody, last pick/);
  s = makeReplacement(s, "x", 0, "v3", "x", T0).season;
  assert.equal(pickChatText(s, s.windows[0], "https://league.example"), ["🏁 Picks are done for Ep 2", "✅ X took V3 for A1", "https://league.example/s/this-week"].join("\n"));
});

test("a pass is the team's last move too, so its update is ready to share", () => {
  let s = opened(); // x for B1, z for A1, x for A1
  s = makeReplacement(s, "x", 2, "b3", "x", "2026-01-15T20:01:00.000Z").season;
  s = endTurn(s, "z", "z", "2026-01-15T20:02:00.000Z").season;
  assert.equal(lastMove(s, s.windows[0])?.teamId, "z");
  assert.equal(lastMove(s, s.windows[0])?.kind, "pass");
  assert.equal(pickChatText(s, s.windows[0], "https://league.example"), ["👉 Up now: X (for A1)", "Pick here: https://league.example/s/my", "⏭️ Next: nobody, last pick", "🙅 Z passed (for A1)"].join("\n"));
  // A pick after the pass is the last move again.
  s = makeReplacement(s, "x", 0, "v3", "x", "2026-01-15T20:03:00.000Z").season;
  assert.equal(lastMove(s, s.windows[0])?.kind, "pick");
});

test("a commissioner's close isn't anyone's move", () => {
  let s = opened();
  s = makeReplacement(s, "x", 2, "b3", "x", "2026-01-15T20:01:00.000Z").season;
  s = closePickWindow(s, "c", "2026-01-15T20:05:00.000Z").season;
  assert.equal(lastMove(s, s.windows[0])?.teamId, "x");
});
