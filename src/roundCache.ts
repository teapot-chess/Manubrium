// Offline cache for the last loaded Round per (server, tournament, round).
// Switching tabs (e.g. to Standings or More) while Wi-Fi is down does not wipe
// the round or stop the arbiter from tapping boards and queuing offline results.

import type { Round } from "./api";

const PREFIX = "manubrium.round.v1:";
const MAX_ENTRIES = 16;

export interface CachedRound {
  round: Round;
  cachedAt: number;
}

export function roundCacheKey(base: string, tournamentId: number, roundNumber: number): string {
  return `${PREFIX}${base}#${tournamentId}#${roundNumber}`;
}

export function loadCachedRound(base: string, tournamentId: number, roundNumber: number): CachedRound | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(roundCacheKey(base, tournamentId, roundNumber));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedRound>;
    if (!parsed || typeof parsed !== "object" || !parsed.round || typeof parsed.round.number !== "number" || !Array.isArray(parsed.round.boards)) {
      return null;
    }
    const cachedAt = typeof parsed.cachedAt === "number" && Number.isFinite(parsed.cachedAt) ? parsed.cachedAt : 0;
    return { round: parsed.round, cachedAt };
  } catch {
    return null;
  }
}

function pruneOldest(): void {
  try {
    if (typeof localStorage === "undefined") return;
    const entries: { key: string; at: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(PREFIX)) continue;
      let at = 0;
      try {
        const parsed = JSON.parse(localStorage.getItem(key) ?? "") as { cachedAt?: number };
        if (typeof parsed?.cachedAt === "number") at = parsed.cachedAt;
      } catch {
        at = 0;
      }
      entries.push({ key, at });
    }
    if (entries.length <= MAX_ENTRIES) return;
    entries.sort((a, b) => a.at - b.at);
    for (const drop of entries.slice(0, entries.length - MAX_ENTRIES)) {
      localStorage.removeItem(drop.key);
    }
  } catch {
    // Ignore storage errors.
  }
}

export function saveCachedRound(base: string, tournamentId: number, round: Round, now: number = Date.now()): void {
  try {
    if (typeof localStorage === "undefined") return;
    const payload = JSON.stringify({ round, cachedAt: now } satisfies CachedRound);
    const key = roundCacheKey(base, tournamentId, round.number);
    try {
      localStorage.setItem(key, payload);
    } catch {
      pruneOldest();
      localStorage.setItem(key, payload);
    }
    pruneOldest();
  } catch {
    // Private browsing or quota exhausted: continue without cache.
  }
}

/** Removes everything in localStorage whose key starts with `prefix`. */
export function forgetPrefix(prefix: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Storage that cannot be read holds nothing to forget.
  }
}

/** Every round kept for a server: names and results go with the server they came from. */
export function forgetRounds(base: string): void {
  forgetPrefix(`${PREFIX}${base}#`);
}
