"use client";
import { useState } from "react";
import { Check, Pencil } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { MAX_NAME_LENGTH } from "@/lib/names";
import { pluralize } from "@/lib/utils";

export interface MyPerson {
  id: string;
  name: string;
  games: number;
  aliases: string[];
}

interface MyPlayerCardProps {
  person: MyPerson;
  onChange: (person: MyPerson) => void;
}

/** Who the signed-in user is in games, and the name they go by there. */
export function MyPlayerCard({ person, onChange }: MyPlayerCardProps) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(person.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    setSaving(true);
    try {
      const res = await fetch("/api/user/person", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Failed to save name.");
      onChange(data.person);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save name.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-surface-card rounded-2xl px-4 py-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-xs font-bold uppercase tracking-widest text-slate-500">Screen Name</div>
        {!editing && (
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
            Edit
          </button>
        )}
      </div>

      {editing ? (
        <div className="space-y-3">
          <Input
            aria-label="Screen name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={MAX_NAME_LENGTH}
            autoComplete="off"
            placeholder="Your name or gamertag"
            hint="Your name in games, on the leaderboard and in history."
          />
          {error && <p className="text-danger text-sm bg-danger/10 rounded-lg px-3 py-2">{error}</p>}
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" className="flex-1" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button size="sm" className="flex-1" onClick={save} loading={saving} disabled={!name.trim()}>
              <Check size={14} />
              Save
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <p className="text-slate-200 font-medium">{person.name}</p>
          <p className="text-slate-500 text-xs">
            {pluralize(person.games, "game")}
            {person.aliases.length > 0 && ` · also ${person.aliases.join(", ")}`}
          </p>
        </div>
      )}

      <p className="text-slate-600 text-xs">
        Played before you had an account? An admin can add those games to yours.
      </p>
    </div>
  );
}
