// What this phone remembers about itself, apart from the theme, the
// language and the lock (each in its own module): small switches in
// Preferences, read where they are needed.

import type { KeyValue } from "./queue";

export const PHONE_KEY = "manubrium.phone.v1";

export interface PhoneSettings {
  /** A local notification when a round's default time is reached. */
  remindDefaultTime: boolean;
  /** The Android build asks GitHub once a day for a newer apk (src/update.ts). On unless switched off. */
  checkUpdates: boolean;
  /** A buzz when a board raises an alarm while its screen is up. On unless switched off. */
  buzzAlarms: boolean;
  /** After a result, open the next board without one. Off unless switched on, in the result sheet itself. */
  nextBoard: boolean;
}

export const PHONE_DEFAULTS: PhoneSettings = { remindDefaultTime: false, checkUpdates: true, buzzAlarms: true, nextBoard: false };

export async function loadPhoneSettings(store: KeyValue): Promise<PhoneSettings> {
  try {
    const raw = await store.get(PHONE_KEY);
    const v = raw ? (JSON.parse(raw) as Partial<PhoneSettings>) : {};
    return { remindDefaultTime: v.remindDefaultTime === true, checkUpdates: v.checkUpdates !== false, buzzAlarms: v.buzzAlarms !== false, nextBoard: v.nextBoard === true };
  } catch {
    return PHONE_DEFAULTS;
  }
}

export async function savePhoneSettings(store: KeyValue, settings: PhoneSettings): Promise<void> {
  await store.set(PHONE_KEY, JSON.stringify(settings));
}
