import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { people, sessionPlayers, sessions, type Person } from "@/lib/db/schema";
import { generateId } from "@/lib/utils";
import { MAX_NAME_LENGTH, cleanName, isPlaceholderName, nameKey } from "@/lib/names";

// ---------------------------------------------------------------------------
// People: who the players are across games. See the table in db/schema.ts.
//
// "Root" means a person who isn't merged into another. Games keep pointing at
// the row they were played under; reading them goes through rootOf().
// ---------------------------------------------------------------------------

/** A request that can't be done, with a message to show the user. */
export class PeopleError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409,
    // The existing person whose name got in the way, when they have no account
    readonly claimableId?: string
  ) {
    super(message);
  }
}

export class Directory {
  private byId: Map<string, Person>;
  private byKey: Map<string, Person>;

  constructor(readonly rows: Person[]) {
    this.byId = new Map(rows.map((p) => [p.id, p]));
    this.byKey = new Map(rows.map((p) => [p.nameKey, p]));
  }

  rootOf(personId: string | null): Person | undefined {
    const person = personId ? this.byId.get(personId) : undefined;
    return person?.mergedInto ? this.byId.get(person.mergedInto) : person;
  }

  get(personId: string): Person | undefined {
    return this.byId.get(personId);
  }

  /** The exact row holding this name, merged or not. */
  named(name: string): Person | undefined {
    return this.byKey.get(nameKey(name));
  }

  forUser(userId: string): Person | undefined {
    return this.rows.find((p) => p.userId === userId);
  }

  aliasesOf(rootId: string): Person[] {
    return this.rows.filter((p) => p.mergedInto === rootId);
  }
}

export async function loadDirectory(): Promise<Directory> {
  return new Directory(await db.select().from(people));
}

/** Shows players under the name they go by now rather than the one typed then. */
export function withCurrentNames<
  P extends { name: string; personId: string | null },
  S extends { players: P[] },
>(directory: Directory, session: S): S {
  return {
    ...session,
    players: session.players.map((p) => {
      const root = directory.rootOf(p.personId);
      // Placing the root's id here lets clients match players to people
      return root ? { ...p, name: root.name, personId: root.id } : p;
    }),
  };
}

export interface ResolvedPlayer {
  name: string;
  personId: string | null;
}

/**
 * Turns the names typed for a game into people, adding anyone new. An old or
 * merged name finds its person. `alreadyIn` is who is in the game already.
 */
export async function resolvePlayers(
  names: string[],
  alreadyIn: Array<{ name: string; personId: string | null }> = []
): Promise<ResolvedPlayer[]> {
  const typed = names.map(cleanName);
  if (typed.some((n) => !n)) throw new PeopleError("Player name is required", 400);

  let directory = await loadDirectory();
  const added = typed.filter((n) => !isPlaceholderName(n) && !directory.named(n));

  // Check the ones already known before adding anyone
  const taken = new Map<string, string>();
  for (const p of alreadyIn) taken.set(directory.rootOf(p.personId)?.id ?? nameKey(p.name), p.name);
  for (const name of typed) {
    const root = directory.rootOf(directory.named(name)?.id ?? null);
    const key = root?.id ?? nameKey(name);
    const other = taken.get(key);
    if (other !== undefined) {
      throw new PeopleError(
        nameKey(other) === nameKey(name)
          ? `"${name}" is already in this game.`
          : `"${other}" and "${name}" are the same player.`,
        400
      );
    }
    taken.set(key, name);
  }

  if (added.length > 0) {
    await db
      .insert(people)
      .values(added.map((name) => ({ id: generateId(), name, nameKey: nameKey(name), createdAt: new Date() })))
      .onConflictDoNothing();
    directory = await loadDirectory();
  }

  return typed.map((name) => {
    if (isPlaceholderName(name)) return { name, personId: null };
    const root = directory.rootOf(directory.named(name)!.id)!;
    return { name: root.name, personId: root.id };
  });
}

function requireRoot(directory: Directory, personId: string): Person {
  const root = directory.rootOf(personId);
  if (!root) throw new PeopleError("Player not found", 404);
  return root;
}

// Every person row that counts as this person
const idsOf = (directory: Directory, rootId: string) => [
  rootId,
  ...directory.aliasesOf(rootId).map((p) => p.id),
];

async function sessionIdsOf(personIds: string[]): Promise<string[]> {
  const rows = await db
    .select({ sessionId: sessionPlayers.sessionId, active: sessionPlayers.active })
    .from(sessionPlayers)
    .where(inArray(sessionPlayers.personId, personIds));
  return rows.filter((r) => r.active).map((r) => r.sessionId);
}

const hasPlayed = async (personIds: string[]) =>
  (await db.select({ id: sessionPlayers.id }).from(sessionPlayers).where(inArray(sessionPlayers.personId, personIds)).limit(1))
    .length > 0;

/** Makes `fromId` another name for `intoId`. Their games count together. */
export async function mergePeople(fromId: string, intoId: string): Promise<void> {
  const directory = await loadDirectory();
  const from = requireRoot(directory, fromId);
  const into = requireRoot(directory, intoId);
  if (from.id === into.id) throw new PeopleError("Those are already the same player.", 400);
  if (from.userId && into.userId) {
    throw new PeopleError(`${from.name} and ${into.name} each have their own account.`);
  }

  const theirs = new Set(await sessionIdsOf(idsOf(directory, from.id)));
  const together = new Set((await sessionIdsOf(idsOf(directory, into.id))).filter((id) => theirs.has(id))).size;
  if (together > 0) {
    throw new PeopleError(
      `${from.name} and ${into.name} have played in the same game, so they can't be the same player.`
    );
  }

  await db.batch([
    db
      .update(people)
      .set({ mergedInto: into.id, userId: null })
      .where(or(eq(people.id, from.id), eq(people.mergedInto, from.id))),
    db.update(people).set({ userId: into.userId ?? from.userId }).where(eq(people.id, into.id)),
  ]);
}

/** Undoes a merge. A name nobody has played under is dropped instead. */
export async function separatePerson(aliasId: string): Promise<void> {
  const directory = await loadDirectory();
  const alias = directory.get(aliasId);
  if (!alias?.mergedInto) throw new PeopleError("Player not found", 404);
  if (await hasPlayed([alias.id])) {
    await db.update(people).set({ mergedInto: null }).where(eq(people.id, alias.id));
  } else {
    await db.delete(people).where(eq(people.id, alias.id));
  }
}

function checkName(name: string): string {
  const cleaned = cleanName(name);
  if (!cleaned) throw new PeopleError("Enter a name.", 400);
  if (cleaned.length > MAX_NAME_LENGTH) throw new PeopleError(`Names can be up to ${MAX_NAME_LENGTH} characters.`, 400);
  if (isPlaceholderName(cleaned)) throw new PeopleError(`"${cleaned}" is used for players without a name.`, 400);
  return cleaned;
}

function nameTaken(directory: Directory, holder: Person): PeopleError {
  const root = directory.rootOf(holder.id)!;
  const message =
    root.id === holder.id
      ? `There is already a player called ${root.name}.`
      : `${holder.name} is another name for ${root.name}.`;
  return new PeopleError(message, 409, root.userId ? undefined : root.id);
}

/** Changes the name a person goes by. The old one keeps finding them. */
export async function renamePerson(personId: string, newName: string): Promise<void> {
  const name = checkName(newName);
  const directory = await loadDirectory();
  const person = requireRoot(directory, personId);
  const key = nameKey(name);

  if (key === person.nameKey) {
    await db.update(people).set({ name }).where(eq(people.id, person.id));
    return;
  }

  const holder = directory.named(name);
  if (holder && holder.mergedInto !== person.id) throw nameTaken(directory, holder);

  const rename = db.update(people).set({ name, nameKey: key }).where(eq(people.id, person.id));
  if (holder) {
    // Going back to one of their other names: the two rows trade names. The
    // key is unique, so the other row steps aside first.
    await db.batch([
      db.update(people).set({ nameKey: `swap:${holder.id}` }).where(eq(people.id, holder.id)),
      rename,
      db.update(people).set({ name: person.name, nameKey: person.nameKey }).where(eq(people.id, holder.id)),
    ]);
  } else if (await hasPlayed(idsOf(directory, person.id))) {
    await db.batch([
      rename,
      db.insert(people).values({
        id: generateId(),
        name: person.name,
        nameKey: person.nameKey,
        mergedInto: person.id,
        createdAt: new Date(),
      }),
    ]);
  } else {
    await rename;
  }
}

/** Sets the name an account plays under, adding their person if they have none. */
export async function setNameForUser(userId: string, newName: string): Promise<void> {
  const directory = await loadDirectory();
  const mine = directory.forUser(userId);
  if (mine) return renamePerson(mine.id, newName);
  const name = checkName(newName);
  const holder = directory.named(name);
  if (holder) throw nameTaken(directory, holder);
  await db.insert(people).values({ id: generateId(), name, nameKey: nameKey(name), userId, createdAt: new Date() });
}

/**
 * Says that this account is that person. Someone who already has a person gets
 * the games added to it under their own name.
 */
export async function claimPerson(userId: string, personId: string): Promise<void> {
  const directory = await loadDirectory();
  const person = requireRoot(directory, personId);
  if (person.userId === userId) return;
  if (person.userId) throw new PeopleError(`${person.name} already belongs to another account.`);
  const mine = directory.forUser(userId);
  if (mine) return mergePeople(person.id, mine.id);
  await db.update(people).set({ userId }).where(and(eq(people.id, person.id), isNull(people.userId)));
}

/** Links a person to an account, or to none. For admins. */
export async function linkPerson(personId: string, userId: string | null): Promise<void> {
  const directory = await loadDirectory();
  const person = requireRoot(directory, personId);
  const current = userId ? directory.forUser(userId) : undefined;
  if (current && current.id !== person.id) {
    throw new PeopleError(`That account already plays as ${current.name}. Merge the two players instead.`);
  }
  await db.update(people).set({ userId }).where(eq(people.id, person.id));
}

export interface PersonSummary {
  id: string;
  name: string;
  userId: string | null;
  // Games played under any of their names
  games: number;
  lastPlayedAt: number | null;
  aliases: Array<{ id: string; name: string; games: number }>;
}

/**
 * Everyone, most recently played first. With `ownerId`, only people in games
 * that account owns, and the account's own person.
 */
export async function listPeople(ownerId?: string): Promise<PersonSummary[]> {
  const [directory, played] = await Promise.all([
    loadDirectory(),
    db
      .select({
        personId: sessionPlayers.personId,
        sessionId: sessions.id,
        createdAt: sessions.createdAt,
        ownerId: sessions.userId,
      })
      .from(sessionPlayers)
      .innerJoin(sessions, eq(sessionPlayers.sessionId, sessions.id))
      .where(eq(sessionPlayers.active, true)),
  ]);

  const visible = ownerId === undefined ? played : played.filter((p) => p.ownerId === ownerId);
  const sessionsByRow = new Map<string, Set<string>>();
  const lastByRoot = new Map<string, number>();
  for (const p of visible) {
    const root = directory.rootOf(p.personId);
    if (!root || !p.personId) continue;
    if (!sessionsByRow.has(p.personId)) sessionsByRow.set(p.personId, new Set());
    sessionsByRow.get(p.personId)!.add(p.sessionId);
    lastByRoot.set(root.id, Math.max(lastByRoot.get(root.id) ?? 0, p.createdAt.getTime()));
  }
  const gamesOf = (id: string) => sessionsByRow.get(id)?.size ?? 0;

  return directory.rows
    .filter((p) => !p.mergedInto)
    .filter((p) => ownerId === undefined || lastByRoot.has(p.id) || p.userId === ownerId)
    .map((p) => {
      const aliases = directory.aliasesOf(p.id).map((a) => ({ id: a.id, name: a.name, games: gamesOf(a.id) }));
      return {
        id: p.id,
        name: p.name,
        userId: p.userId,
        games: aliases.reduce((sum, a) => sum + a.games, gamesOf(p.id)),
        lastPlayedAt: lastByRoot.get(p.id) ?? null,
        aliases,
      };
    })
    .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) || a.name.localeCompare(b.name));
}
