import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sessionPlayers } from "@/lib/db/schema";
import { and, eq, ne } from "drizzle-orm";
import { peopleErrorResponse, requirePlayerInSession } from "@/lib/authz";
import { resolvePlayers } from "@/lib/people";

// Soft-remove a player from an active session
export async function DELETE(
  _req: NextRequest,
  props: { params: Promise<{ id: string; playerId: string }> }
) {
  const params = await props.params;
  const actor = await requirePlayerInSession(params.id, params.playerId);
  if (actor instanceof NextResponse) return actor;

  try {
    await db
      .update(sessionPlayers)
      .set({ active: false })
      .where(eq(sessionPlayers.id, params.playerId));

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to remove player" }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  props: { params: Promise<{ id: string; playerId: string }> }
) {
  const params = await props.params;
  const actor = await requirePlayerInSession(params.id, params.playerId);
  if (actor instanceof NextResponse) return actor;

  try {
    const body = await req.json();
    const { name, team, active } = body as {
      name?: string;
      team?: string | null;
      active?: boolean;
    };

    const updates: Partial<typeof sessionPlayers.$inferInsert> = {};
    if (name !== undefined) {
      const others = await db.query.sessionPlayers.findMany({
        where: and(
          eq(sessionPlayers.sessionId, params.id),
          eq(sessionPlayers.active, true),
          ne(sessionPlayers.id, params.playerId)
        ),
      });
      const [resolved] = await resolvePlayers([name], others);
      updates.name = resolved.name;
      updates.personId = resolved.personId;
    }
    if (team !== undefined) updates.team = team;
    if (active !== undefined) updates.active = active;

    await db
      .update(sessionPlayers)
      .set(updates)
      .where(eq(sessionPlayers.id, params.playerId));

    return NextResponse.json({ ok: true });
  } catch (err) {
    return peopleErrorResponse(err, "Failed to update player");
  }
}
