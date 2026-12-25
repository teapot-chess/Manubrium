// Room for two columns: a tablet, or a browser window like one. A phone on
// its side is wide enough and far too low, so the height counts as well.

import { useEffect, useState } from "preact/hooks";

const WIDE = "(min-width: 760px) and (min-height: 600px)";
const query = (): MediaQueryList | null => (typeof matchMedia === "function" ? matchMedia(WIDE) : null);

export function useWide(): boolean {
  const [wide, setWide] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const q = query();
    if (!q) return;
    const changed = () => setWide(q.matches);
    changed();
    q.addEventListener?.("change", changed);
    return () => q.removeEventListener?.("change", changed);
  }, []);
  return wide;
}
