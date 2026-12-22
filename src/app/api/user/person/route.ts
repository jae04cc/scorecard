import { NextRequest, NextResponse } from "next/server";
import { peopleErrorResponse, requireAccount } from "@/lib/authz";
import { ensurePersonForUser, listPeople, renamePerson } from "@/lib/people";

// Who the signed-in user is in games. Adding past players to them is up to an
// admin, in /api/admin/people.
export const dynamic = "force-dynamic";

async function personResponse(userId: string) {
  const mine = (await listPeople()).find((p) => p.userId === userId)!;
  return NextResponse.json({
    person: { id: mine.id, name: mine.name, games: mine.games, aliases: mine.aliases.map((a) => a.name) },
  });
}

export async function GET() {
  const account = await requireAccount();
  if (account instanceof NextResponse) return account;
  try {
    await ensurePersonForUser(account.userId);
    return await personResponse(account.userId);
  } catch (err) {
    return peopleErrorResponse(err, "Failed to fetch player");
  }
}

// { name } sets the name they play under
export async function PATCH(req: NextRequest) {
  const account = await requireAccount();
  if (account instanceof NextResponse) return account;
  try {
    const { name } = (await req.json()) as { name?: unknown };
    if (typeof name !== "string") return NextResponse.json({ error: "name is required" }, { status: 400 });
    const person = await ensurePersonForUser(account.userId);
    await renamePerson(person.id, name);
    return await personResponse(account.userId);
  } catch (err) {
    return peopleErrorResponse(err, "Failed to update player");
  }
}
