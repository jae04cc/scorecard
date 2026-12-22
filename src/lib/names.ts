// Player names, as text. No database here: the browser uses this too.

export const MAX_NAME_LENGTH = 30;

/** Trims a name and collapses its spaces, keeping the capitals as typed. */
export function cleanName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ");
}

/** What makes two spellings the same name: "jake " and "Jake" share a key. */
export function nameKey(name: string): string {
  return cleanName(name).toLowerCase();
}

/**
 * "Player 2" is what an empty box becomes when a game starts. It is a
 * different person every time, so it never becomes an identity.
 */
export function isPlaceholderName(name: string): boolean {
  return /^player \d+$/.test(nameKey(name));
}
