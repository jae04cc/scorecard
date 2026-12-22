"use client";
import { useState } from "react";
import { Check, Pencil, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { searchPeople, usePeople, type PersonOption } from "@/components/ui/PlayerNameInput";
import { MAX_NAME_LENGTH, nameKey } from "@/lib/names";
import { pluralize } from "@/lib/utils";

export interface MyPerson {
  id: string;
  name: string;
  games: number;
  aliases: Array<{ id: string; name: string; games: number }>;
}

interface MyPlayerCardProps {
  // Null until the account is connected to a player
  person: MyPerson | null;
  suggestedName: string;
  onChange: (person: MyPerson | null) => void;
}

const gamesLabel = (games: number) => pluralize(games, "game");

/** Which player the signed-in user is: their name in games, and past names that were also them. */
export function MyPlayerCard({ person, suggestedName, onChange }: MyPlayerCardProps) {
  const people = usePeople(person);
  const [editing, setEditing] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [name, setName] = useState(person?.name ?? suggestedName);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (method: "PATCH" | "DELETE", path: string, body?: unknown) => {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/user/person${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // The name belongs to a past player nobody has claimed
        const past = people.find((p) => p.id === data.claimableId);
        if (past && confirm(`${past.name} has already played ${gamesLabel(past.games)}. Is that you?`)) {
          await claim(past, false);
          return;
        }
        throw new Error(data.error ?? "Something went wrong");
      }
      onChange(data.person);
      setName(data.person?.name ?? suggestedName);
      setEditing(false);
      setClaiming(false);
      setSearch("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const claim = async (past: PersonOption, ask = true) => {
    const question = person
      ? `Add ${past.name}'s ${gamesLabel(past.games)} to yours? They will show under ${person.name}.`
      : `Connect your account to ${past.name} and their ${gamesLabel(past.games)}?`;
    if (ask && !confirm(question)) return;
    await send("PATCH", "", { claimId: past.id });
  };

  // Players without an account. Names like the user's own come first.
  const unclaimed = people.filter((p) => !p.hasAccount && p.id !== person?.id && !person?.aliases.some((a) => a.id === p.id));
  const mine = nameKey(person?.name ?? suggestedName);
  const matches = search
    ? searchPeople(unclaimed, search)
    : [...unclaimed].sort((a, b) => Number(nameKey(b.name).startsWith(mine)) - Number(nameKey(a.name).startsWith(mine)));

  const claimList = (
    <div className="space-y-2">
      {unclaimed.length > 5 && (
        <Input
          placeholder="Search names"
          aria-label="Search names"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-h-[40px] py-2 text-base"
          autoComplete="off"
        />
      )}
      <div className="max-h-64 divide-y divide-slate-700/50 overflow-y-auto rounded-xl bg-surface-elevated">
        {matches.map((p) => (
          <div key={p.id} className="flex items-center gap-3 px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-sm text-slate-200">{p.name}</span>
            <span className="shrink-0 text-xs text-slate-500">{gamesLabel(p.games)}</span>
            <Button size="sm" variant="secondary" onClick={() => claim(p)} disabled={busy} className="shrink-0">
              That&apos;s me
            </Button>
          </div>
        ))}
        {matches.length === 0 && <p className="px-3 py-3 text-sm text-slate-500">No players match.</p>}
      </div>
    </div>
  );

  return (
    <div className="bg-surface-card rounded-2xl px-4 py-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-xs font-bold uppercase tracking-widest text-slate-500">Player</div>
        {person && !editing && (
          <button
            type="button"
            onClick={() => {
              setName(person.name);
              setError(null);
              setEditing(true);
            }}
            className="flex items-center gap-1 px-2.5 py-1 rounded-xl border border-slate-600 text-xs text-slate-400 transition-colors"
          >
            <Pencil size={11} />
            Change name
          </button>
        )}
      </div>

      {!person && unclaimed.length > 0 && (
        <>
          <p className="text-sm text-slate-300">Have you played before? Pick the name you were entered under.</p>
          {claimList}
          <p className="text-sm text-slate-300 pt-1">Or start as a new player:</p>
        </>
      )}

      {editing || !person ? (
        <div className="space-y-3">
          <Input
            aria-label="Player name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={MAX_NAME_LENGTH}
            autoComplete="off"
            placeholder="Your name or gamertag"
            hint="Your name in games, on the leaderboard and in history. Use a gamertag if you like."
          />
          <div className="flex gap-2">
            {person && (
              <Button variant="secondary" size="sm" className="flex-1" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            )}
            <Button
              size="sm"
              className="flex-1"
              onClick={() => send("PATCH", "", { name })}
              loading={busy}
              disabled={!name.trim()}
            >
              <Check size={14} />
              Save
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <p className="text-slate-200 font-medium">{person.name}</p>
          <p className="text-slate-500 text-xs">{gamesLabel(person.games)}</p>
        </div>
      )}

      {person && person.aliases.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-slate-500">Also you:</p>
          <div className="flex flex-wrap gap-1.5">
            {person.aliases.map((a) => (
              <span
                key={a.id}
                className="flex items-center gap-1.5 rounded-lg bg-surface-elevated pl-2.5 pr-1 py-1 text-xs text-slate-300"
              >
                {a.name}
                <button
                  type="button"
                  aria-label={`Remove ${a.name}`}
                  disabled={busy}
                  onClick={() => {
                    const effect = a.games > 0 ? ` Its ${gamesLabel(a.games)} will no longer count as yours.` : "";
                    if (confirm(`Remove "${a.name}" from your names?${effect}`)) send("DELETE", `?id=${a.id}`);
                  }}
                  className="p-0.5 text-slate-500"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {error && <p className="text-danger text-sm bg-danger/10 rounded-lg px-3 py-2">{error}</p>}

      {person && unclaimed.length > 0 && (
        <div className="space-y-2">
          <button type="button" onClick={() => setClaiming((v) => !v)} className="text-xs text-accent-light">
            {claiming ? "Close" : "Played under another name too?"}
          </button>
          {claiming && claimList}
        </div>
      )}

      {person && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (confirm(`Disconnect your account from ${person.name}? The games stay, but they won't be yours.`)) {
              send("DELETE", `?id=${person.id}`);
            }
          }}
          className="block text-xs text-slate-600"
        >
          This isn&apos;t me
        </button>
      )}
    </div>
  );
}
