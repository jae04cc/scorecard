import type { GameDefinition } from "@/lib/games/types";

/**
 * Reads the entries of a round POST or PUT.
 *
 * Clients send what was entered: { playerId, fields }. Rounds queued offline
 * by an older version of the app carry the same values as `metadata`, next to a
 * `score` the client worked out. That score is only used when it is itself what
 * was entered, for a simple game sent without fields.
 */
export function readRoundEntries(
  game: GameDefinition,
  body: unknown
): Array<{ playerId: string; fields: unknown }> | null {
  const entries = (body as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries) || entries.length === 0) return null;
  return entries.map((raw) => {
    const e = (raw ?? {}) as { playerId?: unknown; fields?: unknown; metadata?: unknown; score?: unknown };
    let fields = e.fields ?? e.metadata;
    if (game.scoreEntry.type === "simple" && e.fields === undefined && typeof e.score === "number") {
      fields = { score: e.score, ...(e.metadata as object | undefined) };
    }
    return { playerId: String(e.playerId), fields };
  });
}

/** An id chosen by the client, so sending the same round twice adds it once. */
export function isClientRoundId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(id);
}
