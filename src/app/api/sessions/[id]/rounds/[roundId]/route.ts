import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { rounds, roundScores, sessions } from "@/lib/db/schema";
import { generateId } from "@/lib/utils";
import { getGame } from "@/lib/games";
import { parseSettings, scoreRound } from "@/lib/games/scoring";
import { readRoundEntries } from "@/lib/rounds";
import { eq } from "drizzle-orm";
import { requireRoundInSession } from "@/lib/authz";

// Update scores for an existing round (full replace)
export async function PUT(
  req: NextRequest,
  props: { params: Promise<{ id: string; roundId: string }> }
) {
  const params = await props.params;
  const actor = await requireRoundInSession(params.id, params.roundId);
  if (actor instanceof NextResponse) return actor;

  try {
    const session = await db.query.sessions.findFirst({
      where: eq(sessions.id, params.id),
      with: { players: { orderBy: (p, { asc }) => [asc(p.position)] } },
    });
    if (!session) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    const game = getGame(session.gameId);
    if (!game) {
      return NextResponse.json({ error: "Unknown game" }, { status: 500 });
    }

    const entries = readRoundEntries(game, await req.json());
    if (!entries) {
      return NextResponse.json({ error: "entries is required" }, { status: 400 });
    }

    // A player removed since the round was played can still be part of it
    const listed = new Set(entries.map((e) => e.playerId));
    const players = session.players.filter((p) => p.active || listed.has(p.id));
    const scored = scoreRound(game, players, entries, parseSettings(session.settings));
    if (!scored.ok) {
      return NextResponse.json({ error: scored.error }, { status: 400 });
    }

    await db.batch([
      db.delete(roundScores).where(eq(roundScores.roundId, params.roundId)),
      db.insert(roundScores).values(
        scored.scores.map((s) => ({
          id: generateId(),
          roundId: params.roundId,
          playerId: s.playerId,
          score: s.score,
          metadata: JSON.stringify(s.metadata),
        }))
      ),
    ]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to update round" }, { status: 500 });
  }
}

export async function DELETE(
  _req: NextRequest,
  props: { params: Promise<{ id: string; roundId: string }> }
) {
  const params = await props.params;
  const actor = await requireRoundInSession(params.id, params.roundId);
  if (actor instanceof NextResponse) return actor;

  try {
    await db.delete(rounds).where(eq(rounds.id, params.roundId));
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to delete round" }, { status: 500 });
  }
}
