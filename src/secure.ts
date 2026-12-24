// Secret storage for the device tokens: the iOS Keychain and the Android
// Keystore on a phone, plain Preferences in a browser, and - once - the
// move from one to the other.
//
// The tokens used to live in Capacitor Preferences (UserDefaults /
// SharedPreferences), which is backed up and readable by anything with the
// app's sandbox. The Keychain and the Keystore are not. The store exposes
// the same `KeyValue` as everything else, so `ServerList` cannot tell the
// difference; the migration happens on the first read of a key that the
// secure store does not have yet and the plain one does.
//
// Nothing here imports Capacitor: the backends are injected, so the tests
// run against fakes and `platform.ts` wires the real ones.

import type { KeyValue } from "./queue";

/** The native vault: `@aparajita/capacitor-secure-storage`'s string API. */
export interface SecureBackend {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** The previous home of the tokens, which also serves as the fallback. */
export interface PlainBackend extends KeyValue {
  remove(key: string): Promise<void>;
}

export interface SecureOptions {
  /** `null` where there is no vault (a browser): everything goes to `plain`. */
  secure: SecureBackend | null;
  plain: PlainBackend;
  /** Where to say that the vault failed and the plain store took over. */
  warn?: (message: string, error: unknown) => void;
  /**
   * Per key: how a list written while the vault could not be read goes
   * together with the one that was in it all along. Without one, the newer
   * value wins.
   */
  merge?: Record<string, (older: string, newer: string) => string>;
}

/** Beside a plain value written because the vault failed: whether it is all of it. */
const kept = (key: string) => `${key}.vault-failed`;
const WHOLE = "whole";
const PART = "part";

/**
 * A `KeyValue` that keeps its values in the vault when there is one.
 *
 * - `get` reads the vault; when the key is not there but the plain store
 *   has it, the value is copied into the vault and removed from the plain
 *   store. Each key moves exactly once.
 * - `set` writes the vault only.
 * - If the vault throws (a locked keychain, a Keystore that lost its key
 *   after a restore), the store warns once and uses the plain backend for
 *   the rest of the session. Losing the vault must not lose the tournament.
 * - What was written during such a session goes back into the vault, and out
 *   of the plain store, on the first read that finds the vault working. It
 *   carries a mark: `whole` when the vault had been read before it failed, so
 *   the value replaces the old one, removals included; `part` when it had
 *   not, so the value is only what was added since, and is merged.
 */
export function secureKeyValue(options: SecureOptions): KeyValue {
  const { plain, warn = () => {}, merge = {} } = options;
  let secure = options.secure;

  // A browser: one store, nothing to fall back from.
  if (!secure) return plain;

  // What each key holds, for as far as the vault has said so this session.
  const known = new Map<string, string | null>();

  const giveUp = (what: string, error: unknown): void => {
    if (!secure) return;
    warn(`Secure storage failed on ${what}; using preferences for this session`, error);
    secure = null;
  };

  const forget = async (key: string): Promise<void> => {
    // The value first: a mark without a value means nothing.
    await plain.remove(key);
    await plain.remove(kept(key));
  };

  const getPlain = async (key: string): Promise<string | null> => (known.has(key) ? (known.get(key) ?? null) : plain.get(key));

  const setPlain = async (key: string, value: string): Promise<void> => {
    let mark = WHOLE;
    if (known.has(key)) known.set(key, value);
    else mark = (await plain.get(kept(key))) ?? PART;
    await plain.set(kept(key), mark);
    await plain.set(key, value);
  };

  const get = async (key: string): Promise<string | null> => {
    if (!secure) return getPlain(key);

    let value: string | null;
    try {
      value = await secure.getItem(key);
    } catch (error) {
      giveUp("get", error);
      return getPlain(key);
    }
    if (known.has(key)) {
      known.set(key, value);
      return value;
    }

    // The first read of this session. In the plain store there may be a value
    // from a session without the vault, or the one an old version left.
    const mark = await plain.get(kept(key));
    if (value !== null && mark === null) {
      known.set(key, value);
      return value;
    }
    const old = await plain.get(key);
    if (old === null) {
      known.set(key, value);
      return value;
    }
    const joined = value !== null && mark === PART && merge[key] ? merge[key](value, old) : old;
    known.set(key, joined);
    try {
      await secure.setItem(key, joined);
    } catch (error) {
      giveUp("migrate", error);
      return joined;
    }
    await forget(key);
    return joined;
  };

  const set = async (key: string, value: string): Promise<void> => {
    if (secure) {
      try {
        await secure.setItem(key, value);
        // Newer than anything a session without the vault left behind.
        if (!known.has(key) && (await plain.get(kept(key))) !== null) await forget(key);
        known.set(key, value);
        return;
      } catch (error) {
        giveUp("set", error);
      }
    }
    await setPlain(key, value);
  };

  // One at a time per key: a second read must not see the vault before, and
  // the plain store after, the first one has moved the value.
  const turns = new Map<string, Promise<unknown>>();
  const inTurn = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const before: Promise<unknown> = turns.get(key) ?? Promise.resolve();
    const turn = before.then(work, work);
    turns.set(key, turn);
    return turn;
  };

  return {
    get: (key) => inTurn(key, () => get(key)),
    set: (key, value) => inTurn(key, () => set(key, value)),
  };
}

/**
 * Two JSON lists in one: everything in the newer, and from the older what
 * the newer does not name. `id` says what an entry names.
 */
export function mergeLists(id: (entry: Record<string, unknown>) => unknown): (older: string, newer: string) => string {
  return (older, newer) => {
    try {
      const [before, after] = [JSON.parse(older), JSON.parse(newer)] as [Record<string, unknown>[], Record<string, unknown>[]];
      const named = new Set(after.map(id));
      return JSON.stringify([...before.filter((entry) => !named.has(id(entry))), ...after]);
    } catch {
      return newer;
    }
  };
}
