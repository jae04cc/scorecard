import { NextRequest, NextResponse } from "next/server";
import { peopleErrorResponse, requireAccount } from "@/lib/authz";
import { PeopleError, claimPerson, linkPerson, listPeople, loadDirectory, separatePerson, setNameForUser } from "@/lib/people";

// Who the signed-in user is in games
export const dynamic = "force-dynamic";

async function currentPerson(userId: string) {
  const mine = (await listPeople()).find((p) => p.userId === userId);
  return mine ? { id: mine.id, name: mine.name, games: mine.games, aliases: mine.aliases } : null;
}

export async function GET() {
  const account = await requireAccount();
  if (account instanceof NextResponse) return account;
  try {
    return NextResponse.json({ person: await currentPerson(account.userId) });
  } catch (err) {
    return peopleErrorResponse(err, "Failed to fetch player");
  }
}

// { name } sets the name they play under. { claimId } says a player without an
// account is them, which adds that player's games to theirs.
export async function PATCH(req: NextRequest) {
  const account = await requireAccount();
  if (account instanceof NextResponse) return account;
  try {
    const { name, claimId } = (await req.json()) as { name?: unknown; claimId?: unknown };
    if (typeof claimId === "string") await claimPerson(account.userId, claimId);
    else if (typeof name === "string") await setNameForUser(account.userId, name);
    else return NextResponse.json({ error: "name or claimId is required" }, { status: 400 });
    return NextResponse.json({ person: await currentPerson(account.userId) });
  } catch (err) {
    return peopleErrorResponse(err, "Failed to update player");
  }
}

// ?id= one of their other names, to separate it again, or their player, to let
// go of it altogether
export async function DELETE(req: NextRequest) {
  const account = await requireAccount();
  if (account instanceof NextResponse) return account;
  try {
    const id = new URL(req.url).searchParams.get("id") ?? "";
    const directory = await loadDirectory();
    const person = directory.get(id);
    if (!person || directory.rootOf(id)?.userId !== account.userId) throw new PeopleError("Player not found", 404);
    if (person.mergedInto) await separatePerson(id);
    else await linkPerson(id, null);
    return NextResponse.json({ person: await currentPerson(account.userId) });
  } catch (err) {
    return peopleErrorResponse(err, "Failed to update player");
  }
}
