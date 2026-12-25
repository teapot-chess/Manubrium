import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { ApiError, OfflineError } from "../api";
import { RelayedWrite } from "../relay";
import { pushBack } from "../back";
import { shareText } from "../platform";
import { t } from "../i18n";

// The nine-square mark (brand/manubrium-mark.svg), inline: the handle - one
// filled column down an empty board - in currentColor, the centre square in
// the mark's own accent. Sized by CSS (.mark, .mark.big).
const OUTLINED = [
  [2.6, 2.6],
  [16.6, 2.6],
  [2.6, 9.6],
  [16.6, 9.6],
  [2.6, 16.6],
  [16.6, 16.6],
];

export function Mark(props: { big?: boolean }) {
  return (
    <svg class={props.big ? "mark big" : "mark"} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {OUTLINED.map(([x, y]) => (
        <rect key={`${x},${y}`} x={x} y={y} width="4.8" height="4.8" fill="none" stroke="currentColor" stroke-width="1.2" />
      ))}
      <rect x="9" y="2" width="6" height="6" fill="currentColor" />
      <rect class="mark-centre" x="9" y="9" width="6" height="6" />
      <rect x="9" y="16" width="6" height="6" fill="currentColor" />
    </svg>
  );
}

export function TopBar(props: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  right?: ComponentChildren;
}) {
  return (
    <header class="topbar">
      {props.onBack ? (
        <button type="button" class="icon-btn" onClick={props.onBack} aria-label={props.backLabel ?? t("common.back")}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
      ) : (
        <Mark />
      )}
      <div class="topbar-text">
        <h1>{props.title}</h1>
        {props.subtitle && <p>{props.subtitle}</p>}
      </div>
      <div class="topbar-right">{props.right}</div>
    </header>
  );
}

// Sentences that came out of describeError but are news, not failures: a
// write a relayed tournament passed to its laptop. Every screen shows its
// errors in an error notice; this keeps that one from looking like a fault.
const news = new Set<string>();

/** A sentence for the person holding the phone, whatever went wrong. */
export function describeError(error: unknown): string {
  if (error instanceof OfflineError) return t("common.no_connection");
  if (error instanceof RelayedWrite) {
    if (error.command.state !== "refused") news.add(error.message);
    return error.message;
  }
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return t("common.something_went_wrong");
}

export function Notice(props: { kind?: "error" | "info" | "ok"; children: ComponentChildren; onClose?: () => void }) {
  const kind = props.kind === "error" && typeof props.children === "string" && news.has(props.children) ? "info" : (props.kind ?? "info");
  return (
    <div class={`notice ${kind}`} role={kind === "error" ? "alert" : "status"}>
      <span>{props.children}</span>
      {props.onClose && (
        <button type="button" class="notice-close" onClick={props.onClose} aria-label={t("common.dismiss")}>
          ×
        </button>
      )}
    </div>
  );
}

/**
 * A bottom sheet. It takes the focus when it opens and hands it back when
 * it closes, and the back button or Escape closes it. `sticky` sheets close
 * only by their own buttons: for what a stray tap on the backdrop must not
 * throw away, like a code shown once. A `dirty` sheet (a half-written
 * incident, an edited player) asks before it lets go of what was typed:
 * a tap beside it or the back button gets "Throw away?", and "Keep it"
 * returns to the form with everything still in it.
 */
export function Sheet(props: { title: string; onClose: () => void; sticky?: boolean; dirty?: boolean; children: ComponentChildren }) {
  const box = useRef<HTMLElement>(null);
  const close = useRef(props.onClose);
  close.current = props.onClose;
  const dirty = useRef(!!props.dirty);
  dirty.current = !!props.dirty;
  const [asking, setAsking] = useState(false);
  const askingNow = useRef(false);
  askingNow.current = asking;
  const sticky = !!props.sticky;

  // A stray close: straight out when nothing is typed, a question when something is.
  const dismiss = () => {
    if (dirty.current) setAsking(true);
    else close.current();
  };
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus({ preventScroll: true });
    const undo = pushBack(() => {
      if (sticky) return;
      // Back while being asked is "keep it": the question is not a second sheet to leave.
      if (askingNow.current) setAsking(false);
      else dismissRef.current();
    });
    return () => {
      undo();
      // Back where it was, without scrolling the list to it: a list that
      // moved under a closing sheet was half of "the screen jumps".
      if (before && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [sticky]);

  return (
    <div class="sheet-backdrop" onClick={(e) => !sticky && e.target === e.currentTarget && dismiss()}>
      <section class="sheet" role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1} ref={box}>
        <div class="sheet-grip" aria-hidden="true" />
        <h2>{props.title}</h2>
        {asking && (
          <div class="confirm" id="discard-draft" role="alertdialog" aria-label={t("common.discard_title")}>
            <p>
              <strong>{t("common.discard_title")}</strong> {t("common.discard_text")}
            </p>
            <button type="button" class="btn danger block" id="discard-draft-yes" onClick={() => close.current()}>
              {t("common.discard_yes")}
            </button>
            <button type="button" class="btn block" id="discard-draft-keep" onClick={() => setAsking(false)}>
              {t("common.keep")}
            </button>
          </div>
        )}
        <div hidden={asking}>{props.children}</div>
      </section>
    </div>
  );
}

/** A sheet's content beside the list instead of over it, where there is room (src/wide.ts). The list stays usable. */
export function Pane(props: { title: string; onClose: () => void; children: ComponentChildren }) {
  const close = useRef(props.onClose);
  close.current = props.onClose;
  useEffect(() => pushBack(() => close.current()), []);
  return (
    <section class="pane" aria-label={props.title}>
      <header class="pane-head">
        <h2 aria-live="polite">{props.title}</h2>
        <button type="button" class="notice-close" id="pane-close" onClick={props.onClose} aria-label={t("common.dismiss")}>
          ×
        </button>
      </header>
      {props.children}
    </section>
  );
}

export function Empty(props: { children: ComponentChildren }) {
  return <p class="empty">{props.children}</p>;
}

/** The way out of a failed load: the same request again. */
export function TryAgain(props: { onClick: () => void; id?: string }) {
  return (
    <button type="button" class="btn block" id={props.id} onClick={props.onClick}>
      {t("common.try_again")}
    </button>
  );
}

export function Loading() {
  return <div class="loading" aria-busy="true" aria-label={t("common.loading")} />;
}

/** "1/2-1/2" is how the server spells it; a phone can afford the glyph. */
export function resultLabel(code: string): string {
  return code.replace(/1\/2/g, "½");
}

/**
 * A Share button: the phone's share sheet, or in a browser the Web Share
 * API or the clipboard. `text` is built when tapped, so it is never stale.
 */
export function ShareButton(props: { id: string; title: string; text: () => string | null; label?: string }) {
  const [said, setSaid] = useState<string | null>(null);
  async function go() {
    const text = props.text();
    if (!text) return;
    const outcome = await shareText(props.title, text);
    setSaid(outcome === "copied" ? t("common.copied") : outcome === "failed" ? t("common.could_not_share") : null);
    if (outcome === "copied" || outcome === "failed") setTimeout(() => setSaid(null), 2500);
  }
  return (
    <button type="button" class="chip share" id={props.id} onClick={go} aria-live="polite">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
      </svg>
      {said ?? props.label ?? t("common.share")}
    </button>
  );
}
