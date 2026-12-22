import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { rounds, roundScores, sessions } from "@/lib/db/schema";
import { generateId } from "@/lib/utils";
import { getGame } from "@/lib/games";
import { parseSettings, scoreRound } from "@/lib/games/scoring";
import { isClientRoundId, readRoundEntries } from "@/lib/rounds";
import { eq, max } from "drizzle-orm";
import { requireSessionAccess } from "@/lib/authz";

export async function POST(
  req: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  const params = await props.params;
  const actor = await requireSessionAccess(params.id);
  if (actor instanceof NextResponse) return actor;

  try {
    const session = await db.query.sessions.findFirst({
      where: eq(sessions.id, params.id),
      with: { players: true },
    });

    if (!session) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const body = await req.json();

    // The same round sent again: a client that lost the reply to its first
    // attempt queues the round and retries. Answer as if this were the first.
    const clientId = isClientRoundId(body?.id) ? body.id : null;
    if (clientId) {
      const existing = await db.query.rounds.findFirst({ where: eq(rounds.id, clientId) });
      if (existing && existing.sessionId === params.id) {
        return NextResponse.json({ roundId: existing.id, roundNumber: existing.roundNumber });
      }
      if (existing) {
        return NextResponse.json({ error: "Round id already in use" }, { status: 409 });
      }
    }

    if (session.status !== "active") {
      return NextResponse.json({ error: "Session is not active" }, { status: 400 });
    }

    const game = getGame(session.gameId);
    if (!game) {
      return NextResponse.json({ error: "Unknown game" }, { status: 500 });
    }

    const entries = readRoundEntries(game, body);
    if (!entries) {
      return NextResponse.json({ error: "entries is required" }, { status: 400 });
    }

    // Scores are worked out here from what was entered, never taken from the client
    const activePlayers = session.players.filter((p) => p.active);
    const scored = scoreRound(game, activePlayers, entries, parseSettings(session.settings));
    if (!scored.ok) {
      return NextResponse.json({ error: scored.error }, { status: 400 });
    }

    // Determine next round number
    const [maxRow] = await db
      .select({ value: max(rounds.roundNumber) })
      .from(rounds)
      .where(eq(rounds.sessionId, params.id));
    const nextRound = (maxRow?.value ?? 0) + 1;

    const roundId = clientId ?? generateId();
    await db.batch([
      db.insert(rounds).values({
        id: roundId,
        sessionId: params.id,
        roundNumber: nextRound,
        createdAt: new Date(),
      }),
      db.insert(roundScores).values(
        scored.scores.map((s) => ({
          id: generateId(),
          roundId,
          playerId: s.playerId,
          score: s.score,
          metadata: JSON.stringify(s.metadata),
        }))
      ),
    ]);

    return NextResponse.json({ roundId, roundNumber: nextRound }, { status: 201 });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to add round" }, { status: 500 });
  }
}
