import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isPlaceholderName, nameKey } from "./names";

// Runs against a real database, one that starts out as the version before
// people existed left it
const dir = mkdtempSync(path.join(tmpdir(), "scorecard-test-"));
const file = path.join(dir, "test.db");
let client: Client;
let lib: typeof import("./people");
let runMigrations: () => Promise<void>;

beforeAll(async () => {
  client = createClient({ url: `file:${file}` });
  await client.executeMultiple(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, game_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL, completed_at INTEGER, settings TEXT DEFAULT '{}', notes TEXT);
    CREATE TABLE session_players (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      name TEXT NOT NULL, position INTEGER NOT NULL, team TEXT, active INTEGER NOT NULL DEFAULT 1);
  `);
  process.env.DATABASE_PATH = file;
  ({ runMigrations } = await import("./db"));
  lib = await import("./people");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

let sessionCount = 0;
async function game(...names: string[]) {
  const id = `s${++sessionCount}`;
  await client.execute({
    sql: "INSERT INTO sessions (id, game_id, created_at) VALUES (?, 'custom', ?)",
    args: [id, sessionCount],
  });
  for (const [i, name] of names.entries()) {
    await client.execute({
      sql: "INSERT INTO session_players (id, session_id, name, position) VALUES (?, ?, ?, ?)",
      args: [`${id}-${i}`, id, name, i],
    });
  }
}

const id = async (name: string) => (await lib.loadDirectory()).named(name)!.id;
const summary = async () =>
  Object.fromEntries((await lib.listPeople()).map((p) => [p.name, [p.games, ...p.aliases.map((a) => a.name).sort()]]));

beforeEach(async () => {
  await runMigrations();
  await client.executeMultiple(`
    DELETE FROM session_players; DELETE FROM sessions; UPDATE people SET merged_into = NULL; DELETE FROM people; DELETE FROM users;
    INSERT INTO users (id, sub, created_at) VALUES ('u1', 'sub1', 0), ('u2', 'sub2', 0);
  `);
  await game("Jake", "Sam");
  await game("Jake", "jak", "Player 3");
  await game("JAKE", "Sam");
  await game("Jacob", "Sam");
  await runMigrations();
});

describe("names", () => {
  it("ignores capitals and spaces when comparing", () => {
    expect(nameKey("  jake   E ")).toBe(nameKey("Jake e"));
    expect(["Player 2", "player 12"].every(isPlaceholderName)).toBe(true);
    expect(["Player", "Player One", "Player 2b"].some(isPlaceholderName)).toBe(false);
  });
});

describe("backfill", () => {
  it("makes one person per name, under the spelling used most, and none for placeholders", async () => {
    expect(await summary()).toEqual({ Jake: [3], Sam: [3], jak: [1], Jacob: [1] });
    const { rows } = await client.execute("SELECT name FROM session_players WHERE person_id IS NULL");
    expect(rows.map((r) => r.name)).toEqual(["Player 3"]);
  });

  it("changes nothing when run again, and picks up games added by an older version", async () => {
    const before = await lib.loadDirectory();
    await runMigrations();
    expect((await lib.loadDirectory()).rows).toEqual(before.rows);
    await game("sam", "New");
    await runMigrations();
    expect(await summary()).toMatchObject({ Sam: [4], New: [1] });
  });

  it("puts games typed under a merged name with the person it was merged into", async () => {
    await lib.mergePeople(await id("Jacob"), await id("Jake"));
    await game("jacob");
    await runMigrations();
    expect(await summary()).toMatchObject({ Jake: [5, "Jacob"] });
  });
});

describe("resolvePlayers", () => {
  it("reuses people however the name is typed, and adds new ones", async () => {
    const resolved = await lib.resolvePlayers([" jake ", "Kim", "Player 3"]);
    expect(resolved).toEqual([
      { name: "Jake", personId: await id("Jake") },
      { name: "Kim", personId: await id("kim") },
      { name: "Player 3", personId: null },
    ]);
  });

  it("finds people by their other names", async () => {
    await lib.mergePeople(await id("Jacob"), await id("Jake"));
    expect(await lib.resolvePlayers(["jacob"])).toEqual([{ name: "Jake", personId: await id("Jake") }]);
    await expect(lib.resolvePlayers(["Jacob", "Jake"])).rejects.toThrow('"Jacob" and "Jake" are the same player.');
  });

  it("refuses someone who is in the game already, without adding anyone", async () => {
    const inGame = [{ name: "Jake", personId: await id("Jake") }];
    await expect(lib.resolvePlayers(["Kim", "JAKE"], inGame)).rejects.toThrow('"JAKE" is already in this game.');
    expect((await lib.loadDirectory()).named("Kim")).toBeUndefined();
  });
});

describe("merging", () => {
  it("counts games together, and apart again once separated", async () => {
    await lib.mergePeople(await id("Jacob"), await id("Jake"));
    expect(await summary()).toEqual({ Jake: [4, "Jacob"], Sam: [3], jak: [1] });
    await lib.separatePerson(await id("Jacob"));
    expect(await summary()).toEqual({ Jake: [3], Sam: [3], jak: [1], Jacob: [1] });
  });

  it("carries other names along and never chains", async () => {
    await lib.mergePeople(await id("Jacob"), await id("jak"));
    await game("Zed", "Amy");
    await runMigrations();
    await lib.mergePeople(await id("Jacob"), await id("Zed"));
    expect(await summary()).toMatchObject({ Zed: [3, "Jacob", "jak"] });
    const zed = await id("Zed");
    expect((await lib.loadDirectory()).rows.filter((p) => p.mergedInto).map((p) => p.mergedInto)).toEqual([zed, zed]);
  });

  it("refuses two players who met in a game, or who both have accounts", async () => {
    await expect(lib.mergePeople(await id("jak"), await id("Jake"))).rejects.toThrow("played in the same game");
    const one = await lib.ensurePersonForUser("u1");
    const two = await lib.ensurePersonForUser("u2");
    await expect(lib.mergePeople(one.id, two.id)).rejects.toThrow("each have their own account");
  });
});

describe("accounts", () => {
  const user = (userId: string, name: string | null, firstName: string | null = null) =>
    client.execute({ sql: "UPDATE users SET name = ?, first_name = ? WHERE id = ?", args: [name, firstName, userId] });

  it("adds a player under the first name, once", async () => {
    await user("u1", "Kim Lee");
    const kim = await lib.ensurePersonForUser("u1");
    expect(kim).toMatchObject({ name: "Kim", userId: "u1" });
    expect(await lib.ensurePersonForUser("u1")).toEqual(kim);
  });

  it("leaves a past player with the same name alone, and uses a longer name", async () => {
    await user("u1", "Jake Ebersole");
    await user("u2", "Jake Ebersole");
    expect((await lib.ensurePersonForUser("u1")).name).toBe("Jake Ebersole");
    expect((await lib.ensurePersonForUser("u2", ["jake", "jakee"])).name).toBe("jakee");
    expect(await summary()).toMatchObject({ Jake: [3] });
  });

  it("never shows an email address, and numbers names when nothing else is free", async () => {
    await user("u1", "kim@example.com");
    expect((await lib.ensurePersonForUser("u1", [undefined, "kim@example.com"])).name).toBe("New player");
    await user("u2", "Jake");
    expect((await lib.ensurePersonForUser("u2")).name).toBe("Jake 2");
  });

  it("gives every account a different player when they arrive together", async () => {
    await user("u1", "Kim");
    await user("u2", "Kim");
    const names = await Promise.all(["u1", "u2", "u1"].map((u) => lib.ensurePersonForUser(u)));
    expect(new Set(names.map((p) => p.id)).size).toBe(2);
    expect(names[0].id).toBe(names[2].id);
  });

  it("adds players for accounts that signed in before accounts had one", async () => {
    await user("u1", "Kim Lee");
    await user("u2", "Alex Poe", "Al");
    await lib.ensurePeopleForUsers();
    expect(await summary()).toMatchObject({ Kim: [0], Al: [0] });
  });

  it("stays with its own player when merged either way, and separating undoes it", async () => {
    await user("u1", "Jake Ebersole");
    const mine = await lib.ensurePersonForUser("u1");
    for (const [from, into] of [[await id("Jake"), mine.id], [mine.id, await id("Jake")]]) {
      await lib.mergePeople(from, into);
      expect(await summary()).toMatchObject({ "Jake Ebersole": [3, "Jake"] });
      await lib.separatePerson(await id("Jake"));
      expect(await summary()).toMatchObject({ "Jake Ebersole": [0], Jake: [3] });
      expect((await lib.loadDirectory()).forUser("u1")?.id).toBe(mine.id);
    }
  });

  it("starts over with a new player when unlinked", async () => {
    await user("u1", "Kim Lee");
    const old = await lib.ensurePersonForUser("u1");
    await lib.unlinkPerson(old.id);
    expect((await lib.loadDirectory()).forUser("u1")).toMatchObject({ name: "Kim Lee" });
    expect((await lib.loadDirectory()).get(old.id)).toMatchObject({ name: "Kim", userId: null });
  });
});

describe("renaming", () => {
  it("keeps the old name working, and allows going back", async () => {
    const jake = await id("Jake");
    await lib.renamePerson(jake, "Maverick");
    expect(await summary()).toMatchObject({ Maverick: [3, "Jake"] });
    expect(await lib.resolvePlayers(["jake"])).toMatchObject([{ name: "Maverick" }]);
    await lib.renamePerson(jake, "Jake");
    expect(await summary()).toMatchObject({ Jake: [3, "Maverick"] });
    // Nobody played as Maverick, so separating it frees the name
    await lib.separatePerson(await id("Maverick"));
    expect(await summary()).toEqual({ Jake: [3], Sam: [3], jak: [1], Jacob: [1] });
  });

  it("rejects names that can't be used", async () => {
    await expect(lib.renamePerson(await id("Jake"), "sam")).rejects.toMatchObject({ status: 409 });
    for (const name of ["  ", "Player 4", "x".repeat(31)]) {
      await expect(lib.renamePerson(await id("Jake"), name)).rejects.toMatchObject({ status: 400 });
    }
  });
});

it("shows only people from an account's own games when asked to", async () => {
  await client.execute("UPDATE sessions SET user_id = 'u1' WHERE id = (SELECT session_id FROM session_players WHERE name = 'Jacob')");
  await client.execute("UPDATE users SET name = 'Me' WHERE id = 'u1'");
  await lib.ensurePersonForUser("u1");
  expect((await lib.listPeople("u1")).map((p) => [p.name, p.games])).toEqual([["Jacob", 1], ["Sam", 1], ["Me", 0]]);
});
