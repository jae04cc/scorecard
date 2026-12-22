import { describe, expect, it } from "vitest";
import { getGame } from "@/lib/games";
import { isClientRoundId, readRoundEntries } from "./rounds";
import { generateId } from "./utils";

describe("readRoundEntries", () => {
  const casino = getGame("casino")!;
  const skyjo = getGame("skyjo")!;

  it("reads fields", () => {
    const entries = [{ playerId: "a", fields: { score: 3 } }];
    expect(readRoundEntries(skyjo, { entries })).toEqual(entries);
  });

  it("scores rounds queued by an older version from what was entered", () => {
    const entries = [{ playerId: "a", score: 18, metadata: { score: 9, triggerPlayer: 1 } }];
    expect(readRoundEntries(skyjo, { entries })).toEqual([{ playerId: "a", fields: { score: 9, triggerPlayer: 1 } }]);
  });

  it("takes a bare score only where the score is what gets entered", () => {
    const entries = [{ playerId: "a", score: 5 }];
    expect(readRoundEntries(skyjo, { entries })).toEqual([{ playerId: "a", fields: { score: 5 } }]);
    expect(readRoundEntries(casino, { entries })).toEqual([{ playerId: "a", fields: undefined }]);
  });

  it("returns null without entries", () => {
    for (const body of [null, {}, { entries: [] }, { entries: "x" }]) expect(readRoundEntries(skyjo, body)).toBeNull();
  });
});

it("accepts the ids the app generates", () => {
  expect(isClientRoundId(generateId())).toBe(true);
  for (const id of [undefined, 5, "short", "has spaces in it, yes"]) expect(isClientRoundId(id)).toBe(false);
});
