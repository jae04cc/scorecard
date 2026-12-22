import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { peopleErrorResponse, requireAdmin } from "@/lib/authz";
import { PeopleError, linkPerson, mergePeople, renamePerson, separatePerson } from "@/lib/people";

// One change per request:
//   { name }              rename
//   { mergeInto: id }     make this another name for that player
//   { mergeInto: null }   undo a merge
//   { userId: id | null } link to an account, or unlink
export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const actor = await requireAdmin();
  if (actor instanceof NextResponse) return actor;

  try {
    const body = (await req.json()) as { name?: unknown; mergeInto?: unknown; userId?: unknown };
    if (typeof body.name === "string") await renamePerson(id, body.name);
    else if (body.mergeInto === null) await separatePerson(id);
    else if (typeof body.mergeInto === "string") await mergePeople(id, body.mergeInto);
    else if (body.userId === null) await linkPerson(id, null);
    else if (typeof body.userId === "string") {
      const user = await db.query.users.findFirst({ where: eq(users.id, body.userId) });
      if (!user) throw new PeopleError("Account not found", 404);
      await linkPerson(id, user.id);
    } else return NextResponse.json({ error: "Nothing to change" }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return peopleErrorResponse(err, "Failed to update player");
  }
}
