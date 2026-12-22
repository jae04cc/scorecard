"use client";
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Users, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { MAX_NAME_LENGTH, nameKey } from "@/lib/names";
import { cn, pluralize } from "@/lib/utils";

interface AdminPerson {
  id: string;
  name: string;
  userId: string | null;
  games: number;
  aliases: Array<{ id: string; name: string; games: number }>;
}

interface Account {
  id: string;
  name: string | null;
  email: string | null;
}

const accountLabel = (a: Account) => a.name ?? a.email ?? "Unknown";

const selectClass =
  "w-full min-h-[44px] rounded-xl border border-slate-600 bg-surface-elevated px-3 py-2 text-base text-slate-200";

/** Every player: rename, merge duplicates, and connect them to accounts. */
export function PlayersAdmin({ accounts }: { accounts: Account[] }) {
  const [people, setPeople] = useState<AdminPerson[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const data = await fetch("/api/admin/people").then((r) => r.json()).catch(() => []);
    setPeople(Array.isArray(data) ? data : []);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const change = async (id: string, body: Record<string, unknown>): Promise<boolean> => {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/people/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setError((await res.json().catch(() => ({}))).error ?? "Failed to update player");
        return false;
      }
      await load();
      return true;
    } finally {
      setBusy(false);
    }
  };

  const toggle = (person: AdminPerson) => {
    setError(null);
    setName(person.name);
    setOpenId(openId === person.id ? null : person.id);
  };

  if (people === null) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-spin rounded-full h-8 w-8 border-2 border-accent border-t-transparent" />
      </div>
    );
  }
  if (people.length === 0) {
    return (
      <div className="bg-surface-card rounded-2xl px-4 py-8 flex flex-col items-center text-center gap-2">
        <Users size={28} className="text-slate-700 mb-1" />
        <p className="text-slate-400 text-sm font-medium">No players yet</p>
        <p className="text-slate-600 text-xs max-w-xs">Players show up here once they&apos;re in a game.</p>
      </div>
    );
  }

  const query = nameKey(search);
  const shown = people
    .filter((p) => [p.name, ...p.aliases.map((a) => a.name)].some((n) => nameKey(n).includes(query)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const linkedAccounts = new Set(people.map((p) => p.userId));

  return (
    <div className="space-y-3">
      {people.length > 8 && (
        <Input placeholder="Search players" aria-label="Search players" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
      )}
      <div className="bg-surface-card rounded-2xl overflow-hidden divide-y divide-slate-700/50">
        {shown.map((person) => {
          const isOpen = openId === person.id;
          const account = accounts.find((a) => a.id === person.userId);
          return (
            <div key={person.id}>
              <button type="button" onClick={() => toggle(person)} aria-expanded={isOpen} className="w-full px-4 py-3 flex items-center gap-3 text-left">
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-slate-200 text-sm truncate">{person.name}</p>
                  <p className="text-xs text-slate-500 truncate">
                    {[
                      pluralize(person.games, "game"),
                      person.userId && `account: ${account ? accountLabel(account) : "linked"}`,
                      person.aliases.length > 0 && `also ${person.aliases.map((a) => a.name).join(", ")}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <ChevronDown size={14} className={cn("shrink-0 text-slate-500 transition-transform", isOpen && "rotate-180")} />
              </button>

              {isOpen && (
                <div className="px-4 pb-4 space-y-4">
                  <div className="flex items-end gap-2">
                    <div className="flex-1">
                      <Input
                        label="Name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        maxLength={MAX_NAME_LENGTH}
                        autoComplete="off"
                      />
                    </div>
                    <Button
                      variant="secondary"
                      onClick={() => change(person.id, { name })}
                      disabled={busy || !name.trim() || name.trim() === person.name}
                    >
                      Rename
                    </Button>
                  </div>

                  <label className="block space-y-1">
                    <span className="text-sm font-medium text-slate-300">Same person as</span>
                    <select
                      className={selectClass}
                      value=""
                      disabled={busy}
                      onChange={async (e) => {
                        const into = people.find((p) => p.id === e.target.value);
                        if (!into) return;
                        const question = `Merge ${person.name} into ${into.name}? Their ${pluralize(person.games, "game")} will show under ${into.name}. You can undo this later.`;
                        if (confirm(question) && (await change(person.id, { mergeInto: into.id }))) setOpenId(null);
                      }}
                    >
                      <option value="">Choose a player to merge into</option>
                      {[...people]
                        .filter((p) => p.id !== person.id)
                        .sort((a, b) => a.name.localeCompare(b.name))
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({pluralize(p.games, "game")})
                          </option>
                        ))}
                    </select>
                  </label>

                  {person.aliases.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-sm font-medium text-slate-300">Other names</p>
                      <div className="flex flex-wrap gap-1.5">
                        {person.aliases.map((a) => (
                          <span key={a.id} className="flex items-center gap-1.5 rounded-lg bg-surface-elevated pl-2.5 pr-1 py-1 text-xs text-slate-300">
                            {a.name}
                            <button
                              type="button"
                              aria-label={`Separate ${a.name}`}
                              disabled={busy}
                              onClick={() => {
                                const effect = a.games > 0 ? ` with its ${pluralize(a.games, "game")}` : "";
                                if (confirm(`Separate ${a.name} from ${person.name}${effect}?`)) change(a.id, { mergeInto: null });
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

                  {accounts.length > 0 && (
                    <label className="block space-y-1">
                      <span className="text-sm font-medium text-slate-300">Account</span>
                      <select
                        className={selectClass}
                        value={person.userId ?? ""}
                        disabled={busy}
                        onChange={(e) => change(person.id, { userId: e.target.value || null })}
                      >
                        <option value="">None</option>
                        {accounts
                          .filter((a) => a.id === person.userId || !linkedAccounts.has(a.id))
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {accountLabel(a)}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}

                  {error && <p className="text-danger text-sm bg-danger/10 rounded-lg px-3 py-2">{error}</p>}
                </div>
              )}
            </div>
          );
        })}
        {shown.length === 0 && <p className="px-4 py-3 text-sm text-slate-500">No players match.</p>}
      </div>
    </div>
  );
}
