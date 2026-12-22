import { describe, expect, it } from "vitest";
import { canAddPlayer, getAllGames, getGame } from "./index";
import { computeResult, scoreRound, settingsForNewGame, withoutOutcome, type RoundFields, type ScorableSession } from "./scoring";

const solo = (...names: string[]) => names.map((name) => ({ id: name.toLowerCase(), name, team: null }));
const teams = ["Ann", "Ben", "Cal", "Dee"].map((name, i) => ({
  id: name.toLowerCase(),
  name,
  team: i < 2 ? "Team 1" : "Team 2",
}));

const defaults = (gameId: string) =>
  Object.fromEntries(getGame(gameId)!.settings.map((s) => [s.key, s.defaultValue]));

function score(
  gameId: string,
  players: Array<{ id: string; name: string; team: string | null }>,
  fields: Record<string, unknown>,
  settings: Record<string, unknown> = {}
) {
  const result = scoreRound(
    getGame(gameId)!,
    players,
    Object.entries(fields).map(([playerId, f]) => ({ playerId, fields: f })),
    { ...defaults(gameId), ...settings }
  );
  return result.ok ? Object.fromEntries(result.scores.map((s) => [s.playerId, s.score])) : result.error;
}

describe("scoreRound", () => {
  it("scores Spades bids, overtricks, sets and nil", () => {
    const made = { bid: 5, nilBid: 0, tricks: 7, nilSuccess: 0 };
    const set = { bid: 7, nilBid: 1, tricks: 6, nilSuccess: 1 };
    expect(score("spades", teams, { ann: made, cal: set })).toEqual({ ann: 52, ben: 52, cal: -40, dee: -40 });
    expect(score("spades", teams, { ann: made, cal: set }, { nilBidValue: 100 })).toMatchObject({ cal: 30 });
  });

  it("rejects a Spades hand that isn't 13 tricks", () => {
    expect(score("spades", teams, { ann: { bid: 5, tricks: 7 }, cal: { bid: 5, tricks: 7 } })).toBe(
      "Total tricks taken must equal 13 (got 14)."
    );
  });

  it("scores Casino in both modes and gives tied most cards to nobody", () => {
    const pair = solo("Ann", "Ben");
    expect(score("casino", pair, { ann: { pointsScored: 7 }, ben: { pointsScored: 4 } })).toEqual({ ann: 7, ben: 4 });
    const ann = { mostCards: 1, mostSpades: 1, bigCasino: 1, littleCasino: 0, aces: 3, sweeps: 2 };
    const ben = { mostCards: 1, mostSpades: 0, bigCasino: 0, littleCasino: 1, aces: 1, sweeps: 0 };
    const settings = { simpleScoring: false, countSweeps: true, sweepPoints: 2 };
    expect(score("casino", pair, { ann, ben }, settings)).toEqual({ ann: 1 + 2 + 3 + 4, ben: 1 + 1 });
    expect(score("casino", pair, { ann, ben: { ...ben, aces: 2 } }, settings)).toBe(
      "Aces must total exactly 4 (currently 5)."
    );
  });

  it("scores Catch Five bids made and missed", () => {
    const bid = (wonBid: number, bid: number, pointsTaken: number) => ({ wonBid, bid, pointsTaken });
    expect(score("catch-five", teams, { ann: bid(1, 5, 6), cal: bid(0, 3, 3) })).toMatchObject({ ann: 6, dee: 3 });
    expect(score("catch-five", teams, { ann: bid(1, 7, 6), cal: bid(0, 3, 3) })).toMatchObject({ ben: -7, cal: 3 });
    expect(score("catch-five", teams, { ann: bid(0, 3, 6), cal: bid(0, 3, 3) })).toBe("Select which team won the bid.");
  });

  it("applies the Skyjo penalty only when the round-ender isn't lowest", () => {
    const trio = solo("Ann", "Ben", "Cal");
    const round = (ender: string, scores: Record<string, number>) =>
      Object.fromEntries(Object.entries(scores).map(([k, s]) => [k, { score: s, triggerPlayer: k === ender ? 1 : 0 }]));
    const scores = { ann: 5, ben: 9, cal: -2 };
    expect(score("skyjo", trio, round("ben", scores))).toEqual({ ann: 5, ben: 18, cal: -2 });
    expect(score("skyjo", trio, round("cal", scores))).toEqual(scores);
    expect(score("skyjo", trio, round("", scores))).toEqual(scores);
    expect(score("skyjo", trio, round("ben", { ...scores, cal: 9, ann: 9 }))).toMatchObject({ ben: 9 });
    expect(score("skyjo", trio, round("ben", scores), { triggerPenalty: 1.5 })).toMatchObject({ ben: 14 });
    // Stored as a string by sessions from before select values were typed
    expect(score("skyjo", trio, round("ben", scores), { triggerPenalty: "1.5" })).toMatchObject({ ben: 14 });
  });

  it("keeps the fields as entered, so scoring them again gives the same round", () => {
    const players = solo("Ann", "Ben");
    const entries = [
      { playerId: "ann", fields: { score: 4, triggerPlayer: 1 } },
      { playerId: "ben", fields: { score: 2, triggerPlayer: 0 } },
    ];
    const first = scoreRound(getGame("skyjo")!, players, entries, {});
    if (!first.ok) throw new Error(first.error);
    expect(first.scores[0]).toEqual({ playerId: "ann", score: 8, metadata: { score: 4, triggerPlayer: 1 } });
    const again = first.scores.map((s) => ({ playerId: s.playerId, fields: s.metadata }));
    expect(scoreRound(getGame("skyjo")!, players, again, {})).toEqual(first);
  });

  it("rejects entries it can't trust", () => {
    const pair = solo("Ann", "Ben");
    expect(score("custom", pair, { zed: { score: 1 } })).toBe("Player zed not in this session");
    expect(score("custom", pair, { ann: undefined })).toBe("Ann: Each entry needs its fields.");
    expect(score("custom", pair, { ann: { score: "9" } })).toBe("Ann: Score must be a number.");
    expect(score("casino", pair, { ann: { pointsScored: 12 } })).toBe("Ann: Points Scored must be at most 11.");
    expect(score("catch-five", teams, { ann: { wonBid: 2 } })).toBe("Ann: Won Bid must be on or off.");
    expect(score("catch-five", teams, { ann: { wonBid: 1 }, ben: { wonBid: 0 } })).toBe(
      "Ben and their teammate have different entries."
    );
    expect(score("skyjo", pair, { ann: { score: 1, triggerPlayer: 1 }, ben: { score: 1, triggerPlayer: 1 } })).toBe(
      "Only one player can end the round."
    );
  });

  it("drops fields the game doesn't have", () => {
    const result = scoreRound(getGame("custom")!, solo("Ann"), [{ playerId: "ann", fields: { score: 3, x: 9 } }], {});
    expect(result).toEqual({ ok: true, scores: [{ playerId: "ann", score: 3, metadata: { score: 3 } }] });
  });
});

function session(
  gameId: string,
  players: Array<{ id: string; name: string; team: string | null }>,
  rounds: Array<Record<string, RoundFields>>,
  extra: { status?: string; settings?: Record<string, unknown> } = {}
): ScorableSession {
  const settings = { ...defaults(gameId), ...extra.settings };
  return {
    gameId,
    status: extra.status ?? "active",
    settings: JSON.stringify(settings),
    players: players.map((p) => ({ ...p, active: true })),
    rounds: rounds.map((fields, i) => {
      const scored = scoreRound(
        getGame(gameId)!,
        players,
        Object.entries(fields).map(([playerId, f]) => ({ playerId, fields: f })),
        settings
      );
      if (!scored.ok) throw new Error(scored.error);
      return {
        roundNumber: i + 1,
        scores: scored.scores.map((s) => ({ ...s, metadata: JSON.stringify(s.metadata) })),
      };
    }),
  };
}

const result = (s: ScorableSession) => computeResult(getGame(s.gameId)!, s);
const totals = (s: ScorableSession) =>
  Object.fromEntries(result(s).standings.map((x) => [x.playerId, x.total]));
const winners = (s: ScorableSession) =>
  result(s).standings.filter((x) => x.isWinning).map((x) => x.playerId).sort();

describe("canAddPlayer", () => {
  const can = (gameId: string, count: number, team: string | null = null) =>
    canAddPlayer(getGame(gameId)!, Array.from({ length: count }, () => ({ active: true, team })));

  it("allows it up to the game's limit, and not where teams are played", () => {
    expect([can("skyjo", 7), can("skyjo", 8)]).toEqual([true, false]);
    // Casino with four is played in teams
    expect([can("casino", 2), can("casino", 3)]).toEqual([true, false]);
    expect([can("custom", 4), can("custom", 4, "Team 1")]).toEqual([true, false]);
    expect([can("spades", 4, "Team 1"), can("downforce", 1)]).toEqual([false, false]);
  });
});

describe("computeResult", () => {
  it("takes 100 off for every 10 Spades bags", () => {
    const hand = { ann: { bid: 1, tricks: 7 }, cal: { bid: 6, tricks: 6 } };
    const s = session("spades", teams, [hand, hand]);
    expect(totals(s)).toEqual({ ann: 32 - 100, ben: 32 - 100, cal: 120, dee: 120 });
    expect(result(s).standings.find((x) => x.playerId === "ann")?.extras).toEqual({ bags: 12, bagPenalty: 100 });
  });

  it("adds up to the rounds shown for every game without a carried-over penalty", () => {
    const pair = solo("Ann", "Ben");
    const s = session("casino", pair, [
      { ann: { pointsScored: 11 }, ben: { pointsScored: 0 } },
      { ann: { pointsScored: 10 }, ben: { pointsScored: 1 } },
    ]);
    expect(totals(s)).toEqual({ ann: 21, ben: 1 });
    expect(winners(s)).toEqual(["ann"]);
    expect(result(s)).toMatchObject({ targetScore: 21, targetLabel: "First to 21", lowestWins: false });
  });

  it("ends Skyjo at the end score with the lowest total winning", () => {
    const pair = solo("Ann", "Ben");
    const s = session("skyjo", pair, [{ ann: { score: 50 }, ben: { score: 20 } }], { settings: { endScore: 50 } });
    expect(winners(s)).toEqual(["ben"]);
    expect(result(s)).toMatchObject({ targetScore: 50, targetLabel: "Ends at 50", lowestWins: true });
  });

  it("treats a custom game's winning score of 0 as no limit", () => {
    const s = session("custom", solo("Ann", "Ben"), []);
    expect(result(s)).toMatchObject({ targetScore: null, targetLabel: null });
    expect(winners(s)).toEqual([]);
  });

  it("gives a declared winner's whole team the win, once the game is over", () => {
    const hand = { ann: { bid: 6, tricks: 7 }, cal: { bid: 6, tricks: 6 } };
    const settings = { manualWinnerId: "cal" };
    expect(winners(session("spades", teams, [hand], { status: "completed", settings }))).toEqual(["cal", "dee"]);
    expect(winners(session("spades", teams, [hand], { settings }))).toEqual([]);
  });

  it("goes by the scores when the declared winner isn't in the game", () => {
    const hand = { ann: { score: 5 }, ben: { score: 9 } };
    const settings = { manualWinnerId: "someone from the game before" };
    const over = session("custom", solo("Ann", "Ben"), [hand], { status: "completed", settings });
    expect(winners(over)).toEqual(winners({ ...over, settings: "{}" }));
    expect(winners(over)).toHaveLength(1);
  });

  it("keeps a reopened game's settings but its outcome, and only the rules for a new game", () => {
    const settings = { targetScore: 50, manualWinnerId: "ann", wonGame: true, df_bet1: "red" };
    expect(withoutOutcome(settings)).toEqual({ targetScore: 50, df_bet1: "red" });
    expect(settingsForNewGame(settings)).toEqual({ targetScore: 50 });
  });

  it("adds up Downforce from its settings and takes the player's word on winning", () => {
    const settings = {
      df_ownedCars: JSON.stringify(["red", "blue"]),
      df_costs: JSON.stringify({ red: 3, blue: 2 }),
      df_bet1: "red",
      df_bet2: "green",
      df_bet3: "blue",
      df_places: JSON.stringify({ red: 1, blue: 3, green: 6, black: 2, orange: 4, yellow: 5 }),
    };
    const s = session("downforce", solo("Ann"), [], { settings });
    expect(totals(s)).toEqual({ ann: 12 + 6 + 9 + 0 + 1 - 5 });
    expect(winners({ ...s, status: "completed", settings: JSON.stringify({ ...settings, wonGame: false }) })).toEqual([]);
  });

  it("scores an empty session of every game", () => {
    for (const game of getAllGames()) {
      const players = [...teams].slice(0, Math.max(game.minPlayers, 1));
      expect(result(session(game.id, players, [])).standings).toHaveLength(players.length);
    }
  });
});
