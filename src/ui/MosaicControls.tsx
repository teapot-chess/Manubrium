// External-monitor & workshop Mosaic controls: column density (Auto / 4 / 6 / 8),
// optional auto-cycle pagination (Off / 10s / 20s), and Fullscreen / Hide Chrome
// kiosk mode. Shared by LiveBoardsScreen and BoxScreen.

import { useEffect, useState } from "preact/hooks";
import { t as tr } from "../i18n";
import { watchForeground, type Foreground } from "../poll";

export type MosaicCols = "auto" | 4 | 6 | 8;
export type CycleSeconds = 0 | 10 | 20;

const COL_OPTIONS: MosaicCols[] = ["auto", 4, 6, 8];
const CYCLE_OPTIONS: CycleSeconds[] = [0, 10, 20];

export function mosaicPageSize(cols: MosaicCols): number {
  if (cols === 4) return 8;
  if (cols === 6) return 12;
  if (cols === 8) return 16;
  return 12;
}

export function useMosaicPaging(
  totalItems: number,
  cols: MosaicCols,
  cycleSeconds: CycleSeconds,
  paused: boolean,
  foreground: Foreground = watchForeground,
) {
  const pageSize = mosaicPageSize(cols);
  const pages = Math.max(1, Math.ceil(totalItems / pageSize));
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage((p) => (p >= pages ? 0 : p));
  }, [pages]);

  useEffect(() => {
    if (cycleSeconds <= 0 || pages <= 1 || paused) return;
    let active = typeof document === "undefined" || document.visibilityState !== "hidden";
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) clearInterval(timer);
      if (active) timer = setInterval(() => setPage((p) => (p + 1) % pages), cycleSeconds * 1000);
    };
    start();
    const undo = foreground((isActive) => {
      active = isActive;
      if (active) start();
      else if (timer) {
        clearInterval(timer);
        timer = null;
      }
    });
    return () => {
      undo();
      if (timer) clearInterval(timer);
    };
  }, [cycleSeconds, pages, paused]);

  const paginate = cycleSeconds > 0 && pages > 1;
  const startIdx = paginate ? page * pageSize : 0;
  const endIdx = paginate ? startIdx + pageSize : totalItems;

  return { page, pages, pageSize, paginate, startIdx, endIdx, setPage };
}

export function useKioskMode() {
  const [kiosk, setKiosk] = useState(false);

  const toggle = () => {
    setKiosk((prev) => {
      const next = !prev;
      if (typeof document !== "undefined") {
        if (next) {
          void document.documentElement.requestFullscreen?.().catch(() => undefined);
        } else if (document.fullscreenElement) {
          void document.exitFullscreen?.().catch(() => undefined);
        }
      }
      return next;
    });
  };

  const exit = () => {
    setKiosk(false);
    if (typeof document !== "undefined" && document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
    }
  };

  useEffect(() => {
    if (!kiosk || typeof document === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") exit();
    };
    const onFsChange = () => {
      if (!document.fullscreenElement) setKiosk(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onFsChange);
    };
  }, [kiosk]);

  return { kiosk, toggle, exit };
}

export function MosaicControls(props: {
  idPrefix: string;
  cols: MosaicCols;
  onCols: (c: MosaicCols) => void;
  cycle: CycleSeconds;
  onCycle: (s: CycleSeconds) => void;
  page: number;
  pages: number;
  onPage: (p: number) => void;
  kiosk: boolean;
  onToggleKiosk: () => void;
}) {
  const { idPrefix, cols, cycle, page, pages } = props;
  return (
    <div class="live-mosaic-controls" id={`${idPrefix}-mosaic-controls`}>
      <div class="mosaic-group" role="group" aria-label={tr("mosaic.columns")}>
        <span class="mosaic-label">{tr("mosaic.columns")}</span>
        {COL_OPTIONS.map((c) => (
          <button
            type="button"
            key={String(c)}
            id={`${idPrefix}-cols-${c}`}
            class={`chip ${cols === c ? "active" : ""}`}
            aria-pressed={cols === c}
            onClick={() => props.onCols(c)}
          >
            {c === "auto" ? tr("mosaic.auto") : String(c)}
          </button>
        ))}
      </div>
      <div class="mosaic-group" role="group" aria-label={tr("mosaic.cycle")}>
        <span class="mosaic-label">{tr("mosaic.cycle")}</span>
        {CYCLE_OPTIONS.map((s) => (
          <button
            type="button"
            key={s}
            id={`${idPrefix}-cycle-${s}`}
            class={`chip ${cycle === s ? "active" : ""}`}
            aria-pressed={cycle === s}
            onClick={() => props.onCycle(s)}
          >
            {s === 0 ? tr("mosaic.cycle_off") : tr("mosaic.cycle_sec", { n: s })}
          </button>
        ))}
      </div>
      {cycle > 0 && pages > 1 && (
        <div class="mosaic-group" id={`${idPrefix}-pager`}>
          <button
            type="button"
            class="chip"
            id={`${idPrefix}-page-prev`}
            aria-label={tr("mosaic.prev")}
            onClick={() => props.onPage((page - 1 + pages) % pages)}
          >
            ‹
          </button>
          <span class="mosaic-page-label" id={`${idPrefix}-page-label`}>
            {tr("mosaic.page", { page: page + 1, pages })}
          </span>
          <button
            type="button"
            class="chip"
            id={`${idPrefix}-page-next`}
            aria-label={tr("mosaic.next")}
            onClick={() => props.onPage((page + 1) % pages)}
          >
            ›
          </button>
        </div>
      )}
      <button
        type="button"
        class={`chip ${props.kiosk ? "active" : ""}`}
        id={`${idPrefix}-kiosk-toggle`}
        aria-pressed={props.kiosk}
        onClick={props.onToggleKiosk}
      >
        {props.kiosk ? tr("mosaic.exit_fullscreen") : tr("mosaic.fullscreen")}
      </button>
    </div>
  );
}
