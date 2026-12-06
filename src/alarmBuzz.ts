// A buzz when a board raises an alarm that was not there at the last look.
// Only the alarms of a game going wrong, the ones the server notifies about:
// a set-up half done is not worth a pocket.

import { useEffect, useRef } from "preact/hooks";
import { buzz } from "./haptics";
import { loadPhoneSettings } from "./phoneSettings";
import { storage } from "./platform";

export const BUZZ_ALARMS = ["illegal_move", "out_of_turn", "out_of_sync", "clock"];

/** The keys in `now` that `before` did not have. */
export function newAlarms(before: ReadonlySet<string>, now: string[]): string[] {
  return now.filter((k) => !before.has(k));
}

export function alarmKeys(boards: { key: string; alarms: string[] }[]): string[] {
  return boards.flatMap((b) => b.alarms.filter((a) => BUZZ_ALARMS.includes(a)).map((a) => `${b.key}:${a}`));
}

/**
 * `keys` is null until the first answer is in. That first answer only fills
 * the memory: opening the screen on a hall already in trouble is not news.
 */
export function useAlarmBuzz(keys: string[] | null): void {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (keys === null) return;
    const before = seen.current;
    seen.current = new Set(keys);
    if (before === null || newAlarms(before, keys).length === 0) return;
    void loadPhoneSettings(storage).then((s) => {
      if (s.buzzAlarms) buzz("alarm");
    });
  }, [keys?.join("|") ?? null]);
}
