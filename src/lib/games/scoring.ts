import type { GameDefinition, ScoreField, Standing } from "./types";
import { applyManualWinner, computeStandings } from "./index";

// ---------------------------------------------------------------------------
// Scoring engine
//
// Turns what was entered for a round into scores, and a session into a result.
// The server is the authority: it runs this on every round it is sent and
// ignores any score a client worked out for itself. The web app runs the same
// code for previews and for rounds entered offline, so both always agree.
//
// Keep this directory free of React, Next, Node and database imports so it can
// also be bundled for the phone apps to score while offline.
// ---------------------------------------------------------------------------

export type RoundFields = Record<string, number>;

/** What was entered for one player. Teammates share one set of fields. */
export interface RoundEntry {
  playerId: string;
  fields: RoundFields;
}

export interface ScoredEntry {
  playerId: string;
  score: number;
  // The fields as entered, before tie handling and penalties, so opening the
  // round again and saving it re-applies them rather than compounding them
  metadata: RoundFields;
}

export type ScoreRoundResult =
  | { ok: true; scores: ScoredEntry[] }
  | { ok: false; error: string };

interface ScoringPlayer {
  id: string;
  name: string;
  team?: string | null;
}

type Settings = Record<string, unknown>;

// Marks which player ended the round in games with a trigger player (Skyjo)
export const TRIGGER_FIELD = "triggerPlayer";

const isTeamEntry = (game: GameDefinition) => game.scoreEntry.type === "team-fields";

export const hasTriggerPlayer = (game: GameDefinition): boolean =>
  game.scoreEntry.type === "simple" && !!game.scoreEntry.triggerPlayer;

/** Scores are entered once per target: a team in team-entry games, otherwise a player. */
export function getTargetKey(
  game: GameDefinition,
  player: { id: string; team?: string | null }
): string {
  return isTeamEntry(game) ? player.team ?? player.id : player.id;
}

/** Each target's score from its fields, with ties between targets resolved. */
export function scoreTargets(
  game: GameDefinition,
  fieldsByTarget: Record<string, RoundFields>,
  settings: Settings
): Record<string, number> {
  const entry = game.scoreEntry;
  const result: Record<string, number> = {};
  if (entry.type === "simple") {
    for (const [key, fields] of Object.entries(fieldsByTarget)) result[key] = fields["score"] ?? 0;
    return result;
  }
  const normalized = entry.normalizeFields ? entry.normalizeFields(fieldsByTarget) : fieldsByTarget;
  for (const [key, fields] of Object.entries(normalized)) {
    result[key] = entry.calculateWithSettings
      ? entry.calculateWithSettings(fields, settings)
      : entry.calculate(fields);
  }
  return result;
}

function fieldError(field: ScoreField, value: number): string | null {
  if (field.fieldType === "checkbox") {
    return value === 0 || value === 1 ? null : `${field.label} must be on or off.`;
  }
  if (!Number.isInteger(value)) return `${field.label} must be a whole number.`;
  if (field.min !== undefined && value < field.min) return `${field.label} must be at least ${field.min}.`;
  if (field.max !== undefined && value > field.max) return `${field.label} must be at most ${field.max}.`;
  return null;
}

// Keeps the fields this game knows and checks each one
function readFields(
  game: GameDefinition,
  raw: unknown
): { fields: RoundFields } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "Each entry needs its fields." };
  const input = raw as Record<string, unknown>;
  const entry = game.scoreEntry;
  const known: ScoreField[] =
    entry.type === "simple"
      ? [
          { key: "score", label: entry.label ?? "Score", min: entry.min, max: entry.max },
          ...(entry.triggerPlayer
            ? [{ key: TRIGGER_FIELD, label: "Round ended by", fieldType: "checkbox" as const }]
            : []),
        ]
      : entry.fields;

  const fields: RoundFields = {};
  for (const field of known) {
    const value = input[field.key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { error: `${field.label} must be a number.` };
    }
    const error = fieldError(field, value);
    if (error) return { error };
    fields[field.key] = value;
  }
  return { fields };
}

const sameFields = (a: RoundFields, b: RoundFields) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => (a[k] ?? 0) === (b[k] ?? 0));

/**
 * Validate and score one round.
 *
 * `players` is everyone the round may include. In team-entry games one entry
 * per team is enough: teammates without an entry of their own get their
 * team's score.
 */
export function scoreRound(
  game: GameDefinition,
  players: ScoringPlayer[],
  entries: Array<{ playerId: string; fields: unknown }>,
  settings: Settings
): ScoreRoundResult {
  const fail = (error: string): ScoreRoundResult => ({ ok: false, error });
  if (entries.length === 0) return fail("entries is required");

  const playerById = new Map(players.map((p) => [p.id, p]));
  const fieldsByTarget: Record<string, RoundFields> = {};
  const targetOrder: Array<{ key: string; playerId: string }> = [];
  const seenPlayers = new Set<string>();

  for (const e of entries) {
    const player = playerById.get(e.playerId);
    if (!player) return fail(`Player ${e.playerId} not in this session`);
    if (seenPlayers.has(player.id)) return fail(`${player.name} is entered twice.`);
    seenPlayers.add(player.id);

    const read = readFields(game, e.fields);
    if ("error" in read) return fail(`${player.name}: ${read.error}`);

    const key = getTargetKey(game, player);
    const existing = Object.hasOwn(fieldsByTarget, key) ? fieldsByTarget[key] : undefined;
    if (!existing) {
      fieldsByTarget[key] = read.fields;
      targetOrder.push({ key, playerId: player.id });
    } else if (!sameFields(existing, read.fields)) {
      return fail(`${player.name} and their teammate have different entries.`);
    }
  }

  const invalid = game.validateRound?.(
    targetOrder.map((t) => ({ playerId: t.playerId, fields: fieldsByTarget[t.key] })),
    settings
  );
  if (invalid) return fail(invalid);

  const scores = scoreTargets(game, fieldsByTarget, settings);

  if (hasTriggerPlayer(game)) {
    const triggers = Object.keys(fieldsByTarget).filter((k) => fieldsByTarget[k][TRIGGER_FIELD] === 1);
    if (triggers.length > 1) return fail("Only one player can end the round.");
    const [trigger] = triggers;
    // Ending the round without having the lowest score multiplies that score
    if (trigger !== undefined && scores[trigger] > Math.min(...Object.values(scores))) {
      scores[trigger] = Math.round(scores[trigger] * triggerMultiplier(settings));
    }
  }

  return {
    ok: true,
    scores: players
      .filter((p) => Object.hasOwn(fieldsByTarget, getTargetKey(game, p)))
      .map((p) => {
        const key = getTargetKey(game, p);
        return { playerId: p.id, score: scores[key], metadata: { ...fieldsByTarget[key] } };
      }),
  };
}

// Sessions created before select values were typed store this as a string
function triggerMultiplier(settings: Settings): number {
  const raw = settings["triggerPenalty"];
  if (typeof raw === "number") return raw;
  if (typeof raw === "string") return parseFloat(raw) || 2;
  return 2;
}

// ---------------------------------------------------------------------------
// Session result
// ---------------------------------------------------------------------------

export interface ScorableSession {
  gameId: string;
  status: string;
  settings: string | null;
  players: Array<ScoringPlayer & { active: boolean }>;
  rounds: Array<{
    roundNumber: number;
    scores: Array<{ playerId: string; score: number; metadata?: string | null }>;
  }>;
}

export interface SessionResult {
  standings: Standing[];
  // The score that ends the game, or null when it has no limit
  targetScore: number | null;
  targetLabel: string | null;
  // True when the lowest total is the best one
  lowestWins: boolean;
}

export function parseSettings(settings: string | null | undefined): Settings {
  return JSON.parse(settings || "{}") as Settings;
}

/**
 * Settings without how a game ended. A game in progress has no outcome, so this
 * applies whenever one starts or is reopened.
 */
export function withoutOutcome(settings: Settings): Settings {
  const { manualWinnerId: _winner, wonGame: _won, ...rest } = settings;
  return rest;
}

/**
 * What a new game takes from the settings it is given, which "Again" copies
 * from the game before: the rules, but not how that game ended or its Downforce
 * card, which is kept in df_ settings.
 */
export function settingsForNewGame(settings: Settings): Settings {
  return Object.fromEntries(Object.entries(withoutOutcome(settings)).filter(([key]) => !key.startsWith("df_")));
}

/** Standings and win target for a session. Every screen and the leaderboard read this. */
export function computeResult(game: GameDefinition, session: ScorableSession): SessionResult {
  const settings = parseSettings(session.settings);
  const activePlayers = session.players.filter((p) => p.active);
  const allScores = session.rounds.flatMap((r) =>
    r.scores.map((s) => ({ ...s, roundNumber: r.roundNumber, metadata: s.metadata ?? undefined }))
  );

  let standings = computeStandings(game, activePlayers, allScores, settings);

  // How a game was ended only counts once it is over
  if (session.status !== "active") {
    const manualWinnerId = settings["manualWinnerId"];
    if (typeof manualWinnerId === "string" && manualWinnerId) {
      standings = applyManualWinner(standings, manualWinnerId);
    }
    // Single-player sessions record the result explicitly ("Did you win?").
    // That answer beats anything the score implies.
    const wonGame = settings["wonGame"];
    if (activePlayers.length === 1 && typeof wonGame === "boolean") {
      standings = standings.map((s) => ({ ...s, isWinning: wonGame }));
    }
  }

  const winCondition = game.winCondition;
  const configured =
    (game.targetScoreSettingKey ? (settings[game.targetScoreSettingKey] as number | undefined) : undefined) ??
    (settings["targetScore"] as number | undefined);
  const targetScore = (configured && configured > 0 ? configured : undefined) ?? winCondition.targetScore ?? null;

  // Lowest-wins games are played *until* someone hits the target, so "first to"
  // would read backwards for them.
  const lowestWins =
    winCondition.type === "lowest" ||
    (winCondition.type === "target" && winCondition.direction === "until-exceeded");

  return {
    standings,
    targetScore,
    targetLabel: targetScore === null ? null : lowestWins ? `Ends at ${targetScore}` : `First to ${targetScore}`,
    lowestWins,
  };
}
