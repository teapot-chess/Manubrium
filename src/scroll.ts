// Puts a list back where it was left. The list is often not there yet (it is
// being read from the server), so this waits a moment for the page to be long
// enough, and lets go the instant somebody scrolls for themselves.

const PATIENCE_MS = 2000;

export function restoreScroll(y: number): () => void {
  if (typeof window === "undefined" || Math.abs(window.scrollY - y) < 1) return () => undefined;
  const until = Date.now() + PATIENCE_MS;
  let frame = 0;
  const own = ["touchstart", "wheel", "keydown"];
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const name of own) window.removeEventListener(name, stop);
  };
  const tick = () => {
    const room = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo(0, Math.min(y, Math.max(room, 0)));
    if (room >= y || Date.now() > until) stop();
    else frame = requestAnimationFrame(tick);
  };
  for (const name of own) window.addEventListener(name, stop, { passive: true });
  tick();
  return stop;
}
