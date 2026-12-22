import type { GameDefinition } from "./types";

export const RACING_PAYOUTS = [12, 9, 6, 4, 2, 0]; // index 0 = 1st place
const BETTING_PAYOUTS = [
  [9, 6, 3, 0, 0, 0], // Bet 1
  [6, 4, 2, 0, 0, 0], // Bet 2
  [3, 2, 1, 0, 0, 0], // Bet 3
];

export interface DownforceTotals {
  racing: number;
  // One payout per bet, in the order the bets were placed
  bets: number[];
  betting: number;
  auction: number;
  net: number;
}

// Reads from df_ settings keys written by DownforceScorecard
export function scoreDownforce(settings: Record<string, unknown>): DownforceTotals {
  const ownedCars: string[] = JSON.parse((settings["df_ownedCars"] as string) ?? "[]");
  const costs: Record<string, number> = JSON.parse((settings["df_costs"] as string) ?? "{}");
  const places: Record<string, number> = JSON.parse((settings["df_places"] as string) ?? "{}");

  const payout = (table: number[], car: unknown): number => {
    const place = typeof car === "string" ? places[car] : undefined;
    return place !== undefined && place >= 1 && place <= 6 ? table[place - 1] : 0;
  };

  const racing = ownedCars.reduce((sum, car) => sum + payout(RACING_PAYOUTS, car), 0);
  const bets = BETTING_PAYOUTS.map((table, i) => payout(table, settings[`df_bet${i + 1}`]));
  const betting = bets.reduce((s, p) => s + p, 0);
  const auction = Object.values(costs).reduce((s, c) => s + c, 0);
  return { racing, bets, betting, auction, net: racing + betting - auction };
}

export const downforceGame: GameDefinition = {
  id: "downforce",
  name: "Downforce",
  description: "Personal scorecard. Track your auction spend, bets, and racing payouts.",
  minPlayers: 1,
  maxPlayers: 1,
  supportsTeams: false,
  roundName: "Phase",
  color: "bg-red-600",
  emoji: "🏎️",

  winCondition: {
    type: "highest",
    description: "Earn the most after subtracting auction spend",
  },

  scoreEntry: {
    type: "simple",
    label: "Score",
    allowNegative: true,
  },

  computeStandings: (players, _scores, settings) => {
    const { net } = scoreDownforce(settings);

    // Downforce is won at the table, not by net winnings — the player states
    // the result when saving. Fall back to net only while still in progress.
    const declared = settings["wonGame"];
    const isWinning = typeof declared === "boolean" ? declared : net > 0;

    return players.map((p) => ({
      playerId: p.id,
      playerName: p.name,
      team: p.team,
      total: net,
      rank: 1,
      isWinning,
    }));
  },

  settings: [],
};
