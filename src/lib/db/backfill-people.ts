import type { Client } from "@libsql/client";
import { generateId } from "@/lib/utils";
import { cleanName, isPlaceholderName, nameKey } from "@/lib/names";

/**
 * Gives every player typed into a game the person of that name, creating the
 * ones that don't exist yet.
 *
 * Runs at every start, and only touches players without a person: all of them
 * the first time, none after that. If an older version of the app is put back
 * for a while, the games it adds are picked up the next time this one starts.
 */
export async function backfillPeople(client: Client): Promise<void> {
  const { rows } = await client.execute(
    "SELECT name, COUNT(*) AS uses FROM session_players WHERE person_id IS NULL GROUP BY name"
  );

  // One person per key, under the spelling used most
  const byKey = new Map<string, { name: string; uses: number; spellings: string[] }>();
  for (const row of rows) {
    const spelling = String(row.name);
    const key = nameKey(spelling);
    if (!key || isPlaceholderName(spelling)) continue;
    const uses = Number(row.uses);
    const entry = byKey.get(key);
    if (!entry) {
      byKey.set(key, { name: cleanName(spelling), uses, spellings: [spelling] });
      continue;
    }
    entry.spellings.push(spelling);
    if (uses > entry.uses) {
      entry.name = cleanName(spelling);
      entry.uses = uses;
    }
  }
  if (byKey.size === 0) return;

  await client.batch(
    [...byKey].flatMap(([key, { name, spellings }]) => [
      {
        sql: "INSERT INTO people (id, name, name_key, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (name_key) DO NOTHING",
        args: [generateId(), name, key, Date.now()],
      },
      ...spellings.map((spelling) => ({
        sql: `UPDATE session_players SET person_id = (SELECT id FROM people WHERE name_key = ?)
              WHERE person_id IS NULL AND name = ?`,
        args: [key, spelling],
      })),
    ]),
    "write"
  );
}
