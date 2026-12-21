// A buzz when a board raises an alarm that was not there at the last look.
// Only the alarms of a game going wrong, the ones the server notifies about:
// a set-up half done is not worth a pocket.
//
// Per-(board, alarm) 5-minute cooldown prevents a flapping sensor from buzzing
// endlessly across polls; manual "Snooze 5m" per board persists across polls
// and screen visits in localStorage.

import { useEffect, useRef } from "preact/hooks";
import { buzz } from "./haptics";
import { loadPhoneSettings } from "./phoneSettings";
import { storage } from "./platform";

export const BUZZ_ALARMS = ["illegal_move", "out_of_turn", "out_of_sync", "clock"];

/** Minimum time before the same (board, alarm) pair may buzz again. */
export const COOLDOWN_MS = 5 * 60_000;
/** Manual snooze duration for a board's alarms. */
export const SNOOZE_MS = 5 * 60_000;
export const ALARM_SNOOZE_KEY = "manubrium.alarm_snooze.v1";

/** The keys in `now` that `before` did not have. */
export function newAlarms(before: ReadonlySet<string>, now: string[]): string[] {
  return now.filter((k) => !before.has(k));
}

export function alarmKeys(boards: { key: string; alarms: string[] }[]): string[] {
  return boards.flatMap((b) => b.alarms.filter((a) => BUZZ_ALARMS.includes(a)).map((a) => `${b.key}:${a}`));
}

/** Extract the board key prefix from a `<boardKey>:<alarm>` key. */
export function boardKeyOfAlarm(alarmKey: string): string {
  const idx = alarmKey.lastIndexOf(":");
  return idx >= 0 ? alarmKey.slice(0, idx) : alarmKey;
}

/** Reads unexpired board/alarm snoozes from localStorage. */
export function loadSnoozes(now: number = Date.now()): Map<string, number> {
  const out = new Map<string, number>();
  try {
    if (typeof localStorage === "undefined") return out;
    const raw = localStorage.getItem(ALARM_SNOOZE_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return out;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v) && v > now) out.set(k, v);
    }
  } catch {
    // Ignore storage errors.
  }
  return out;
}

function saveSnoozes(map: Map<string, number>, now: number = Date.now()): void {
  try {
    if (typeof localStorage === "undefined") return;
    const obj: Record<string, number> = {};
    for (const [k, v] of map) if (v > now) obj[k] = v;
    if (Object.keys(obj).length === 0) localStorage.removeItem(ALARM_SNOOZE_KEY);
    else localStorage.setItem(ALARM_SNOOZE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage errors.
  }
}

export function snoozeBoard(boardKey: string, durationMs: number = SNOOZE_MS, now: number = Date.now()): number {
  const until = now + durationMs;
  const map = loadSnoozes(now);
  map.set(boardKey, until);
  saveSnoozes(map, now);
  return until;
}

export function clearSnooze(boardKey: string, now: number = Date.now()): void {
  const map = loadSnoozes(now);
  map.delete(boardKey);
  saveSnoozes(map, now);
}

export function snoozedUntil(boardKey: string, now: number = Date.now()): number | null {
  const until = loadSnoozes(now).get(boardKey);
  return until !== undefined && until > now ? until : null;
}

export function isBoardSnoozed(boardKey: string, now: number = Date.now()): boolean {
  return snoozedUntil(boardKey, now) !== null;
}

/**
 * Returns the newly raised alarm keys that are neither in per-(board, alarm)
 * cooldown nor manually snoozed.
 */
export function filterBuzzable(
  before: ReadonlySet<string>,
  nowKeys: string[],
  lastBuzzed: ReadonlyMap<string, number>,
  snoozes: ReadonlyMap<string, number>,
  now: number = Date.now(),
  cooldownMs: number = COOLDOWN_MS,
): string[] {
  return newAlarms(before, nowKeys).filter((key) => {
    const prev = lastBuzzed.get(key);
    if (prev !== undefined && now - prev < cooldownMs) return false;
    const directSnooze = snoozes.get(key);
    if (directSnooze !== undefined && directSnooze > now) return false;
    const boardSnooze = snoozes.get(boardKeyOfAlarm(key));
    if (boardSnooze !== undefined && boardSnooze > now) return false;
    return true;
  });
}

/**
 * `keys` is null until the first answer is in. That first answer only fills
 * the memory: opening the screen on a hall already in trouble is not news.
 */
export function useAlarmBuzz(keys: string[] | null): void {
  const seen = useRef<Set<string> | null>(null);
  const lastBuzzed = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (keys === null) return;
    const before = seen.current;
    seen.current = new Set(keys);
    if (before === null) return;
    const now = Date.now();
    const toBuzz = filterBuzzable(before, keys, lastBuzzed.current, loadSnoozes(now), now);
    if (toBuzz.length === 0) return;
    for (const k of toBuzz) lastBuzzed.current.set(k, now);
    void loadPhoneSettings(storage).then((s) => {
      if (s.buzzAlarms) buzz("alarm");
    });
  }, [keys?.join("|") ?? null]);
}
