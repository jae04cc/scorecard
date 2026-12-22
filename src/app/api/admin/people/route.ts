import { NextResponse } from "next/server";
import { peopleErrorResponse, requireAdmin } from "@/lib/authz";
import { listPeople } from "@/lib/people";

export const dynamic = "force-dynamic";

export async function GET() {
  const actor = await requireAdmin();
  if (actor instanceof NextResponse) return actor;
  try {
    return NextResponse.json(await listPeople());
  } catch (err) {
    return peopleErrorResponse(err, "Failed to fetch players");
  }
}
