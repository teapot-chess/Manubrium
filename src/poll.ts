// Asking again every few seconds, but only while somebody is looking: the
// live boards are polled while their screen is open and the app is in the
// foreground, and not a request more. Leaving the screen stops it; putting
// the phone away pauses it; coming back asks at once.
//
// Consecutive failures back off exponentially with +/-25% jitter up to
// MAX_SECONDS so congested hall Wi-Fi is not hammered, and reset immediately
// on success, online recovery, foreground resume, or manual refresh.

import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";

export type Foreground = (onChange: (active: boolean) => void) => () => void;

/** The app's foreground state: Capacitor's App state on a phone, page visibility in a browser. */
export const watchForeground: Foreground = (onChange) => {
  if (Capacitor.isNativePlatform()) {
    const pending = App.addListener("appStateChange", ({ isActive }) => onChange(isActive));
    return () => {
      pending.then((h) => h.remove());
    };
  }
  const visible = () => onChange(document.visibilityState !== "hidden");
  document.addEventListener("visibilitychange", visible);
  return () => document.removeEventListener("visibilitychange", visible);
};

/** Shares one upstream `Foreground` subscription across multiple local consumers. */
export function fanoutForeground(upstream: Foreground): Foreground {
  const subs = new Set<(active: boolean) => void>();
  let release: (() => void) | null = null;
  return (onChange) => {
    subs.add(onChange);
    if (!release) {
      release = upstream((active) => {
        for (const cb of [...subs]) cb(active);
      });
    }
    return () => {
      subs.delete(onChange);
      if (subs.size === 0 && release) {
        release();
        release = null;
      }
    };
  };
}

export const MIN_SECONDS = 2;
export const MAX_SECONDS = 60;

export interface Poller {
  /** Ask now, and count the interval again from here (after a command, say). */
  now(): void;
  stop(): void;
}

/**
 * Delay in milliseconds before the next poll: exact `baseSeconds` when healthy,
 * exponential backoff (2x, 4x, ...) capped at MAX_SECONDS with +/-25% jitter
 * after consecutive failures.
 */
export function backoffDelayMs(baseSeconds: number, failures: number, random: () => number = Math.random): number {
  const base = clamp(baseSeconds);
  if (failures <= 0) return base * 1000;
  const backed = Math.min(MAX_SECONDS, base * Math.pow(2, failures));
  const jitter = 0.75 + 0.5 * Math.min(1, Math.max(0, random()));
  return Math.min(MAX_SECONDS * 1000, Math.max(MIN_SECONDS * 1000, Math.round(backed * 1000 * jitter)));
}

/**
 * Calls `tick` at once and then every `seconds` after each answer; `tick`
 * may return the server's `poll_seconds` to change the pace. A failed tick
 * backs off with jitter until success, online recovery, foreground resume,
 * or `now()`. Paused in the background.
 */
export function poll(
  tick: () => Promise<number | void>,
  seconds: number,
  foreground: Foreground = watchForeground,
  random: () => number = Math.random,
): Poller {
  let interval = clamp(seconds);
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active = true;
  let stopped = false;
  let inFlight = false;
  let again = false;

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!stopped && active) timer = setTimeout(run, backoffDelayMs(interval, failures, random));
  };

  async function run() {
    if (stopped || !active) return;
    if (inFlight) {
      again = true;
      return;
    }
    if (timer) clearTimeout(timer);
    timer = null;
    inFlight = true;
    try {
      const next = await tick();
      failures = 0;
      if (typeof next === "number" && Number.isFinite(next)) interval = clamp(next);
    } catch {
      failures += 1;
    } finally {
      inFlight = false;
    }
    if (again) {
      again = false;
      run();
    } else {
      schedule();
    }
  }

  const undo = foreground((isActive) => {
    if (stopped || isActive === active) return;
    active = isActive;
    if (active) {
      failures = 0;
      run();
    } else if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  });

  const onOnline = () => {
    if (stopped || !active) return;
    failures = 0;
    run();
  };
  const hasOnline = typeof window !== "undefined" && typeof window.addEventListener === "function";
  if (hasOnline) window.addEventListener("online", onOnline);

  run();

  return {
    now: () => {
      failures = 0;
      run();
    },
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      undo();
      if (hasOnline) window.removeEventListener("online", onOnline);
    },
  };
}

function clamp(n: number): number {
  return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, n || 5));
}
