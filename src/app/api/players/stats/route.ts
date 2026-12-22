import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { appSettings, sessions } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { getGame } from "@/lib/games";
import { computeResult, parseSettings } from "@/lib/games/scoring";
import { gameLabel } from "@/lib/gameLabel";
import { requireUser } from "@/lib/authz";
import { parseMinGamesToRank } from "@/lib/leaderboard";
import { loadDirectory, withCurrentNames } from "@/lib/people";
import { nameKey } from "@/lib/names";

// Reads the database per-request — must never be prerendered at build time,
// where no schema exists yet.
export const dynamic = "force-dynamic";

export async function GET() {
  const actor = await requireUser();
  if (actor instanceof NextResponse) return actor;

  try {
    const { authEnabled, userId, isAdmin } = actor;

    const visibilityRow = await db.query.appSettings.findFirst({
      where: eq(appSettings.key, "stats_visibility"),
    });
    const statsVisibility = visibilityRow?.value ?? "global";

    const minGamesRow = await db.query.appSettings.findFirst({
      where: eq(appSettings.key, "leaderboard_min_games"),
    });
    const minGames = parseMinGamesToRank(minGamesRow?.value);

    // "scoped" means a non-admin only sees sessions they own. Anonymous callers
    // can't reach this when auth is on (requireUser), so no unscoped fallback.
    const ownershipFilter =
      authEnabled && statsVisibility === "scoped" && !isAdmin
        ? eq(sessions.userId, userId ?? "")
        : undefined;

    const completedFilter = eq(sessions.status, "completed");
    const where = ownershipFilter
      ? and(completedFilter, ownershipFilter)
      : completedFilter;

    const rows = await db.query.sessions.findMany({
      where,
      with: {
        players: { orderBy: (p, { asc }) => [asc(p.position)] },
        rounds: {
          orderBy: (r, { asc }) => [asc(r.roundNumber)],
          with: { scores: true },
        },
      },
    });

    const directory = await loadDirectory();
    const completedSessions = rows.map((s) => withCurrentNames(directory, s));

    // The same person in every game, whatever they were called at the time.
    // Placeholders ("Player 2") have no person and are grouped by name.
    const keyOf = (p: { name: string; personId: string | null }) => p.personId ?? `name:${nameKey(p.name)}`;

    // Per-player stats
    const playerStats = new Map<string, {
      personId: string | null;
      name: string;
      wins: number;
      losses: number;
      byGame: Map<string, {
        gameId: string;
        gameName: string;
        gameEmoji: string;
        wins: number;
        losses: number;
        totalScore: number;
        scoredGames: number; // sessions where this player had rounds
      }>;
      // head-to-head: opponent key -> record
      h2h: Map<string, { name: string; wins: number; losses: number }>;
    }>();

    for (const session of completedSessions) {
      const game = getGame(session.gameId);
      if (!game) continue;

      const settings = parseSettings(session.settings);
      const activePlayers = session.players.filter((p) => p.active);
      const hasScores = session.rounds.some((r) => r.scores.length > 0);
      const { standings } = computeResult(game, session);

      const seen = new Set<string>();
      for (const player of activePlayers) {
        const key = keyOf(player);
        if (seen.has(key)) continue;
        seen.add(key);

        const standing = standings.find((s) => s.playerId === player.id);
        if (!standing) continue;

        const isWin = standing.isWinning;

        if (!playerStats.has(key)) {
          playerStats.set(key, {
            personId: player.personId,
            name: player.name,
            wins: 0,
            losses: 0,
            byGame: new Map(),
            h2h: new Map(),
          });
        }

        const stat = playerStats.get(key)!;
        if (isWin) stat.wins++; else stat.losses++;

        // Group by resolved label so each named custom game ("Mahjong") is its
        // own row, while keeping gameId for the icon lookup on the client.
        const label = gameLabel(session.gameId, settings);
        if (!stat.byGame.has(label.groupKey)) {
          stat.byGame.set(label.groupKey, {
            gameId: session.gameId,
            gameName: label.name,
            gameEmoji: label.emoji,
            wins: 0,
            losses: 0,
            totalScore: 0,
            scoredGames: 0,
          });
        }
        const gameStat = stat.byGame.get(label.groupKey)!;
        if (isWin) gameStat.wins++; else gameStat.losses++;
        if (hasScores) {
          gameStat.totalScore += standing.total;
          gameStat.scoredGames++;
        }

        // Head-to-head: compare against every other active player in this
        // session. Must NOT skip players already in `seen` — that only tracks
        // players processed so far, which would record each pairing on one
        // side only (player 1 vs 2, but never 2 vs 1).
        const countedOpponents = new Set<string>();
        for (const opponent of activePlayers) {
          const opponentKey = keyOf(opponent);
          if (opponentKey === key) continue;
          // Teammates always share a rank, so a H2H row against them is noise
          if (player.team && opponent.team === player.team) continue;
          if (countedOpponents.has(opponentKey)) continue;
          countedOpponents.add(opponentKey);

          const oppStanding = standings.find((s) => s.playerId === opponent.id);
          if (!oppStanding) continue;

          if (!stat.h2h.has(opponentKey)) {
            stat.h2h.set(opponentKey, { name: opponent.name, wins: 0, losses: 0 });
          }
          const h2hStat = stat.h2h.get(opponentKey)!;
          if (standing.rank < oppStanding.rank) h2hStat.wins++;
          else if (standing.rank > oppStanding.rank) h2hStat.losses++;
        }
      }
    }

    const result = Array.from(playerStats.values()).map((s) => ({
      personId: s.personId,
      name: s.name,
      wins: s.wins,
      losses: s.losses,
      totalGames: s.wins + s.losses,
      winPct: s.wins + s.losses > 0 ? s.wins / (s.wins + s.losses) : 0,
      qualified: s.wins + s.losses >= minGames,
      byGame: Array.from(s.byGame.entries()).map(([groupKey, g]) => ({
        groupKey,
        gameId: g.gameId,
        gameName: g.gameName,
        gameEmoji: g.gameEmoji,
        wins: g.wins,
        losses: g.losses,
        totalGames: g.wins + g.losses,
        avgScore: g.scoredGames > 0 ? Math.round(g.totalScore / g.scoredGames) : null,
      })),
      h2h: Array.from(s.h2h.values()).map((record) => ({
        opponent: record.name,
        wins: record.wins,
        losses: record.losses,
      })).sort((a, b) => (b.wins + b.losses) - (a.wins + a.losses)),
    }));

    // Ranked players first, by record; everyone short of the threshold
    // follows in alphabetical order, since there's no ranking to imply.
    result.sort((a, b) => {
      if (a.qualified !== b.qualified) return a.qualified ? -1 : 1;
      if (!a.qualified) return a.name.localeCompare(b.name);
      return b.winPct - a.winPct || b.wins - a.wins || a.name.localeCompare(b.name);
    });

    return NextResponse.json({ minGames, players: result });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Failed to fetch player stats" }, { status: 500 });
  }
}
