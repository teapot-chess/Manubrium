// The screen stays on while a screen that asks for it is up: the boards, the
// hall box, numbering by touch. An arbiter walking between tables is looking
// at the phone and not touching it, which is exactly what a phone takes for
// having been put down.
//
// In browsers, WakeLock is automatically released whenever the tab loses
// visibility; we re-acquire it on visibilitychange when visible again.

import { Capacitor } from "@capacitor/core";
import { useEffect } from "preact/hooks";

type WakeLock = { release(): Promise<void>; addEventListener?: (event: string, cb: () => void) => void };

let holders = 0;
let sentinel: WakeLock | null = null;
let listening = false;

function onVisibility(): void {
  if (typeof document !== "undefined" && document.visibilityState === "visible" && holders > 0 && !sentinel) {
    void apply();
  }
}

function syncVisibilityListener(): void {
  if (typeof document === "undefined" || Capacitor.isNativePlatform()) return;
  if (holders > 0 && !listening) {
    document.addEventListener("visibilitychange", onVisibility);
    listening = true;
  } else if (holders <= 0 && listening) {
    document.removeEventListener("visibilitychange", onVisibility);
    listening = false;
  }
}

async function apply(): Promise<void> {
  const on = holders > 0;
  try {
    if (Capacitor.isNativePlatform()) {
      const { KeepAwake } = await import("@capacitor-community/keep-awake");
      if (holders > 0) await KeepAwake.keepAwake();
      else await KeepAwake.allowSleep();
      return;
    }
    const wake = (navigator as Navigator & { wakeLock?: { request(kind: "screen"): Promise<WakeLock> } }).wakeLock;
    if (on && wake) {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const acquired = await wake.request("screen");
      if (holders <= 0) {
        await acquired.release().catch(() => undefined);
        return;
      }
      sentinel = acquired;
      acquired.addEventListener?.("release", () => {
        if (sentinel === acquired) sentinel = null;
      });
    } else if (!on) {
      const current = sentinel;
      sentinel = null;
      await current?.release();
    }
  } catch {
    // A phone that will not stay awake still shows the boards.
  }
}

export function useKeepAwake(): void {
  useEffect(() => {
    holders += 1;
    syncVisibilityListener();
    void apply();
    return () => {
      holders = Math.max(0, holders - 1);
      syncVisibilityListener();
      void apply();
    };
  }, []);
}
