"use client";
import { useEffect, useState, useCallback } from "react";
import { useRouter, useParams } from "next/navigation";
import {
  ArrowLeft,
  Plus,
  UserPlus,
  RotateCcw,
  CheckCircle,
  Trash2,
  Undo2,
  Settings2,
  Crown,
  Target,
} from "lucide-react";
import { GameIcon, gameIconStyle } from "@/components/ui/GameIcon";
import { HeaderActions } from "@/components/ui/HeaderActions";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Input } from "@/components/ui/Input";
import { PlayerNameInput, usePeople } from "@/components/ui/PlayerNameInput";
import { Badge } from "@/components/ui/Badge";
import { SettingPicker } from "@/components/ui/SettingPicker";
import { ScoreTable } from "@/components/game/ScoreTable";
import { StandingsBar } from "@/components/game/StandingsBar";
import { RoundEntryModal } from "@/components/game/RoundEntryModal";
import { CheatSheet } from "@/components/game/CheatSheet";
import { DownforceScorecard } from "@/components/game/DownforceScorecard";
import { canAddPlayer, getGame, type GameDefinition } from "@/lib/games";
import { computeResult, getTargetKey, type RoundEntry, type ScoredEntry, type SessionResult } from "@/lib/games/scoring";
import { gameLabel } from "@/lib/gameLabel";
import { cn, formatDateTime, generateId, toProperCase, liveProperCase } from "@/lib/utils";
import { onRoundQueue, requestRoundSync } from "@/lib/offline";

interface SessionData {
  id: string;
  gameId: string;
  status: string;
  createdAt: number;
  settings: string;
  players: Array<{
    id: string;
    name: string;
    team: string | null;
    position: number;
    active: boolean;
  }>;
  rounds: Array<{
    id: string;
    roundNumber: number;
    label: string | null;
    createdAt: number;
    scores: Array<{ playerId: string; score: number; metadata: string }>;
  }>;
  // Worked out by the server
  result: SessionResult;
}

function haptic() {
  if (typeof navigator !== "undefined" && "vibrate" in navigator) {
    navigator.vibrate(10);
  }
}

export default function GamePage() {
  const params = useParams();
  const router = useRouter();
  const sessionId = params.id as string;

  const [session, setSession] = useState<SessionData | null>(null);
  const [game, setGame] = useState<GameDefinition | null>(null);
  const [loading, setLoading] = useState(true);

  // Modal state
  const [roundEntryOpen, setRoundEntryOpen] = useState(false);
  const [editingRoundId, setEditingRoundId] = useState<string | null>(null);
  const [addPlayerOpen, setAddPlayerOpen] = useState(false);
  const [newPlayerName, setNewPlayerName] = useState("");
  const people = usePeople();
  const [endGameOpen, setEndGameOpen] = useState(false);
  const [endWinnerId, setEndWinnerId] = useState<string | null>(null);
  const [endWonGame, setEndWonGame] = useState<boolean | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [localSettings, setLocalSettings] = useState<Record<string, unknown>>({});

  // Rounds saved on this device that the server doesn't have yet
  const [pendingSync, setPendingSync] = useState(false);

  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const res = await fetch(`/api/sessions/${sessionId}`);
    if (res.ok) setSession(await res.json());
  }, [sessionId]);

  useEffect(() => {
    const init = async () => {
      const sessionRes = await fetch(`/api/sessions/${sessionId}`);
      if (!sessionRes.ok) {
        router.push("/");
        return;
      }
      const sessionData: SessionData = await sessionRes.json();
      setSession(sessionData);
      setGame(getGame(sessionData.gameId) ?? null);
      setLoading(false);
    };
    init();
  }, [sessionId, router]);

  useEffect(
    () =>
      onRoundQueue(({ waiting }) => {
        const isWaiting = waiting.includes(sessionId);
        setPendingSync(isWaiting);
        if (!isWaiting) refresh().catch(() => {});
      }),
    [refresh, sessionId]
  );

  if (loading || !session || !game) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-2 border-accent border-t-transparent" />
      </div>
    );
  }

  if (game.id === "downforce") {
    return (
      <DownforceScorecard
        sessionId={sessionId}
        session={session}
        onRefresh={refresh}
      />
    );
  }

  const settings = JSON.parse(session.settings ?? "{}");
  const activePlayers = session.players.filter((p) => p.active);

  const { standings, targetLabel, lowestWins } = session.result;
  const targetScore = session.result.targetScore ?? undefined;

  const hasWinner = standings.some((s) => s.isWinning);

  // --- Handlers ---

  // Shows a change to the rounds that is waiting on this device to be sent.
  // The same scoring code runs here and on the server, so the totals are the
  // ones the server will arrive at.
  const showPendingRounds = (change: (rounds: SessionData["rounds"]) => SessionData["rounds"]) => {
    setPendingSync(true);
    setSession((prev) => {
      if (!prev) return prev;
      const next = { ...prev, rounds: change(prev.rounds) };
      return { ...next, result: computeResult(game, next) };
    });
    // The connection may already be back
    requestRoundSync();
  };

  // Sends a change to the rounds. Resolves to true when the server has it, or
  // false when the service worker kept it to send later (202).
  const sendRound = async (method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<boolean> => {
    const res = await fetch(`/api/sessions/${sessionId}/rounds${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // Deleting a round that is already gone is still a delete
    if (!res.ok && !(method === "DELETE" && res.status === 404)) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error ?? "Failed to save round");
    }
    return res.status !== 202;
  };

  const toStoredScores = (scores: ScoredEntry[]) =>
    scores.map((s) => ({ playerId: s.playerId, score: s.score, metadata: JSON.stringify(s.metadata) }));

  const handleAddRound = async (entries: RoundEntry[], scores: ScoredEntry[]) => {
    // Choosing the id here lets a retry be recognised as the same round, and
    // lets the round be edited before it has been sent
    const id = generateId();
    const saved = await sendRound("POST", "", { id, entries });
    haptic();
    if (saved) await refresh();
    else {
      showPendingRounds((rounds) => [
        ...rounds,
        {
          id,
          roundNumber: (rounds[rounds.length - 1]?.roundNumber ?? 0) + 1,
          label: null,
          createdAt: Date.now(),
          scores: toStoredScores(scores),
        },
      ]);
    }
  };

  const handleUpdateRound = async (roundId: string, entries: RoundEntry[], scores: ScoredEntry[]) => {
    const saved = await sendRound("PUT", `/${roundId}`, { entries });
    haptic();
    if (saved) await refresh();
    else {
      showPendingRounds((rounds) =>
        rounds.map((r) => (r.id === roundId ? { ...r, scores: toStoredScores(scores) } : r))
      );
    }
  };

  // Resolves to false when the delete is waiting to be sent
  const deleteRound = async (roundId: string): Promise<boolean> => {
    try {
      const saved = await sendRound("DELETE", `/${roundId}`);
      if (!saved) showPendingRounds((rounds) => rounds.filter((r) => r.id !== roundId));
      return saved;
    } catch (e) {
      alert(e instanceof Error ? e.message : "Failed to delete round");
      return true;
    }
  };

  const handleEditRound = (roundId: string) => {
    setEditingRoundId(roundId);
    setRoundEntryOpen(true);
  };

  const handleDeleteRound = async (roundId: string) => {
    if (!confirm("Delete this round?")) return;
    if (await deleteRound(roundId)) await refresh();
  };

  const handleUndoRound = async () => {
    if (session.rounds.length === 0) return;
    const lastRound = session.rounds[session.rounds.length - 1];
    if (await deleteRound(lastRound.id)) await refresh();
  };

  const handleAddPlayer = async () => {
    const typed = newPlayerName.trim();
    if (!typed) return;
    const name = people.some((p) => p.name === typed) ? typed : toProperCase(typed);
    setActionError(null);
    setActionLoading(true);
    try {
      const res = await fetch(`/api/sessions/${sessionId}/players`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      setNewPlayerName("");
      setAddPlayerOpen(false);
      await refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Error");
    } finally {
      setActionLoading(false);
    }
  };

  const handleRemovePlayer = async (playerId: string, name: string) => {
    if (!confirm(`Remove ${name} from this game?`)) return;
    await fetch(`/api/sessions/${sessionId}/players/${playerId}`, { method: "DELETE" });
    await refresh();
  };

  const handleSaveSettings = async () => {
    setActionLoading(true);
    try {
      const merged = { ...settings, ...localSettings };
      // Normalize the custom game name the same way the new-game screen does.
      if (game?.id === "custom" && typeof merged.customName === "string") {
        merged.customName = toProperCase(merged.customName);
      }
      await fetch(`/api/sessions/${sessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: JSON.stringify(merged) }),
      });
      setSettingsOpen(false);
      await refresh();
    } finally {
      setActionLoading(false);
    }
  };

  const handleEndGame = async () => {
    setActionLoading(true);
    try {
      const isSinglePlayer = activePlayers.length === 1;
      const updatedSettings = isSinglePlayer
        ? JSON.stringify({ ...settings, wonGame: endWonGame ?? false })
        : endWinnerId
          ? JSON.stringify({ ...settings, manualWinnerId: endWinnerId })
          : session.settings;
      await fetch(`/api/sessions/${sessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "completed",
          completedAt: Date.now(),
          settings: updatedSettings,
        }),
      });
      setEndGameOpen(false);
      router.push(`/history/${sessionId}`);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSave = async (redirect: "/" | "/new" = "/") => {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/sessions/${sessionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "completed", completedAt: Date.now() }),
      });
      if (!res.ok) throw new Error("Failed to save game");
      router.refresh();
      router.push(redirect);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to save game");
    } finally {
      setActionLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm("Delete this game? This cannot be undone.")) return;
    setActionLoading(true);
    try {
      await fetch(`/api/sessions/${sessionId}`, { method: "DELETE" });
      router.refresh();
      router.push("/");
    } finally {
      setActionLoading(false);
    }
  };

  const handleReset = async () => {
    setActionLoading(true);
    try {
      let allSaved = true;
      for (const r of session.rounds) {
        if (!(await deleteRound(r.id))) allSaved = false;
      }
      setResetOpen(false);
      if (allSaved) await refresh();
    } finally {
      setActionLoading(false);
    }
  };

  const editingRound = editingRoundId
    ? session.rounds.find((r) => r.id === editingRoundId)
    : null;

  const editingInitialValues = editingRound
    ? Object.fromEntries(
        editingRound.scores.map((s) => {
          const player = session.players.find((p) => p.id === s.playerId);
          const key = player ? getTargetKey(game, player) : s.playerId;
          return [key, { score: s.score, ...JSON.parse(s.metadata ?? "{}") }];
        })
      )
    : undefined;

  // Someone added by mistake can go again, as long as that loses no scores
  const scoredIds = new Set(session.rounds.flatMap((r) => r.scores.map((s) => s.playerId)));
  const removablePlayers =
    session.rounds.length > 0 && activePlayers.length > game.minPlayers
      ? activePlayers.filter((p) => !scoredIds.has(p.id))
      : [];

  const nextRoundNumber = (session.rounds[session.rounds.length - 1]?.roundNumber ?? 0) + 1;

  return (
    <div className="flex flex-col min-h-screen">
      {/* Header */}
      <header className="px-4 pt-8 pb-4 border-b border-slate-700/50">
        <div className="flex items-center gap-2 mb-3">
          <button
            onClick={() => router.push("/")}
            className="p-2 rounded-xl text-slate-400 transition-colors"
          >
            <ArrowLeft size={20} />
          </button>
          <div className="flex-1 min-w-0 overflow-hidden">
            <div className="flex items-center gap-2 flex-wrap">
              <div
                className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                style={gameIconStyle(game.id)}
              >
                <GameIcon gameId={game.id} size={16} strokeWidth={1.5} fallback={game.emoji} />
              </div>
              <h1 className="text-xl font-black text-white">{gameLabel(game.id, settings).name}</h1>
              <Badge variant={session.status === "active" ? "success" : "default"}>
                {session.status}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Started {formatDateTime(session.createdAt)}
            </p>
          </div>
          {/* Settings button — only when active and game has settings */}
          {session.status === "active" && game.settings.length > 0 && (
            <button
              onClick={() => {
                setLocalSettings({ ...settings });
                setSettingsOpen(true);
              }}
              className="p-2 rounded-xl text-slate-400 transition-colors"
            >
              <Settings2 size={18} />
            </button>
          )}
          <HeaderActions />
        </div>

        {/* Win target — a quiet label above the score bars, right-aligned over
            the "X left" column it counts down to */}
        {targetLabel && (
          <div className="mt-2 mb-2 flex items-center justify-end gap-1.5 text-warning">
            <Target size={13} />
            <span className="text-xs font-bold uppercase tracking-wider">{targetLabel}</span>
          </div>
        )}

        {/* Standings bar */}
        <StandingsBar
          standings={standings}
          winConditionType={game.winCondition.type}
          targetScore={targetScore}
          lowestWins={lowestWins}
        />
      </header>

      {/* Main content */}
      <main className="flex-1 px-4 py-4 space-y-4 overflow-x-hidden">
        {pendingSync && (
          <p className="text-center text-xs text-slate-500">
            Scores are saved on this device and will sync when you&apos;re back online.
          </p>
        )}

        {/* Win notification */}
        {hasWinner && session.status === "active" && (() => {
          const winners = standings.filter((s) => s.isWinning);
          const winningNames = winners.map((s) => s.playerName).join(" & ");
          // Teammates cross the line together as one winning side, so count
          // distinct teams (falling back to player id for solo games) rather
          // than winner rows — otherwise a team win reads as a tie.
          const winningSides = new Set(winners.map((s) => s.team ?? s.playerId));
          const isTie = winningSides.size > 1;
          return (
            <div className="bg-success/20 border border-success/40 rounded-2xl px-4 py-4 flex flex-col items-center gap-1 text-center">
              <span className="text-3xl">{isTie ? "🤝" : "🏆"}</span>
              <div className="font-bold text-success text-lg">
                {isTie ? `${winningNames} are tied for the win!` : `${winningNames} won!`}
              </div>
            </div>
          );
        })()}

        {/* Score table */}
        {(() => {
          const countSweeps = (settings["countSweeps"] as boolean) ?? false;
          const sweepPoints = (settings["sweepPoints"] as number) ?? 1;
          const getScoreBreakdown = game.id === "casino" && countSweeps
            ? (score: number, metadata?: string) => {
                if (!metadata) return null;
                try {
                  const meta = JSON.parse(metadata) as Record<string, number>;
                  const sweepCount = meta["sweeps"] ?? 0;
                  if (sweepCount === 0) return null;
                  const extra = sweepCount * sweepPoints;
                  return { base: score - extra, extra };
                } catch { return null; }
              }
            : undefined;

          const bagPenaltyAt = settings["bagPenaltyAt"] as number | undefined;
          const showBags = bagPenaltyAt === undefined ? true : bagPenaltyAt > 0;
          return (
            <ScoreTable
              players={session.players}
              rounds={session.rounds}
              standings={standings}
              roundName={game.roundName}
              teamBubbleHeaders={activePlayers.some((p) => p.team)}
              targetScore={targetScore}
              onEditRound={session.status === "active" ? handleEditRound : undefined}
              onDeleteRound={session.status === "active" ? handleDeleteRound : undefined}
              getScoreBreakdown={getScoreBreakdown}
              lowestWins={lowestWins}
              showBags={showBags}
            />
          );
        })()}

        {/* Downforce single-player info card */}
        {game.id === "downforce" && (
          <div className="bg-surface-card rounded-2xl px-4 py-4 space-y-3">
            <p className="text-xs text-slate-500 leading-relaxed">
              This is a personal scorecard for tracking your own Downforce payouts. It's not intended to track everyone's scores simultaneously. Enter your auction spend via the{" "}
              <span className="text-slate-400">⚙ settings</span> icon, add a checkpoint after each payout, then mark whether you won at the end. Win/loss results count toward your stats.
            </p>
            {/* Simplified Downforce scorecard illustration */}
            <svg viewBox="0 0 280 160" xmlns="http://www.w3.org/2000/svg" className="w-full opacity-40">
              {/* Column headers */}
              <line x1="10" y1="20" x2="270" y2="20" stroke="#94a3b8" strokeWidth="1"/>
              <text x="15" y="15" fontSize="7" fill="#94a3b8" fontFamily="monospace">CAR #</text>
              {[1,2,3,4,5].map((c, i) => (
                <text key={c} x={70 + i * 40} y="15" fontSize="7" fill="#94a3b8" fontFamily="monospace" textAnchor="middle">#{c}</text>
              ))}
              {/* Betting card rows */}
              {["BET A","BET B","BET C"].map((label, row) => (
                <g key={label}>
                  <line x1="10" y1={20 + (row+1)*22} x2="270" y2={20 + (row+1)*22} stroke="#334155" strokeWidth="0.5"/>
                  <text x="15" y={20 + (row+1)*22 - 7} fontSize="6" fill="#64748b" fontFamily="monospace">{label}</text>
                  {[1,2,3,4,5].map((c, i) => (
                    <line key={c} x1={50 + i * 40} y1={20 + row*22 + 4} x2={90 + i * 40} y2={20 + row*22 + 4} stroke="#334155" strokeWidth="0.5"/>
                  ))}
                </g>
              ))}
              {/* Checkpoint rows */}
              {["CP 1","CP 2","CP 3","FINAL"].map((label, row) => (
                <g key={label}>
                  <line x1="10" y1={86 + (row+1)*18} x2="270" y2={86 + (row+1)*18} stroke="#334155" strokeWidth="0.5"/>
                  <text x="15" y={86 + (row+1)*18 - 5} fontSize="6" fill="#64748b" fontFamily="monospace">{label}</text>
                  {[1,2,3,4,5].map((c, i) => (
                    <rect key={c} x={50 + i * 40} y={86 + row*18 + 2} width="38" height="10" rx="1" fill="none" stroke="#334155" strokeWidth="0.5"/>
                  ))}
                </g>
              ))}
              {/* Net row */}
              <line x1="10" y1="158" x2="270" y2="158" stroke="#94a3b8" strokeWidth="1"/>
              <text x="15" y="155" fontSize="6" fill="#94a3b8" fontFamily="monospace" fontWeight="bold">NET</text>
              {[1,2,3,4,5].map((c, i) => (
                <rect key={c} x={50 + i * 40} y="145" width="38" height="11" rx="1" fill="none" stroke="#64748b" strokeWidth="0.75"/>
              ))}
            </svg>
          </div>
        )}

        {session.status === "active" && (canAddPlayer(game, session.players) || removablePlayers.length > 0) && (
          <button
            type="button"
            onClick={() => {
              setNewPlayerName("");
              setActionError(null);
              setAddPlayerOpen(true);
            }}
            disabled={pendingSync}
            className="mx-auto flex items-center gap-1.5 px-3 text-sm text-slate-400 disabled:opacity-50"
          >
            <UserPlus size={14} />
            Add player
          </button>
        )}

        {/* Cheat sheet */}
        {(() => {
          const sections = game.getCheatSheet
            ? game.getCheatSheet(settings, { playerCount: activePlayers.length })
            : (game.cheatSheet ?? []);
          return sections.length > 0
            ? <CheatSheet sections={sections} gameName={game.name} />
            : null;
        })()}
      </main>

      {/* Bottom action bar */}
      {session.status === "active" && (
        <footer className="px-4 pt-3 pb-8 border-t border-slate-700/50" style={{ paddingBottom: "max(2rem, env(safe-area-inset-bottom, 2rem))" }}>
          {hasWinner ? (
            <div className="flex gap-2">
              <Button variant="danger" size="sm" onClick={handleDelete} loading={actionLoading} className="shrink-0">
                Delete
              </Button>
              <Button variant="secondary" size="sm" onClick={() => handleSave("/new")} loading={actionLoading} disabled={pendingSync} className="shrink-0">
                New Game
              </Button>
              <Button size="md" className="flex-1" onClick={() => handleSave("/")} loading={actionLoading} disabled={pendingSync}>
                <CheckCircle size={16} />
                Save
              </Button>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setResetOpen(true)}
                className="shrink-0"
                title="Reset all scores"
              >
                <RotateCcw size={16} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleUndoRound}
                disabled={session.rounds.length === 0}
                className="shrink-0"
                title={`Undo last ${game.roundName.toLowerCase()}`}
              >
                <Undo2 size={16} />
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setEndWinnerId(null);
                  setEndWonGame(null);
                  setEndGameOpen(true);
                }}
                disabled={pendingSync}
                className="shrink-0"
              >
                <CheckCircle size={16} />
                End
              </Button>
              <Button
                size="md"
                className="flex-1"
                onClick={() => {
                  setEditingRoundId(null);
                  setRoundEntryOpen(true);
                }}
              >
                <Plus size={18} />
                Add {game.roundName}
              </Button>
            </div>
          )}
        </footer>
      )}

      {/* --- Modals --- */}

      {/* Round entry */}
      <RoundEntryModal
        open={roundEntryOpen}
        onClose={() => {
          setRoundEntryOpen(false);
          setEditingRoundId(null);
        }}
        game={game}
        players={session.players}
        settings={settings}
        roundNumber={editingRoundId ? editingRound?.roundNumber : nextRoundNumber}
        initialValues={editingInitialValues}
        onSubmit={
          editingRoundId
            ? (entries, scores) => handleUpdateRound(editingRoundId, entries, scores)
            : handleAddRound
        }
      />

      {/* Add player */}
      <Modal open={addPlayerOpen} onClose={() => setAddPlayerOpen(false)} title="Add Player">
        <div className="space-y-4">
          {canAddPlayer(game, session.players) && (
            <PlayerNameInput
              value={newPlayerName}
              onChange={(v) => setNewPlayerName(people.some((p) => p.name === v) ? v : liveProperCase(v))}
              onEnter={handleAddPlayer}
              people={people}
              taken={activePlayers.map((p) => p.name)}
              autoFocus
              inline
              placeholder="Enter name"
            />
          )}
          {session.rounds.length > 0 && (
            <p className="text-xs text-slate-500">
              New players start at 0. To give one a starting score, edit an earlier {game.roundName.toLowerCase()} and
              enter it there.
            </p>
          )}
          {removablePlayers.map((p) => (
            <div key={p.id} className="flex items-center gap-3">
              <span className="flex-1 min-w-0 truncate text-sm text-slate-300">{p.name} has no scores yet</span>
              <Button variant="danger" size="sm" onClick={() => handleRemovePlayer(p.id, p.name)}>
                Remove
              </Button>
            </div>
          ))}
          {actionError && <p className="text-danger text-sm">{actionError}</p>}
          <div className="flex gap-3">
            <Button variant="secondary" onClick={() => setAddPlayerOpen(false)} className="flex-1">Cancel</Button>
            <Button
              onClick={handleAddPlayer}
              loading={actionLoading}
              disabled={!newPlayerName.trim() || !canAddPlayer(game, session.players)}
              className="flex-1"
            >
              Add Player
            </Button>
          </div>
        </div>
      </Modal>

      {/* End game — single-player: did you win? / multi-player: optional winner override */}
      <Modal open={endGameOpen} onClose={() => setEndGameOpen(false)} title="End Game">
        <div className="space-y-4">
          {activePlayers.length === 1 ? (
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-widest text-slate-500">Did you win?</p>
              <div className="flex gap-2">
                {([true, false] as const).map((won) => (
                  <button
                    key={String(won)}
                    type="button"
                    onClick={() => setEndWonGame(endWonGame === won ? null : won)}
                    className={cn(
                      "flex-1 py-2.5 rounded-xl border text-sm font-semibold transition-all",
                      endWonGame === won
                        ? won ? "border-success bg-success/15 text-success" : "border-danger bg-danger/15 text-danger"
                        : "border-slate-700 bg-surface-elevated text-slate-400"
                    )}
                  >
                    {won ? "🏆 Yes" : "Not this time"}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            !hasWinner && standings.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-widest text-slate-500">
                  Mark Winner <span className="text-slate-600 normal-case font-normal">(optional)</span>
                </p>
                <div className="space-y-1">
                  {(() => {
                    // Deduplicate by team: a team win belongs to the whole side,
                    // so show one row per team rather than one per player.
                    const seen = new Set<string>();
                    return standings.filter((s) => {
                      const key = s.team ?? s.playerId;
                      if (seen.has(key)) return false;
                      seen.add(key);
                      return true;
                    });
                  })().map((s) => {
                    const teamKey = s.team ?? s.playerId;
                    const selectedKey = endWinnerId
                      ? standings.find((m) => m.playerId === endWinnerId)?.team ?? endWinnerId
                      : null;
                    const isSelected = selectedKey === teamKey;
                    const label = s.team
                      ? `${s.team} (${standings.filter((m) => m.team === s.team).map((m) => m.playerName).join(" & ")})`
                      : s.playerName;
                    return (
                      <button
                        key={teamKey}
                        type="button"
                        onClick={() => setEndWinnerId(isSelected ? null : s.playerId)}
                        className={cn(
                          "w-full flex items-center gap-3 px-3 py-2 rounded-xl border transition-all text-left",
                          isSelected
                            ? "border-accent bg-accent/10 text-white"
                            : "border-slate-700 bg-surface-elevated text-slate-300"
                        )}
                      >
                        <Crown size={14} className={isSelected ? "text-accent" : "text-slate-600"} />
                        <span className="flex-1 text-sm font-medium">{label}</span>
                        <span className="font-mono text-xs text-slate-500">{s.total}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )
          )}
          <Button variant="secondary" onClick={() => setEndGameOpen(false)} className="w-full">
            Keep Playing
          </Button>
          <div className="flex gap-3">
            <Button variant="danger" onClick={handleDelete} loading={actionLoading} className="flex-1">
              Discard
            </Button>
            <Button onClick={handleEndGame} loading={actionLoading} className="flex-1">
              <CheckCircle size={16} />
              Save
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reset confirmation */}
      <Modal open={resetOpen} onClose={() => setResetOpen(false)} title="Reset Scores?">
        <div className="space-y-4">
          <p className="text-slate-300">
            This will permanently delete all rounds and scores for this game. Players will remain.
          </p>
          <div className="flex gap-3">
            <Button variant="secondary" onClick={() => setResetOpen(false)} className="flex-1">Cancel</Button>
            <Button variant="danger" onClick={handleReset} loading={actionLoading} className="flex-1">Reset Scores</Button>
          </div>
        </div>
      </Modal>

      {/* Settings edit modal */}
      <Modal open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Game Settings">
        <div className="space-y-5">
          {game.id === "custom" && (
            <div className="space-y-1.5">
              <label className="text-sm font-semibold text-slate-200">Game Name</label>
              <Input
                placeholder="e.g. Mahjong, Smash Up"
                value={String(
                  ("customName" in localSettings ? localSettings.customName : settings.customName) ?? ""
                )}
                onChange={(e) =>
                  setLocalSettings((prev) => ({ ...prev, customName: liveProperCase(e.target.value) }))
                }
                autoComplete="off"
              />
            </div>
          )}
          {game.settings.map((s) => {
            // `in` rather than ?? so an explicitly-cleared value isn't
            // overwritten by the stored one while the user is typing
            const readSetting = (key: string) =>
              key in localSettings ? localSettings[key] : settings[key];

            const showWhen = s.showWhen;
            if (showWhen) {
              if (readSetting(showWhen.setting) !== showWhen.value) return null;
            }
            const stored = readSetting(s.key);
            const currentVal = s.key in localSettings ? stored : stored ?? s.defaultValue;
            return (
              <div key={s.key} className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-semibold text-slate-200">{s.label}</label>
                  {s.description && (
                    <span className="text-xs text-slate-500">{s.description}</span>
                  )}
                </div>
                {s.type === "number" && s.min !== undefined && s.max !== undefined ? (
                  <SettingPicker
                    value={currentVal as number}
                    onChange={(v) => setLocalSettings((prev) => ({ ...prev, [s.key]: v }))}
                    min={s.min}
                    max={s.max}
                    minLabel={s.minLabel}
                    homePosition={s.homePosition}
                  />
                ) : s.type === "number" ? (
                  // Plain number setting (no min/max) — free-text entry,
                  // matching the new-game screen. Clearing it restores the
                  // game's default at save time.
                  <input
                    type="number"
                    inputMode="numeric"
                    placeholder={String(s.defaultValue)}
                    value={currentVal === undefined ? "" : String(currentVal)}
                    onChange={(e) => {
                      const parsed = parseFloat(e.target.value);
                      setLocalSettings((prev) => ({
                        ...prev,
                        [s.key]: isNaN(parsed) ? undefined : parsed,
                      }));
                    }}
                    className="w-full text-center rounded-xl bg-surface-elevated border border-slate-600 px-3 py-2 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-accent text-sm"
                  />
                ) : s.type === "boolean" ? (
                  <div className="flex gap-2">
                    {[true, false].map((v) => (
                      <button
                        key={String(v)}
                        type="button"
                        onClick={() => setLocalSettings((prev) => ({ ...prev, [s.key]: v }))}
                        className={cn(
                          "flex-1 py-2 rounded-xl text-sm font-medium border transition-colors",
                          currentVal === v
                            ? "bg-accent text-white border-accent"
                            : "bg-surface-elevated border-slate-600 text-slate-300"
                        )}
                      >
                        {v ? "On" : "Off"}
                      </button>
                    ))}
                  </div>
                ) : s.type === "select" && s.options ? (
                  <div className="flex gap-2 flex-wrap">
                    {s.options.map((opt) => (
                      <button
                        key={String(opt.value)}
                        type="button"
                        onClick={() => setLocalSettings((prev) => ({ ...prev, [s.key]: opt.value }))}
                        className={cn(
                          "px-3 py-1.5 rounded-xl text-sm font-medium border transition-colors",
                          // String compare: sessions created before select
                          // values were typed store them as strings
                          String(currentVal) === String(opt.value)
                            ? "bg-accent text-white border-accent"
                            : "bg-surface-elevated border-slate-600 text-slate-300"
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
          <div className="flex gap-3 pt-1">
            <Button variant="secondary" onClick={() => setSettingsOpen(false)} className="flex-1">Cancel</Button>
            <Button onClick={handleSaveSettings} loading={actionLoading} className="flex-1">Save Settings</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
