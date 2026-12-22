import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sessionPlayers, sessions } from "@/lib/db/schema";
import { generateId } from "@/lib/utils";
import { eq, max } from "drizzle-orm";
import { peopleErrorResponse, requireSessionAccess } from "@/lib/authz";
import { resolvePlayers } from "@/lib/people";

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
    const { name, team } = body as { name: string; team?: string };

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
      team: team ?? null,
      active: true,
    };

    await db.insert(sessionPlayers).values(newPlayer);
    return NextResponse.json(newPlayer, { status: 201 });
  } catch (err) {
    return peopleErrorResponse(err, "Failed to add player");
  }
}
