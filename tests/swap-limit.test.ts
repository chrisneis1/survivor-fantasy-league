// One-time Survivor 51 fixes: the 5-swap limit, and DF renamed Diego.
import { test } from "node:test";
import assert from "node:assert/strict";
import survivor50 from "../src/data/seasons/survivor-50.json";
import type { Season, Transaction } from "../src/domain/types";
import { migrateSeason } from "../src/domain/migrate";
import { currentTurn, makeReplacement, NO_CREDITS, openPickWindow, openWindow } from "../src/domain/picks";
import { publishEpisode, saveDraft } from "../src/domain/scoring";
import { activateSeason, createSeason } from "../src/domain/setup";

const T0 = "2026-01-15T20:00:00.000Z";

/** Swaps made in past windows. Effective far in the future, so they count as used without changing today's rosters. */
const pastSwaps = (team: string, n: number): Transaction[] =>
  Array.from({ length: n }, (_, i) => ({ id: `old-${team}-${i}`, team, slot: 3, out: "v1", in: "v1", windowAfterEpisode: 0, effectiveEpisode: 99 }));

/** x lost a1 (voted out) and b1 (medevac, free); z lost a1; y lost nobody. Window open, x up first. */
function season(used: Record<string, number>): Season {
  const s = createSeason(survivor50 as unknown as Season, "survivor-51", "Survivor 51");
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
  a = saveDraft(a, { episode: 1, rows: [{ castaway: "a1", inputs: {}, exit: { type: "VOTED_OUT" } }, { castaway: "b1", inputs: {}, exit: { type: "MEDICAL_EVACUATION" } }, { castaway: "v2", inputs: { extra: { points: 3, note: "t" } } }] }, T0);
  a = publishEpisode(a, 1, "t").season;
  a = openPickWindow(a, 1, T0, "c").season;
  a.transactions.push(...Object.entries(used).flatMap(([team, n]) => pastSwaps(team, n)));
  // As stored before the fix: no limit, and the marker not yet recorded.
  a.migrations = (a.migrations ?? []).filter((m) => m !== "s51-swap-limit-5");
  return a;
}

const turns = (s: Season) => openWindow(s)!.turns.map((t) => [t.teamId, t.out ?? null, t.status, t.skipReason ?? null]);

test("the limit is set to 5 once; a team out of swaps is skipped, and a free replacement still goes ahead", () => {
  const before = season({ x: 6, z: 5 });
  assert.equal(before.config.swapCreditLimit, null);
  assert.deepEqual(turns(before).map((t) => t[0] + ":" + t[2]), ["x:UP_NOW", "z:WAITING", "x:WAITING", "y:AUTO_SKIPPED"]);

  const s = migrateSeason(before);
  assert.equal(s.config.swapCreditLimit, 5);
  assert.ok(s.migrations!.includes("s51-swap-limit-5"));
  assert.deepEqual(turns(s), [
    ["x", "b1", "UP_NOW", null], // medical evacuation: free, so x (6 swaps used) still replaces b1
    ["z", "a1", "AUTO_SKIPPED", NO_CREDITS],
    ["x", "a1", "AUTO_SKIPPED", NO_CREDITS],
    ["y", null, "AUTO_SKIPPED", "No eligible pick — no replaceable slot"],
  ]);
  // Swaps already made stand.
  assert.equal(s.transactions.length, before.transactions.length);
  // x's free pick closes the window: nobody else can pick.
  const done = makeReplacement(s, "x", 2, "b3", "x", T0).season;
  assert.equal(done.windows[0].status, "CLOSED");
  // Applied once: re-reading changes nothing, and a limit set later is left alone.
  assert.deepEqual(turns(migrateSeason(s)), turns(s));
  const changed = structuredClone(s);
  changed.config.swapCreditLimit = 9;
  assert.equal(migrateSeason(changed).config.swapCreditLimit, 9);
});

test("the team that's up loses its turn when out of swaps, and the next team inherits its start time", () => {
  const before = season({ z: 5 });
  // Put z first in line (as when the lowest-ranked team is up).
  const w = openWindow(before)!;
  w.turns.forEach((t) => { if (t.status === "UP_NOW") { t.status = "WAITING"; delete t.startedAt; } });
  const zTurn = w.turns.find((t) => t.teamId === "z")!;
  w.turns = [zTurn, ...w.turns.filter((t) => t !== zTurn)];
  w.turns.forEach((t, i) => (t.sequence = i + 1));
  zTurn.status = "UP_NOW";
  zTurn.startedAt = "2026-11-25T05:00:00.000Z";

  const stored = structuredClone(before);
  const s = migrateSeason(before);
  const up = currentTurn(openWindow(s)!)!;
  assert.equal(up.teamId, "x");
  assert.equal(up.startedAt, "2026-11-25T05:00:00.000Z");
  assert.equal(openWindow(s)!.turns[0].skipReason, NO_CREDITS);
  // Same result every time it's read before being saved.
  assert.deepEqual(migrateSeason(stored).windows, s.windows);
});

test("a team with one swap left still gets to use it", () => {
  const s = migrateSeason(season({ x: 4 }));
  assert.equal(currentTurn(openWindow(s)!)!.out, "b1");
  let n = makeReplacement(s, "x", 2, "b3", "x", T0).season; // free: still 1 credit left
  n = makeReplacement(n, "z", 0, "a3", "z", T0).season;
  assert.equal(currentTurn(openWindow(n)!)!.teamId, "x");
  n = makeReplacement(n, "x", 0, "v3", "x", T0).season; // the 5th swap
  assert.equal(n.windows[0].status, "CLOSED");
  assert.equal(n.transactions.filter((t) => t.team === "x" && !t.free).length, 5);
});

test("other seasons are left alone", () => {
  const s = season({ x: 6 });
  s.id = "survivor-52";
  assert.equal(migrateSeason(s).config.swapCreditLimit, null);
});

test("Survivor 51's DF is renamed Diego once, so his all-time record is one career", () => {
  const s = season({});
  s.windows = []; // (the test's window belongs to team "x", renamed here)
  s.teams[0] = { ...s.teams[0], id: "df", member: "DF" };
  s.migrations = (s.migrations ?? []).filter((m) => m !== "s51-df-is-diego");
  const m = migrateSeason(s);
  assert.equal(m.teams[0].member, "Diego");
  assert.equal(m.teams[0].id, "df", "links and picks keep the team id");
  // Applied once: a later rename sticks.
  m.teams[0].member = "Diego F";
  assert.equal(migrateSeason(m).teams[0].member, "Diego F");
});
