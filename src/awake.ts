// The screen stays on while a screen that asks for it is up: the boards, the
// hall box, numbering by touch. An arbiter walking between tables is looking
// at the phone and not touching it, which is exactly what a phone takes for
// having been put down.

import { Capacitor } from "@capacitor/core";
import { useEffect } from "preact/hooks";

type WakeLock = { release(): Promise<void> };

let holders = 0;
let sentinel: WakeLock | null = null;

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
    if (on && wake) sentinel = await wake.request("screen");
    else if (!on) {
      await sentinel?.release();
      sentinel = null;
    }
  } catch {
    // A phone that will not stay awake still shows the boards.
  }
}

export function useKeepAwake(): void {
  useEffect(() => {
    holders += 1;
    void apply();
    return () => {
      holders -= 1;
      void apply();
    };
  }, []);
}
