// Opening selection and weekly replacement windows (guide §5.1–5.4, §7).
// Pure functions. Every write returns a new Season plus audit events; the store makes it atomic.
import { buildPickQueue, effectiveRoster, isActiveAt, latestPublished, ownerCount, statusEventFor } from "./engine";
import { draftCanFinish, rosterProblem, validateSetup } from "./setup";

const finishCache = new WeakMap<Season, Map<string, boolean>>();
import type { AuditEvent, PickTurn, PickWindow, Season, Transaction } from "./types";

const clone = <T>(v: T): T => structuredClone(v);
type Result = { season: Season; audit: AuditEvent[] };
const ev = (s: Season, actor: string, entityType: string, entityId: string, action: string, after?: unknown, reason?: string): AuditEvent => ({
  seasonId: s.id,
  actor,
  entityType,
  entityId,
  action,
  after,
  reason,
});

// =====================================================================================================
// Opening selection
// =====================================================================================================

/** Team ids in turn order: one castaway per turn, `slots` rounds, FIXED or SNAKE traversal after round 1. */
export function openingSequence(season: Season): string[] {
  const seed = season.config.openingSeed;
  const out: string[] = [];
  for (let r = 0; r < season.slots.length; r++) {
    out.push(...(season.config.openingRoundMode === "SNAKE" && r % 2 === 1 ? [...seed].reverse() : seed));
  }
  return out;
}

export interface OpeningTurn {
  index: number;
  teamId: string;
  round: number;
  total: number;
}

export function openingTurn(season: Season): OpeningTurn | null {
  if (season.status !== "OPENING_SELECTION") return null;
  const seq = openingSequence(season);
  const index = season.opening.picks.length;
  if (index >= seq.length) return null;
  return { index, teamId: seq[index], round: Math.floor(index / season.teams.length) + 1, total: seq.length };
}

/** Opens member picking. The commissioner-entry path (activate directly) skips this. */
/**
 * Publishes the teams and pick order and hands control to the members: from here, each pick is theirs to make (or
 * the commissioner's, on their behalf) from the draft board, not something typed into Setup. Deliberately does not
 * require episodes or scoring to be configured yet — a league often finalizes those closer to when the season
 * airs, after the draft is already done.
 */
export function openOpeningSelection(season: Season, actor: string): Result {
  if (season.status !== "SETUP") throw new Error("Only a season in setup can open selection.");
  const errors = validateSetup(season, { rosters: false, episodes: false, scoring: false }).filter((i) => i.level === "error");
  if (errors.length) throw new Error(`Fix ${errors.length} setup ${errors.length === 1 ? "problem" : "problems"} first.`);
  if (season.teams.some((t) => t.draft.some(Boolean))) throw new Error("Some rosters are already filled in. Clear them, or activate the season directly instead.");
  const next = clone(season);
  next.status = "OPENING_SELECTION";
  return { season: next, audit: [ev(season, actor, "season", season.id, "OPEN_OPENING_SELECTION", { order: season.config.openingSeed, mode: season.config.openingRoundMode })] };
}

/**
 * Undoes the opening draft and returns the season to setup: every pick is cleared, so the slots, cast, teams and
 * order can be fixed and the draft run again. Allowed while the draft is open, or once it has finished as long as
 * nothing depends on the rosters yet (no counting episode published, no pick window, no swaps, wagering never opened).
 */
export function resetOpeningSelection(season: Season, actor: string, reason?: string): Result {
  const block = draftResetBlock(season);
  if (block) throw new Error(block);
  const next = clone(season);
  next.status = "SETUP";
  next.opening.picks = [];
  for (const t of next.teams) t.draft = next.slots.map(() => "");
  return { season: next, audit: [ev(season, actor, "season", season.id, "RESET_OPENING_SELECTION", { picksCleared: season.opening.picks.length }, reason)] };
}

/** Why the opening draft can't be undone right now, or null if it can. */
export function draftResetBlock(season: Season): string | null {
  if (season.status === "OPENING_SELECTION") return null;
  if (season.status !== "ACTIVE") return "Only a season in its opening draft can go back to setup.";
  if (season.opening.picks.length === 0) return "This season wasn't drafted here, so there's no draft to undo.";
  if (season.episodes.some((e) => e.state === "PUBLISHED" && !e.excludeFromStandings)) return "An episode that counts has been published, so the draft can no longer be undone.";
  if (season.windows.length || season.transactions.length) return "A pick window has already run, so the draft can no longer be undone.";
  if (season.wagerState !== "OFF") return "Wagering has been opened, so the draft can no longer be undone.";
  return null;
}

export interface RosterOverride {
  teamId: string;
  slot: number;
  castawayId: string;
  /**
   * "draft": correct the drafted pick itself, so it counts from the start (past episodes rescore).
   * "swap": a free swap from the next unpublished episode on; earlier episodes keep the roster they had.
   */
  mode: "draft" | "swap";
  /** The override switch: skip the usual checks (slot tribe, ownership cap, already out of the game). */
  skipChecks: boolean;
  reason: string;
}

/**
 * The commissioner's override for fixing a roster: bugs, mistakes, league rulings. Needs a reason, which goes on the
 * record. Without the override switch it runs the same checks as a normal pick; with it, only that the castaway
 * exists and isn't already on that team.
 */
export function overrideRoster(season: Season, o: RosterOverride, actor: string, at: string): Result {
  if (season.status !== "ACTIVE") throw new Error("Rosters can be overridden once the draft has finished and until the season is archived.");
  const reason = o.reason.trim();
  if (!reason) throw new Error("Give a reason for the override; it goes on the record.");
  const team = season.teams.find((t) => t.id === o.teamId);
  if (!team) throw new Error("Unknown team.");
  if (!season.slots[o.slot]) throw new Error("Unknown slot.");
  const castaway = season.castaways.find((c) => c.id === o.castawayId);
  if (!castaway) throw new Error("Unknown castaway.");
  const next = clone(season);
  const nextTeam = next.teams.find((t) => t.id === o.teamId)!;
  const slotName = season.slots[o.slot].name;

  if (o.mode === "draft") {
    const before = team.draft[o.slot];
    if (before === o.castawayId) throw new Error(`${castaway.name} is already the drafted pick in that slot.`);
    if (season.transactions.some((t) => t.team === o.teamId && t.slot === o.slot))
      throw new Error("That slot has had swaps since the draft, so change it from the next episode instead.");
    const ids = [...team.draft];
    ids[o.slot] = o.castawayId;
    if (ids.filter((c) => c === o.castawayId).length > 1) throw new Error(`${castaway.name} is already on this team.`);
    if (!o.skipChecks) {
      const firstCounting = season.episodes.find((e) => !e.excludeFromStandings)?.number ?? 1;
      if (!isActiveAt(season, o.castawayId, firstCounting)) throw new Error(`${castaway.name} was out of the game before the draft counted.`);
      const problem = rosterProblem(season, o.teamId, ids);
      if (problem) throw new Error(problem);
    }
    nextTeam.draft[o.slot] = o.castawayId;
    const pick = next.opening.picks.find((p) => p.team === o.teamId && p.slot === o.slot);
    if (pick) pick.castaway = o.castawayId;
    return { season: next, audit: [ev(season, actor, "team", o.teamId, "OVERRIDE_DRAFT_PICK", { slot: slotName, from: before, to: o.castawayId, skipChecks: o.skipChecks }, reason)] };
  }

  const effective = latestPublished(season) + 1;
  if (effective > season.episodes.length) throw new Error("Every episode is published, so there's no next episode for a swap to start from.");
  if (effective === 1) throw new Error("Nothing has been published yet, so change the drafted pick instead.");
  const roster = effectiveRoster(season, o.teamId, effective);
  const out = roster[o.slot];
  if (out === o.castawayId) throw new Error(`${castaway.name} is already in that slot.`);
  if (roster.includes(o.castawayId)) throw new Error(`${castaway.name} is already on this team.`);
  if (!o.skipChecks) {
    if (!isActiveAt(season, o.castawayId, effective)) throw new Error(`${castaway.name} is out of the game.`);
    const need = season.slots[o.slot].restrictionTribeId;
    if (need && season.slots[o.slot].enforceOnSwap && castaway.initialTribeId !== need) throw new Error(`The ${slotName} slot needs a ${season.tribes.find((t) => t.id === need)?.name ?? need} castaway.`);
    const owners = ownerCount(season, o.castawayId, effective);
    if (owners >= season.config.ownershipCap) throw new Error(`${castaway.name} is already on ${owners} teams (cap ${season.config.ownershipCap}).`);
  }
  const tx: Transaction = {
    id: `tx${season.transactions.length + 1}-override`,
    team: o.teamId,
    slot: o.slot,
    out,
    in: o.castawayId,
    windowAfterEpisode: effective - 1,
    effectiveEpisode: effective,
    order: season.transactions.reduce((m, t) => Math.max(m, t.order ?? 0), 0) + 1,
    free: true,
    note: `Commissioner override: ${reason}`,
    at,
    by: actor,
  };
  next.transactions.push(tx);
  return { season: next, audit: [ev(season, actor, "transaction", tx.id, "OVERRIDE_SWAP", { slot: slotName, out, in: o.castawayId, effectiveEpisode: effective, skipChecks: o.skipChecks }, reason)] };
}

/** True when the team that's up in the opening draft has no legal castaway for any of its open slots. */
export function openingTurnStuck(season: Season): boolean {
  const turn = openingTurn(season);
  if (!turn) return false;
  const team = season.teams.find((t) => t.id === turn.teamId)!;
  return !season.slots.some((_, slot) => !team.draft[slot] && season.castaways.some((c) => openingBlock(season, turn.teamId, slot, c.id) === null));
}

/** Why `castawayId` cannot go in `slot` for this team right now (the same checks the server runs on commit). */
export function openingBlock(season: Season, teamId: string, slot: number, castawayId: string): string | null {
  const team = season.teams.find((t) => t.id === teamId);
  if (!team) return "Unknown team.";
  if (!season.slots[slot]) return "Unknown slot.";
  if (team.draft[slot]) return "That slot is already filled.";
  // A castaway already out of the game (e.g. voted out in a premiere scored before the draft) can't be drafted.
  if (!isActiveAt(season, castawayId, latestPublished(season) + 1)) return "Eliminated";
  const ids = [...team.draft];
  ids[slot] = castawayId;
  const problem = rosterProblem(season, teamId, ids, { allowEmpty: true });
  if (problem) return problem;
  // Taking this castaway here must still leave a way to fill every other empty slot in the draft; otherwise the
  // draft would get stuck later on a team with no legal pick. Cached per season state, since the pick list asks
  // about every castaway for every open slot.
  const key = `${teamId}|${season.slots[slot].restrictionTribeId ?? "*"}|${castawayId}`;
  let cache = finishCache.get(season);
  if (!cache) finishCache.set(season, (cache = new Map()));
  if (!cache.has(key)) cache.set(key, draftCanFinish(season, { [teamId]: ids }));
  if (!cache.get(key)) return "Needed elsewhere: taking them here would leave another slot impossible to fill";
  return null;
}

export function makeOpeningPick(season: Season, teamId: string, slot: number, castawayId: string, actor: string, at: string, reason?: string): Result {
  const turn = openingTurn(season);
  if (!turn) throw new Error("Opening selection is not open.");
  if (turn.teamId !== teamId) throw new Error("It isn't this team's turn to pick.");
  const problem = openingBlock(season, teamId, slot, castawayId);
  if (problem) throw new Error(problem);
  const next = clone(season);
  next.teams.find((t) => t.id === teamId)!.draft[slot] = castawayId;
  next.opening.picks.push({ team: teamId, slot, castaway: castawayId, round: turn.round, at, by: actor });
  const audit = [ev(season, actor, "opening_pick", `${turn.index + 1}`, "PICK", { team: teamId, slot: season.slots[slot].name, castaway: castawayId, round: turn.round }, reason)];
  if (next.opening.picks.length === openingSequence(next).length) {
    next.status = "ACTIVE";
    audit.push(ev(season, actor, "season", season.id, "OPENING_COMPLETE"));
  }
  return { season: next, audit };
}

// =====================================================================================================
// Weekly replacement windows
// =====================================================================================================

/** Slots whose current castaway is out of the game at `episode`, so the slot can take a replacement. */
export function replaceableSlots(season: Season, teamId: string, episode: number): number[] {
  return effectiveRoster(season, teamId, episode)
    .map((c, i) => (c && !isActiveAt(season, c, episode) ? i : -1))
    .filter((i) => i >= 0);
}

const swapsUsed = (season: Season, teamId: string) => season.transactions.filter((t) => t.team === teamId && !t.free).length;

/** Whether replacing `slot` is free of swap credits (e.g. after a medical evacuation). */
function isFree(season: Season, outgoing: string): boolean {
  const exit = statusEventFor(season, outgoing);
  return !!exit && season.config.freeReplacementStatuses.includes(exit.type);
}

export type Legal = { ok: true; free: boolean } | { ok: false; reason: string };

/** The full server-side rule check for one replacement (guide §5.4). The UI shows `reason` beside disabled choices. */
export function replacementCheck(season: Season, teamId: string, slot: number, incoming: string, episode: number): Legal {
  const roster = effectiveRoster(season, teamId, episode);
  const outgoing = roster[slot];
  if (!outgoing || isActiveAt(season, outgoing, episode)) return { ok: false, reason: "That slot has nobody to replace." };
  const c = season.castaways.find((x) => x.id === incoming);
  if (!c) return { ok: false, reason: "Unknown castaway." };
  if (!isActiveAt(season, incoming, episode)) return { ok: false, reason: "Eliminated" };
  if (roster.includes(incoming)) return { ok: false, reason: "Already on your team" };
  if (ownerCount(season, incoming, episode) >= season.config.ownershipCap) return { ok: false, reason: "Ownership cap reached" };
  const need = season.slots[slot].restrictionTribeId;
  if (need && season.slots[slot].enforceOnSwap && c.initialTribeId !== need) return { ok: false, reason: "Wrong tribe for this slot" };
  const free = isFree(season, outgoing);
  const limit = season.config.swapCreditLimit;
  if (!free && limit !== null && swapsUsed(season, teamId) >= limit) return { ok: false, reason: "No swap credits left" };
  return { ok: true, free };
}

/** Does this team have at least one legal replacement available right now (in `slots`, if given)? */
export function hasLegalPick(season: Season, teamId: string, episode: number, slots?: number[]): boolean {
  for (const slot of slots ?? replaceableSlots(season, teamId, episode))
    for (const c of season.castaways) if (replacementCheck(season, teamId, slot, c.id, episode).ok) return true;
  return false;
}

/** The slots a turn may fill: its own slot, or (on a window opened before turns were per castaway) any open slot. */
export function turnSlots(season: Season, turn: PickTurn, episode: number): number[] {
  const open = replaceableSlots(season, turn.teamId, episode);
  return turn.slot === undefined ? open : open.filter((s) => s === turn.slot);
}

/** A team's turn to show it: the one it's on now, else its next one, else its last. */
export function teamTurn(w: PickWindow, teamId: string): PickTurn | undefined {
  const mine = w.turns.filter((t) => t.teamId === teamId);
  return mine.find((t) => t.status === "UP_NOW") ?? mine.find((t) => t.status === "WAITING") ?? mine.at(-1);
}

/** How many more replacements the team could make, bounded by open slots and swap credits/free entitlements. */
export function picksRemaining(season: Season, teamId: string, episode: number): number {
  const roster = effectiveRoster(season, teamId, episode);
  const open = replaceableSlots(season, teamId, episode);
  const free = open.filter((i) => isFree(season, roster[i])).length;
  const limit = season.config.swapCreditLimit;
  const credits = limit === null ? Infinity : Math.max(limit - swapsUsed(season, teamId), 0);
  return free + Math.min(open.length - free, credits);
}

export const currentTurn = (w: PickWindow) => w.turns.find((t) => t.status === "UP_NOW");
export const openWindow = (season: Season) => season.windows.find((w) => w.status === "OPEN");

/** A saved turn for one queue entry. */
function turnFrom(q: ReturnType<typeof buildPickQueue>[number]): PickTurn {
  return {
    sequence: q.sequence,
    teamId: q.teamId,
    pointsAtOpen: q.pointsAtOpen,
    rankAtOpen: q.rankAtOpen,
    openSlots: q.openSlots,
    ...(q.out !== undefined ? { slot: q.slot, out: q.out } : {}),
    eligible: q.eligible,
    ...(q.drawn ? { tieDrawn: true } : {}),
    status: q.eligible ? "WAITING" : "AUTO_SKIPPED",
    picks: 0,
    ...(q.eligible ? {} : { skipReason: q.skipReason }),
  };
}

/** A fixed pseudo-random sequence from a string, so a queue re-drawn on load comes out the same every time. */
function seededRandom(text: string): () => number {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Rebuilds the open window's queue as one turn per castaway to replace, in rounds by the order castaways left — for a
 * window opened with one turn per team, as long as nobody has picked in it yet. Otherwise returns the season as is.
 */
export function requeueOpenWindow(season: Season): Season {
  const w = openWindow(season);
  if (!w || w.turns.some((t) => t.slot !== undefined || t.picks > 0) || season.transactions.some((t) => t.windowAfterEpisode === w.afterEpisode)) return season;
  const next = clone(season);
  const nw = openWindow(next)!;
  nw.turns = buildPickQueue(next, nw.afterEpisode, seededRandom(`${next.id}:${nw.id}`)).map(turnFrom);
  return advance(next, nw.openedAt);
}

/** Why the commissioner cannot open a pick window after `afterEpisode` right now, or null if they can. */
export function windowBlock(season: Season, afterEpisode: number): string | null {
  if (season.status !== "ACTIVE") return "The season is not active.";
  if (openWindow(season)) return "A pick window is already open. Close it first.";
  if (season.windows.some((w) => w.afterEpisode === afterEpisode)) return "A window was already held after that episode.";
  if (afterEpisode !== latestPublished(season)) return "A window can only be opened after the most recently published episode.";
  const nextEp = season.episodes.find((e) => e.number === afterEpisode + 1);
  if (!nextEp) return "That was the last episode, so there is nothing left to pick for.";
  if (nextEp.rosterPolicy !== "EFFECTIVE") return `${nextEp.title} scores a fixed roster, so swaps would not change any score.`;
  if (!buildPickQueue(season, afterEpisode).some((q) => q.eligible)) return "No team has an eligible replacement to make.";
  return null;
}

/**
 * The commissioner opens the window after `afterEpisode`. The reverse-standings queue is frozen now and is never
 * re-sorted, even if a score is corrected later (guide §5.2). There is no time limit on any turn.
 */
/** Opens the pick window after an episode, fixing its queue. Ties on points under RANDOM_DRAW are drawn here, once. */
export function openPickWindow(season: Season, afterEpisode: number, at: string, actor: string, random: () => number = Math.random): Result {
  const block = windowBlock(season, afterEpisode);
  if (block) throw new Error(block);
  const turns = buildPickQueue(season, afterEpisode, random).map(turnFrom);
  const window: PickWindow = { id: `w${afterEpisode}`, afterEpisode, status: "OPEN", openedAt: at, turns };
  const next = clone(season);
  next.windows.push(window);
  return { season: advance(next, at), audit: [ev(season, actor, "pick_window", window.id, "OPEN", { afterEpisode, queue: turns.map((t) => t.teamId), ...(turns.some((t) => t.tieDrawn) ? { tieDrawn: turns.filter((t) => t.tieDrawn).map((t) => t.teamId) } : {}) })] };
}

/**
 * Moves the queue on: teams with no legal pick are auto-skipped with a reason, the next team becomes Up Now, and the
 * window closes when everyone has been through. Nothing here depends on the clock.
 */
export function advance(season: Season, at: string): Season {
  const next = clone(season);
  for (const w of next.windows) {
    if (w.status !== "OPEN") continue;
    const episode = w.afterEpisode + 1;
    for (let guard = 0; guard < 200; guard++) {
      if (currentTurn(w)) break;
      const waiting = w.turns.find((t) => t.status === "WAITING");
      if (!waiting) {
        w.status = "CLOSED";
        w.closedAt = at;
        break;
      }
      if (!hasLegalPick(next, waiting.teamId, episode, turnSlots(next, waiting, episode))) {
        waiting.status = "AUTO_SKIPPED";
        waiting.skipReason = outOfCredits(next, waiting, episode) ? NO_CREDITS : "No eligible pick when its turn came";
        continue;
      }
      waiting.status = "UP_NOW";
      waiting.startedAt = at;
    }
  }
  return next;
}

function turnFor(season: Season, teamId: string): { window: PickWindow; turn: PickTurn } {
  const window = openWindow(season);
  const turn = window && currentTurn(window);
  if (!window || !turn || turn.teamId !== teamId) throw new Error("It isn't this team's turn to pick.");
  return { window, turn };
}

/** One replacement in the current team's turn. The team stays Up Now while it still has a legal pick. */
export function makeReplacement(season: Season, teamId: string, slot: number, incoming: string, actor: string, at: string, reason?: string): Result {
  const { window: w0, turn: t0 } = turnFor(season, teamId);
  const episode = w0.afterEpisode + 1;
  if (t0.slot !== undefined && slot !== t0.slot) {
    throw new Error(`This turn replaces ${season.castaways.find((c) => c.id === t0.out)?.name ?? "another castaway"}; your other open slot gets its own turn.`);
  }
  const legal = replacementCheck(season, teamId, slot, incoming, episode);
  if (!legal.ok) throw new Error(legal.reason);

  const next = clone(season);
  const { window, turn } = turnFor(next, teamId);
  const outgoing = effectiveRoster(next, teamId, episode)[slot];
  const order = Math.max(0, ...next.transactions.map((t) => t.order ?? 0)) + 1;
  const tx: Transaction = {
    id: `tx${next.transactions.length + 1}`,
    team: teamId,
    slot,
    out: outgoing,
    in: incoming,
    windowAfterEpisode: window.afterEpisode,
    effectiveEpisode: episode,
    order,
    at,
    by: actor,
    ...(legal.free ? { free: true, note: "Free replacement" } : {}),
  };
  next.transactions.push(tx);
  turn.picks += 1;
  const audit = [ev(season, actor, "roster", teamId, "REPLACE", { slot: season.slots[slot].name, out: outgoing, in: incoming, free: !!legal.free, window: window.id }, reason)];
  // Out of legal picks (its slot filled, no credits, nobody left to take): the turn ends by itself.
  if (!hasLegalPick(next, teamId, episode, turnSlots(next, turn, episode))) {
    turn.status = "COMPLETED";
    turn.completedAt = at;
  }
  return { season: advance(next, at), audit };
}

/** "Done / Pass remaining picks": ends the turn, keeping any unused swap credits. The commissioner can also skip a team. */
export function endTurn(season: Season, teamId: string, actor: string, at: string, opts: { reason?: string; skipped?: boolean } = {}): Result {
  const next = clone(season);
  const { window, turn } = turnFor(next, teamId);
  turn.status = turn.picks > 0 ? "COMPLETED" : "PASSED";
  if (opts.skipped) turn.skipReason = "Skipped by the commissioner";
  turn.completedAt = at;
  return { season: advance(next, at), audit: [ev(season, actor, "pick_window", window.id, opts.skipped ? "SKIP_TURN" : "END_TURN", { team: teamId, picks: turn.picks }, opts.reason)] };
}

/**
 * The commissioner moves the team that's up (taking too long) to the back of the line: the turn isn't lost, it waits
 * behind everyone still to pick, and the next team is up. Not possible when nobody else is waiting.
 */
export function sendTurnToBack(season: Season, actor: string, at: string, reason?: string): Result {
  const w0 = openWindow(season);
  const up0 = w0 && currentTurn(w0);
  if (!w0 || !up0) throw new Error("Nobody is up right now.");
  if (!w0.turns.some((t) => t.status === "WAITING")) throw new Error(`Nobody else is waiting, so this team would just be up again. Let them finish, or close the window.`);
  const next = clone(season);
  const w = openWindow(next)!;
  const i = w.turns.findIndex((t) => t.status === "UP_NOW");
  const [turn] = w.turns.splice(i, 1);
  turn.status = "WAITING";
  delete turn.startedAt;
  turn.bumped = (turn.bumped ?? 0) + 1;
  w.turns.push(turn);
  w.turns.forEach((t, n) => (t.sequence = n + 1));
  return {
    season: advance(next, at),
    audit: [ev(season, actor, "pick_window", w.id, "SEND_TO_BACK", { team: turn.teamId, ...(turn.out ? { replacing: turn.out } : {}), position: turn.sequence }, reason)],
  };
}

/** The skip reason for a turn whose team has used all its swap credits. */
export const NO_CREDITS = "No eligible pick — no swap credits left";

const creditsLeft = (season: Season, teamId: string) => {
  const limit = season.config.swapCreditLimit;
  return limit === null ? Infinity : limit - swapsUsed(season, teamId);
};

/** The turn has a castaway to replace, but only with a swap credit, and the team has none left. */
function outOfCredits(season: Season, turn: PickTurn, episode: number): boolean {
  const roster = effectiveRoster(season, turn.teamId, episode);
  const slots = turnSlots(season, turn, episode);
  return slots.length > 0 && slots.every((s) => !isFree(season, roster[s])) && creditsLeft(season, turn.teamId) <= 0;
}

/**
 * Sets the swap credit limit and re-checks the open window: a team now out of credits loses its remaining turns there,
 * unless the replacement is free (e.g. after a medical evacuation), and if it was up the next team is up. Swaps already
 * made stand, even past the new limit.
 */
export function setSwapCreditLimit(season: Season, limit: number | null, at: string): Season {
  const next = clone(season);
  next.config.swapCreditLimit = limit;
  const w = openWindow(next);
  if (w) {
    const episode = w.afterEpisode + 1;
    for (const t of w.turns) {
      if ((t.status === "UP_NOW" || t.status === "WAITING") && t.picks === 0 && outOfCredits(next, t, episode)) {
        t.status = "AUTO_SKIPPED";
        t.skipReason = NO_CREDITS;
        delete t.startedAt;
      }
    }
  }
  return advance(next, at);
}

/** The commissioner ends the window. Teams that have not acted are marked as passed. */
export function closePickWindow(season: Season, actor: string, at: string, reason?: string): Result {
  const w0 = openWindow(season);
  if (!w0) throw new Error("There is no open pick window.");
  const next = clone(season);
  const w = openWindow(next)!;
  for (const t of w.turns) {
    if (t.status === "WAITING" || t.status === "UP_NOW") {
      t.status = t.picks > 0 ? "COMPLETED" : "PASSED";
      t.skipReason = "Window closed by the commissioner";
      t.completedAt = at;
    }
  }
  w.status = "CLOSED";
  w.closedAt = at;
  return { season: next, audit: [ev(season, actor, "pick_window", w.id, "CLOSE", undefined, reason)] };
}
