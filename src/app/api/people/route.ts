import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { appSettings } from "@/lib/db/schema";
import { requireUser } from "@/lib/authz";
import { listPeople } from "@/lib/people";

// Reads the database per-request — must never be prerendered at build time.
export const dynamic = "force-dynamic";

// Everyone who can be picked for a game, most recently played first. When
// stats are kept per user, that is only the people in the caller's own games.
export async function GET() {
  const actor = await requireUser();
  if (actor instanceof NextResponse) return actor;

  try {
    const visibility = await db.query.appSettings.findFirst({ where: eq(appSettings.key, "stats_visibility") });
    const scoped = actor.authEnabled && !actor.isAdmin && visibility?.value === "scoped";
    const list = await listPeople(scoped ? actor.userId ?? "" : undefined);
    return NextResponse.json(
      list.map((p) => ({
        id: p.id,
        name: p.name,
        aliases: p.aliases.map((a) => a.name),
        games: p.games,
        hasAccount: p.userId !== null,
      }))
    );
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to fetch players" }, { status: 500 });
  }
}
