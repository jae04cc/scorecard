"use client";
import { useEffect, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus, Trash2, ArrowLeft, ChevronDown } from "lucide-react";
import { HeaderActions } from "@/components/ui/HeaderActions";
import { GameIcon } from "@/components/ui/GameIcon";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { PlayerNameInput, usePeople } from "@/components/ui/PlayerNameInput";
import { SettingPicker } from "@/components/ui/SettingPicker";
import { cn, toProperCase, liveProperCase, findDuplicateName } from "@/lib/utils";
import { useSession } from "next-auth/react";

interface GameInfo {
  id: string;
  name: string;
  emoji: string;
  color: string;
  minPlayers: number;
  maxPlayers: number;
  supportsTeams: boolean;
  playersPerTeam?: number;
  teamsWhenPlayerCount?: number;
  playerColumns?: number;
  settings: Array<{
    key: string;
    label: string;
    description?: string;
    type: string;
    defaultValue: unknown;
    options?: Array<{ label: string; value: unknown }>;
    min?: number;
    max?: number;
    minLabel?: string;
    homePosition?: number;
    showWhen?: { setting: string; value: unknown };
    inGameOnly?: boolean;
  }>;
}

function NewGameForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const preselectedGameId = searchParams.get("game");
  const { data: authSession } = useSession();

  const [games, setGames] = useState<GameInfo[]>([]);
  const [selectedGameId, setSelectedGameId] = useState<string>(preselectedGameId ?? "");
  const [playerNames, setPlayerNames] = useState<string[]>(["", ""]);
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Custom game team state
  const [customTeamCount, setCustomTeamCount] = useState<number>(0);
  const [teamPlayers, setTeamPlayers] = useState<string[][]>([]);

  // Custom game name — labels the game (e.g. "Mahjong") so it groups like a
  // built-in game everywhere. Suggestions are previously-used names, to avoid
  // near-duplicates ("mahjong" vs "mah jong").
  const [customName, setCustomName] = useState("");
  const [customNameSuggestions, setCustomNameSuggestions] = useState<string[]>([]);
  useEffect(() => {
    fetch("/api/sessions/custom-names")
      .then((r) => r.json())
      .then((names: string[]) => Array.isArray(names) && setCustomNameSuggestions(names))
      .catch(() => {});
  }, []);

  // People who have played before, to pick from
  const people = usePeople();

  // The name the user plays under, for when the first box is left empty
  const [myName, setMyName] = useState("");
  const userId = authSession?.user.id;
  useEffect(() => {
    if (!userId || userId === "local-admin") return;
    fetch("/api/user/profile")
      .then((r) => r.json())
      .then((d: { playerName?: string | null }) => setMyName(d.playerName ?? ""))
      .catch(() => {});
  }, [userId]);

  useEffect(() => {
    fetch("/api/games").then((r) => r.json()).then((data: GameInfo[]) => {
      setGames(data);
      const game = data.find((g) => g.id === preselectedGameId) ?? data[0];
      if (game) {
        setSelectedGameId(game.id);
        // Set default settings
        const defaults: Record<string, unknown> = {};
        for (const s of game.settings) {
          // Plain number inputs start blank — default applied at submit time
          if (s.type === "number" && s.min === undefined) continue;
          defaults[s.key] = s.defaultValue;
        }
        setSettings(defaults);
        // Pre-fill player count to min
        setPlayerNames(Array(game.minPlayers).fill(""));
      }
    });
  }, [preselectedGameId]);

  const selectedGame = games.find((g) => g.id === selectedGameId);

  const handleGameChange = (gameId: string) => {
    const game = games.find((g) => g.id === gameId);
    if (!game) return;
    setSelectedGameId(gameId);
    const defaults: Record<string, unknown> = {};
    for (const s of game.settings) {
      if (s.type === "number" && s.min === undefined) continue;
      defaults[s.key] = s.defaultValue;
    }
    setSettings(defaults);
    setPlayerNames(Array(game.minPlayers).fill(""));
    setCustomTeamCount(0);
    setTeamPlayers([]);
    setCustomName("");
  };

  const handleCustomTeamCountChange = (count: number) => {
    setCustomTeamCount(count);
    if (count === 0) {
      setTeamPlayers([]);
    } else {
      setTeamPlayers(Array.from({ length: count }, () => [""]));
    }
  };

  const addTeamPlayer = (teamIdx: number) => {
    setTeamPlayers((prev) => prev.map((t, i) => i === teamIdx ? [...t, ""] : t));
  };

  const removeTeamPlayer = (teamIdx: number, playerIdx: number) => {
    setTeamPlayers((prev) => prev.map((t, i) => {
      if (i !== teamIdx) return t;
      if (t.length <= 1) return t;
      return t.filter((_, pi) => pi !== playerIdx);
    }));
  };

  // Capitals as typed for someone known ("McKay"), tidied for someone new
  const formatName = (name: string) => (people.some((p) => p.name === name) ? name : liveProperCase(name));

  const setTeamPlayerName = (teamIdx: number, playerIdx: number, name: string) => {
    setTeamPlayers((prev) => prev.map((t, i) => {
      if (i !== teamIdx) return t;
      return t.map((p, pi) => pi === playerIdx ? formatName(name) : p);
    }));
  };

  const addPlayer = () => {
    if (!selectedGame || playerNames.length >= selectedGame.maxPlayers) return;
    setPlayerNames([...playerNames, ""]);
  };

  const removePlayer = (idx: number) => {
    if (!selectedGame || playerNames.length <= selectedGame.minPlayers) return;
    setPlayerNames(playerNames.filter((_, i) => i !== idx));
  };

  // An empty first box stands for the user, so their name is spoken for
  const othersThan = (idx: number) => playerNames.map((n, i) => n || (i === 0 ? myName : "")).filter((_, i) => i !== idx);

  const setPlayerName = (idx: number, name: string) => {
    const next = [...playerNames];
    next[idx] = formatName(name);
    setPlayerNames(next);
  };

  const finalName = (name: string) => (people.some((p) => p.name === name.trim()) ? name.trim() : toProperCase(name));

  const handleStart = async () => {
    setError(null);
    if (!selectedGame) {
      setError("Please select a game.");
      return;
    }

    // Custom games must be named so they group like a real game everywhere.
    const trimmedCustomName = toProperCase(customName);
    if (selectedGame.id === "custom" && !trimmedCustomName) {
      setError("Enter a name for this game (e.g. Mahjong).");
      return;
    }

    // Build flat player list and team sizes for custom team mode
    let filled: string[];
    let customTeamSizes: number[] | undefined;
    if (selectedGame.id === "custom" && customTeamCount > 0) {
      let globalCounter = 1;
      const allTeamFilled = teamPlayers.map((team) =>
        team.map((n) => finalName(n) || `Player ${globalCounter++}`)
      );
      filled = allTeamFilled.flat();
      customTeamSizes = allTeamFilled.map((t) => t.length);
      if (filled.length < 2) {
        setError("Add at least 2 players total.");
        return;
      }
    } else {
      filled = playerNames.map((n, i) => finalName(n) || (i === 0 && myName ? myName : `Player ${i + 1}`));
    }

    const dup = findDuplicateName(filled);
    if (dup) {
      setError(`Two players can't have the same name ("${dup}"). Please use unique names.`);
      return;
    }

    setLoading(true);
    try {
      const resolvedSettings: Record<string, unknown> = { ...settings };
      for (const s of selectedGame.settings) {
        if (s.type === "number" && resolvedSettings[s.key] === undefined) {
          resolvedSettings[s.key] = s.defaultValue;
        }
      }
      if (customTeamSizes) resolvedSettings.customTeamSizes = customTeamSizes;
      if (selectedGame.id === "custom") resolvedSettings.customName = trimmedCustomName;

      const res = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gameId: selectedGame.id,
          playerNames: filled,
          settings: resolvedSettings,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Failed to start game");
      }

      const data = await res.json();
      router.push(`/game/${data.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col min-h-screen">
      <header className="flex items-center gap-3 px-5 pt-10 pb-6">
        <button
          onClick={() => router.back()}
          className="p-2 rounded-xl text-slate-400 transition-colors"
        >
          <ArrowLeft size={22} />
        </button>
        <h1 className="text-2xl font-black text-white">New Game</h1>
        <HeaderActions />
      </header>

      <main className="flex-1 px-5 pb-10 space-y-6">
        {/* Game picker */}
        <div>
          <label className="text-xs font-bold uppercase tracking-widest text-slate-500 block mb-3">
            Choose Game
          </label>
          <div className="grid grid-cols-3 gap-2">
            {games.map((game) => (
              <button
                key={game.id}
                onClick={() => handleGameChange(game.id)}
                className={cn(
                  "flex flex-col items-center gap-1 px-2 py-2.5 rounded-2xl border transition-all active:scale-[0.97]",
                  selectedGameId === game.id
                    ? "border-accent bg-accent/10"
                    : "border-slate-700/50 bg-surface-card"
                )}
              >
                <span className="text-slate-300"><GameIcon gameId={game.id} size={18} strokeWidth={1.5} fallback={game.emoji} /></span>
                <span className="font-semibold text-xs text-white leading-tight text-center">{game.name}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Downforce single-player note */}
        {selectedGame?.id === "downforce" && (
          <p className="text-xs text-slate-500 bg-surface-card rounded-xl px-4 py-3 leading-relaxed -mt-2">
            Downforce replicates your personal scorecard. It tracks your own auction spend, bets, and racing payouts only, not everyone&apos;s scores simultaneously.
          </p>
        )}

        {/* Custom game name — what was actually played, so it groups like a
            real game in history and the leaderboard. */}
        {selectedGame?.id === "custom" && (
          <div>
            <label className="text-xs font-bold uppercase tracking-widest text-slate-500 block mb-3">Game Name</label>
            <Input
              placeholder="e.g. Mahjong, Smash Up"
              value={customName}
              onChange={(e) => setCustomName(liveProperCase(e.target.value))}
              list="custom-name-suggestions"
              autoComplete="off"
            />
            {customNameSuggestions.length > 0 && (
              <datalist id="custom-name-suggestions">
                {customNameSuggestions.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            )}
          </div>
        )}

        {/* Custom game team mode selector */}
        {selectedGame?.id === "custom" && (
          <div>
            <label className="text-xs font-bold uppercase tracking-widest text-slate-500 block mb-3">Teams</label>
            <div className="flex gap-2">
              {([0, 2, 3, 4] as const).map((n) => (
                <button
                  key={n}
                  onClick={() => handleCustomTeamCountChange(n)}
                  className={cn(
                    "flex-1 py-2 rounded-xl text-sm font-semibold transition-all border",
                    customTeamCount === n
                      ? "border-accent bg-accent/10 text-white"
                      : "border-slate-700/50 bg-surface-card text-slate-400"
                  )}
                >
                  {n === 0 ? "None" : `${n} Teams`}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Custom game team player inputs */}
        {selectedGame?.id === "custom" && customTeamCount > 0 && (
          <div className="space-y-3">
            {teamPlayers.map((team, teamIdx) => (
              <div key={teamIdx} className="rounded-2xl bg-surface-card">
                <div className="rounded-t-2xl px-4 py-2 bg-surface-elevated border-b border-slate-700/50">
                  <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Team {teamIdx + 1}</span>
                </div>
                <div className="p-3 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    {team.map((name, pi) => {
                      const globalIdx = teamPlayers.slice(0, teamIdx).reduce((sum, t) => sum + t.length, 0) + pi;
                      return (
                      <div key={pi} className="flex gap-1">
                        <PlayerNameInput
                          placeholder={`Player ${globalIdx + 1}`}
                          value={name}
                          onChange={(v) => setTeamPlayerName(teamIdx, pi, v)}
                          people={people}
                          taken={teamPlayers.flatMap((t, ti) => t.filter((_, i) => ti !== teamIdx || i !== pi))}
                          className="flex-1"
                        />
                        {team.length > 1 && (
                          <button onClick={() => removeTeamPlayer(teamIdx, pi)} className="p-2 text-slate-600 active:text-danger">
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                      );
                    })}
                  </div>
                  <button
                    onClick={() => addTeamPlayer(teamIdx)}
                    className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl border border-dashed border-slate-700 text-slate-500 text-sm"
                  >
                    <Plus size={14} />
                    Add Player
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Players — hidden for custom game when team mode is active */}
        {selectedGame && !(selectedGame.id === "custom" && customTeamCount > 0) && (
          <div>
            <label className="text-xs font-bold uppercase tracking-widest text-slate-500 block mb-3">
              {selectedGame.maxPlayers === 1 ? "Your Name" : `Players (${playerNames.length}/${selectedGame.maxPlayers})`}
            </label>

            {(() => {
              // Single player — just one full-width input, no add/remove
              if (selectedGame.maxPlayers === 1) {
                return (
                  <PlayerNameInput
                    placeholder={myName || "Your name"}
                    value={playerNames[0] ?? ""}
                    onChange={(v) => setPlayerName(0, v)}
                    people={people}
                  />
                );
              }
              const isTeamMode = selectedGame.playersPerTeam && (
                selectedGame.supportsTeams ||
                (selectedGame.teamsWhenPlayerCount !== undefined && playerNames.length === selectedGame.teamsWhenPlayerCount)
              );
              return isTeamMode ? (
              // Team game: group inputs by team with a clear header per team
              <div className="space-y-3">
                {Array.from(
                  { length: Math.ceil(playerNames.length / selectedGame.playersPerTeam!) },
                  (_, teamIdx) => {
                    const teamNumber = teamIdx + 1;
                    const start = teamIdx * selectedGame.playersPerTeam!;
                    const members = playerNames.slice(start, start + selectedGame.playersPerTeam!);
                    return (
                      <div key={teamIdx} className="rounded-2xl bg-surface-card">
                        <div className="rounded-t-2xl px-4 py-2 bg-surface-elevated border-b border-slate-700/50">
                          <span className="text-xs font-bold uppercase tracking-widest text-slate-400">
                            Team {teamNumber}
                          </span>
                        </div>
                        <div className="p-3 flex gap-2">
                          {members.map((name, memberIdx) => {
                            const idx = start + memberIdx;
                            return (
                              <PlayerNameInput
                                key={idx}
                                placeholder={idx === 0 && myName ? myName : `Player ${idx + 1}`}
                                value={name}
                                onChange={(v) => setPlayerName(idx, v)}
                                people={people}
                                taken={othersThan(idx)}
                                className="flex-1"
                              />
                            );
                          })}
                        </div>
                      </div>
                    );
                  }
                )}
                {playerNames.length > selectedGame.minPlayers && (
                  <button
                    onClick={() => removePlayer(playerNames.length - 1)}
                    className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-dashed border-slate-700 text-slate-500 transition-colors text-sm"
                  >
                    <Trash2 size={14} />
                    Remove Player
                  </button>
                )}
              </div>
            ) : selectedGame.playerColumns === 2 ? (
              // 2-column grid: when odd player count, buttons go in the empty grid slot
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  {playerNames.map((name, idx) => (
                    <PlayerNameInput
                      key={idx}
                      placeholder={idx === 0 && myName ? myName : `Player ${idx + 1}`}
                      value={name}
                      onChange={(v) => setPlayerName(idx, v)}
                      people={people}
                      taken={othersThan(idx)}
                      className="w-full"
                    />
                  ))}
                  {/* Odd player count: fill the empty grid slot with action buttons */}
                  {playerNames.length % 2 !== 0 && (
                    <div className="flex gap-2">
                      {playerNames.length > selectedGame.minPlayers && (
                        <button
                          onClick={() => removePlayer(playerNames.length - 1)}
                          className="flex-1 flex items-center justify-center rounded-xl border border-dashed border-slate-700 text-slate-500 transition-colors"
                        >
                          <Trash2 size={18} />
                        </button>
                      )}
                      {playerNames.length < selectedGame.maxPlayers && (
                        <button
                          onClick={addPlayer}
                          className="flex-1 flex items-center justify-center rounded-xl border border-dashed border-slate-600 text-slate-500 transition-colors"
                        >
                          <Plus size={18} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {/* Even player count: buttons go full width below */}
                {playerNames.length % 2 === 0 && (
                  playerNames.length > selectedGame.minPlayers || playerNames.length < selectedGame.maxPlayers
                ) && (
                  <div className="flex gap-2">
                    {playerNames.length > selectedGame.minPlayers && (
                      <button
                        onClick={() => removePlayer(playerNames.length - 1)}
                        className="flex-1 flex items-center justify-center rounded-xl border border-dashed border-slate-700 text-slate-500 transition-colors py-3"
                      >
                        <Trash2 size={18} />
                      </button>
                    )}
                    {playerNames.length < selectedGame.maxPlayers && (
                      <button
                        onClick={addPlayer}
                        className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl border border-dashed border-slate-600 text-slate-500 transition-colors text-sm"
                      >
                        <Plus size={16} />
                        Add Player
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              // Single-column list with inline trash per row
              <div className="space-y-2">
                {playerNames.map((name, idx) => (
                  <div key={idx} className="flex gap-2">
                    <PlayerNameInput
                      placeholder={idx === 0 && myName ? myName : `Player ${idx + 1}`}
                      value={name}
                      onChange={(v) => setPlayerName(idx, v)}
                      people={people}
                      taken={othersThan(idx)}
                      className="flex-1"
                    />
                    {playerNames.length > selectedGame.minPlayers && (
                      <button
                        onClick={() => removePlayer(idx)}
                        className="p-3 rounded-xl bg-surface-card text-slate-500 transition-colors"
                      >
                        <Trash2 size={18} />
                      </button>
                    )}
                  </div>
                ))}
                {playerNames.length < selectedGame.maxPlayers && (
                  <button
                    onClick={addPlayer}
                    className="w-full flex items-center justify-center gap-2 py-3 rounded-xl border border-dashed border-slate-600 text-slate-500 transition-colors text-sm"
                  >
                    <Plus size={16} />
                    Add Player
                  </button>
                )}
              </div>
            );
            })()}
          </div>
        )}

        {/* Game settings */}
        {selectedGame && selectedGame.settings.some((s) => !s.inGameOnly) && (
          <div>
            <label className="text-xs font-bold uppercase tracking-widest text-slate-500 block mb-3">
              Settings
            </label>
            <div className="space-y-3">
              {selectedGame.settings.filter((s) =>
                !s.inGameOnly && (!s.showWhen || settings[s.showWhen.setting] === s.showWhen.value)
              ).map((s) => {
                const isPicker = s.type === "number" && s.min !== undefined && s.max !== undefined;
                return (
                  <div key={s.key} className="bg-surface-card rounded-xl px-4 py-3">
                    <div className={cn("flex gap-4", isPicker ? "flex-col" : "items-center justify-between")}>
                      <div>
                        <div className="font-medium text-slate-200 text-sm">{s.label}</div>
                        {s.description && (
                          <div className="text-xs text-slate-500">{s.description}</div>
                        )}
                      </div>
                      {isPicker && (
                        <SettingPicker
                          value={(settings[s.key] as number) ?? (s.defaultValue as number)}
                          onChange={(v) => setSettings((prev) => ({ ...prev, [s.key]: v }))}
                          min={s.min!}
                          max={s.max!}
                          minLabel={s.minLabel}
                          homePosition={s.homePosition}
                        />
                      )}
                      {s.type === "number" && !isPicker && (
                        <input
                          type="number"
                          inputMode="numeric"
                          className="w-24 text-center rounded-lg bg-surface-elevated border border-slate-600 px-2 py-1.5 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-accent text-sm"
                          placeholder={String(s.defaultValue)}
                          value={settings[s.key] !== undefined ? String(settings[s.key]) : ""}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            setSettings((prev) => ({
                              ...prev,
                              [s.key]: isNaN(val) ? undefined : val,
                            }));
                          }}
                        />
                      )}
                      {s.type === "boolean" && (() => {
                        const isEnabled = Boolean(settings[s.key]);
                        return (
                          <button
                            onClick={() =>
                              setSettings((prev) => ({ ...prev, [s.key]: !isEnabled }))
                            }
                            className={cn(
                              "flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-sm font-medium transition-colors shrink-0",
                              isEnabled
                                ? "border-accent bg-accent/10 text-accent"
                                : "border-slate-600 bg-surface text-slate-400"
                            )}
                          >
                            <div className={cn(
                              "w-4 h-4 rounded-full border-2 flex items-center justify-center transition-colors",
                              isEnabled ? "border-accent bg-accent" : "border-slate-500"
                            )}>
                              {isEnabled && (
                                <svg width="8" height="6" viewBox="0 0 8 6" fill="none">
                                  <path d="M1 3L3 5L7 1" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                                </svg>
                              )}
                            </div>
                            {isEnabled ? "On" : "Off"}
                          </button>
                        );
                      })()}
                      {s.type === "select" && (
                        <select
                          className="rounded-lg bg-surface-elevated border border-slate-600 px-2 py-1.5 text-slate-100 focus:outline-none focus:ring-2 focus:ring-accent text-sm"
                          value={String(settings[s.key] ?? s.defaultValue)}
                          onChange={(e) => {
                            // Store the option's own value, not the string the
                            // DOM hands back — options may be numbers and are
                            // compared by identity elsewhere
                            const opt = s.options?.find(
                              (o) => String(o.value) === e.target.value
                            );
                            setSettings((prev) => ({
                              ...prev,
                              [s.key]: opt ? opt.value : e.target.value,
                            }));
                          }}
                        >
                          {s.options?.map((o) => (
                            <option key={String(o.value)} value={String(o.value)}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div className="bg-danger/10 border border-danger/30 rounded-xl px-4 py-3 text-danger text-sm">
            {error}
          </div>
        )}
      </main>

      <footer className="px-5 pb-8 safe-bottom">
        <Button
          size="lg"
          onClick={handleStart}
          loading={loading}
          disabled={!selectedGame}
        >
          Start Game
        </Button>
      </footer>
    </div>
  );
}

export default function NewGamePage() {
  return (
    <Suspense>
      <NewGameForm />
    </Suspense>
  );
}

