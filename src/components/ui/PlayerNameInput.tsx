"use client";
import { useEffect, useId, useState } from "react";
import { UserPlus } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/utils";
import { nameKey } from "@/lib/names";

export interface PersonOption {
  id: string;
  name: string;
  // Other names that find this person
  aliases: string[];
  games: number;
}

/** Everyone who can be picked, most recently played first. Empty until loaded. */
export function usePeople(): PersonOption[] {
  const [people, setPeople] = useState<PersonOption[]>([]);
  useEffect(() => {
    fetch("/api/people")
      .then((r) => r.json())
      .then((data) => Array.isArray(data) && setPeople(data))
      .catch(() => {});
  }, []);
  return people;
}

const MAX_SHOWN = 6;

/** People whose name, or another name of theirs, contains the text. Names that start with it come first. */
function searchPeople(people: PersonOption[], text: string): PersonOption[] {
  const query = nameKey(text);
  if (!query) return people;
  const rank = (p: PersonOption) => {
    const names = [p.name, ...p.aliases].map(nameKey);
    if (names.some((n) => n.startsWith(query))) return 0;
    return names.some((n) => n.includes(query)) ? 1 : 2;
  };
  return people
    .map((p) => ({ p, rank: rank(p) }))
    .filter((x) => x.rank < 2)
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.p);
}

interface PlayerNameInputProps {
  value: string;
  onChange: (name: string) => void;
  people: PersonOption[];
  // Names in the other boxes, which can't be picked twice
  taken?: string[];
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  // Enter, when no suggestion is highlighted
  onEnter?: () => void;
  // Lists suggestions in the page instead of floating over it, for a modal
  inline?: boolean;
}

/** A name box that offers people who have played before, so they aren't added twice. */
export function PlayerNameInput({
  value,
  onChange,
  people,
  taken = [],
  placeholder,
  className,
  autoFocus,
  onEnter,
  inline,
}: PlayerNameInputProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);

  const key = nameKey(value);
  const takenKeys = new Set(taken.map(nameKey).filter(Boolean));
  const namesOf = (p: PersonOption) => [p.name, ...p.aliases].map(nameKey);
  const options = searchPeople(people, value)
    .filter((p) => !namesOf(p).some((n) => takenKeys.has(n)))
    .slice(0, MAX_SHOWN);
  const isKnown = people.some((p) => namesOf(p).includes(key));
  const isNew = key !== "" && people.length > 0 && !isKnown;
  // Nothing left to suggest once the box holds exactly the person on offer
  const settled = options.length === 1 && options[0].name === value;
  const showList = open && !settled && (options.length > 0 || isNew);

  const pick = (person: PersonOption) => {
    onChange(person.name);
    setOpen(false);
    setHighlighted(-1);
  };

  return (
    <div className={cn("relative min-w-0", className)}>
      <Input
        placeholder={placeholder}
        value={value}
        autoFocus={autoFocus}
        autoComplete="off"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={highlighted >= 0 ? `${listId}-${highlighted}` : undefined}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setHighlighted(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!showList || options.length === 0) return;
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            setHighlighted((h) => (h < 0 && step < 0 ? options.length - 1 : (h + step + options.length) % options.length));
          } else if (e.key === "Enter") {
            if (showList && options[highlighted]) {
              e.preventDefault();
              pick(options[highlighted]);
            } else onEnter?.();
          } else if (e.key === "Escape" && showList) {
            // Closes the list, not the modal around it
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {showList && (
        <ul
          id={listId}
          role="listbox"
          // Keeps the focus in the box, so a tap lands before the list closes
          onMouseDown={(e) => e.preventDefault()}
          className={cn(
            "mt-1 overflow-hidden rounded-xl border border-slate-600 bg-surface-elevated",
            !inline && "absolute left-0 right-0 z-20 shadow-2xl"
          )}
        >
          {options.map((p, i) => {
            const alias = nameKey(p.name).includes(key) ? undefined : p.aliases.find((a) => nameKey(a).includes(key));
            return (
              <li
                key={p.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === highlighted}
                onClick={() => pick(p)}
                className={cn(
                  "flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-sm text-slate-200",
                  i === highlighted && "bg-accent/20"
                )}
              >
                <span className="truncate">
                  {p.name}
                  {alias && <span className="text-slate-500"> ({alias})</span>}
                </span>
                <span className="shrink-0 text-xs text-slate-500">{p.games}</span>
              </li>
            );
          })}
          {isNew && (
            <li className="flex items-center gap-1.5 border-t border-slate-700/50 px-3 py-2 text-xs text-slate-500 first:border-t-0">
              <UserPlus size={12} className="shrink-0" />
              New player
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
