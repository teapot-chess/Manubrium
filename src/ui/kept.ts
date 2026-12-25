// What a tournament's tabs remember while the tournament is open: the round
// on screen, a filter, a half-typed search. A tab that is left is taken off
// the page, and without this it came back as if nobody had ever been there.
// It lives in memory only and goes when the tournament is closed.

import { useState } from "preact/hooks";

export type Kept = Map<string, unknown>;

/** `useState` that finds its last value back in `kept`. Without `kept` it is plain `useState`. */
export function useKept<T>(kept: Kept | undefined, key: string, initial: () => T) {
  const pair = useState<T>(() => (kept?.has(key) ? (kept.get(key) as T) : initial()));
  kept?.set(key, pair[0]);
  return pair;
}
