import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sessionPlayers, sessions } from "@/lib/db/schema";
import { generateId } from "@/lib/utils";
import { eq, max } from "drizzle-orm";
import { peopleErrorResponse, requireSessionAccess } from "@/lib/authz";
import { resolvePlayers } from "@/lib/people";
import { canAddPlayer, getGame } from "@/lib/games";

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

    const game = getGame(session.gameId);
    if (session.status !== "active" || !game || !canAddPlayer(game, session.players)) {
      return NextResponse.json({ error: "This game can't take another player." }, { status: 409 });
    }

    const { name } = (await req.json()) as { name: string };

    if (typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Player name is required" }, { status: 400 });
    }

    const [resolved] = await resolvePlayers([name], session.players.filter((p) => p.active));

    const [maxRow] = await db
      .select({ value: max(sessionPlayers.position) })
      .from(sessionPlayers)
      .where(eq(sessionPlayers.sessionId, params.id));

    const newPlayer = {
      id: generateId(),
      sessionId: params.id,
      ...resolved,
      position: (maxRow?.value ?? -1) + 1,
      team: null,
      active: true,
    };

    await db.insert(sessionPlayers).values(newPlayer);
    return NextResponse.json(newPlayer, { status: 201 });
  } catch (err) {
    return peopleErrorResponse(err, "Failed to add player");
  }
}
