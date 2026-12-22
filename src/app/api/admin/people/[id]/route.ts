import { NextRequest, NextResponse } from "next/server";
import { peopleErrorResponse, requireAdmin } from "@/lib/authz";
import { mergePeople, renamePerson, separatePerson, unlinkPerson } from "@/lib/people";

// One change per request:
//   { name }             rename
//   { mergeInto: id }    same person as that player. If either has an account,
//                        this is how the other's games get linked to it.
//   { mergeInto: null }  undo a merge
//   { userId: null }     take this player away from their account
export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const actor = await requireAdmin();
  if (actor instanceof NextResponse) return actor;

  try {
    const body = (await req.json()) as { name?: unknown; mergeInto?: unknown; userId?: unknown };
    if (typeof body.name === "string") await renamePerson(id, body.name);
    else if (body.mergeInto === null) await separatePerson(id);
    else if (typeof body.mergeInto === "string") await mergePeople(id, body.mergeInto);
    else if (body.userId === null) await unlinkPerson(id);
    else return NextResponse.json({ error: "Nothing to change" }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return peopleErrorResponse(err, "Failed to update player");
  }
}
