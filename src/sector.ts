// Per-tournament and per-box sector filtering: table range, box selection,
// alarms-only toggle, and quick text search. Stored in localStorage so an
// arbiter assigned to tables 101-140 keeps their sector across tab switches
// and restarts, and only receives alarm haptics for their own boards.

import type { Board, LiveTable } from "./api";
import type { BoxBoard } from "./box";
import { textMatches as matchesQuery } from "./fold";
import { forgetPrefix } from "./roundCache";

export interface SectorFilter {
  fromTable?: number;
  toTable?: number;
  box?: string;
  alarmsOnly?: boolean;
}

const PREFIX = "manubrium.sector.v1:";

export function sectorScopeTournament(serverBase: string, tournamentId: number): string {
  return `t:${serverBase}#${tournamentId}`;
}

export function sectorScopeBox(boxBase: string): string {
  return `box:${boxBase}`;
}

function positiveInt(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,5}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  return Number.isInteger(n) && n >= 1 ? n : undefined;
}

export function parseTableInput(raw: string): number | undefined {
  return positiveInt(raw);
}

export function loadSector(scope: string): SectorFilter {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(PREFIX + scope);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: SectorFilter = {};
    const from = positiveInt(parsed.fromTable);
    const to = positiveInt(parsed.toTable);
    if (from !== undefined) out.fromTable = from;
    if (to !== undefined) out.toTable = to;
    if (typeof parsed.box === "string" && parsed.box) out.box = parsed.box;
    if (parsed.alarmsOnly === true) out.alarmsOnly = true;
    return out;
  } catch {
    return {};
  }
}

export function saveSector(scope: string, filter: SectorFilter): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (!isSectorActive(filter)) {
      localStorage.removeItem(PREFIX + scope);
      return;
    }
    const clean: SectorFilter = {};
    if (filter.fromTable !== undefined) clean.fromTable = filter.fromTable;
    if (filter.toTable !== undefined) clean.toTable = filter.toTable;
    if (filter.box) clean.box = filter.box;
    if (filter.alarmsOnly) clean.alarmsOnly = true;
    localStorage.setItem(PREFIX + scope, JSON.stringify(clean));
  } catch {
    // Private browsing or full storage: keep filter in memory.
  }
}

export function clearSector(scope: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(PREFIX + scope);
  } catch {
    // Ignore storage errors.
  }
}

/** Every table range kept for a server's tournaments: gone with the server. */
export function forgetSectors(serverBase: string): void {
  forgetPrefix(`${PREFIX}t:${serverBase}#`);
}

export function isSectorActive(filter: SectorFilter): boolean {
  return filter.fromTable !== undefined || filter.toTable !== undefined || Boolean(filter.box) || Boolean(filter.alarmsOnly);
}

export function matchesTableRange(tableNo: number | null | undefined, filter: Pick<SectorFilter, "fromTable" | "toTable">): boolean {
  if (filter.fromTable === undefined && filter.toTable === undefined) return true;
  if (tableNo === null || tableNo === undefined || !Number.isFinite(tableNo)) return false;
  if (filter.fromTable !== undefined && tableNo < filter.fromTable) return false;
  if (filter.toTable !== undefined && tableNo > filter.toTable) return false;
  return true;
}

export function liveTableNumber(t: Pick<LiveTable, "table" | "board_no" | "pairing">): number | null {
  return t.table ?? t.board_no ?? t.pairing?.board ?? null;
}

export function boxBoardNumber(b: Pick<BoxBoard, "table" | "board_no">): number | null {
  return b.table ?? b.board_no ?? null;
}

export function roundBoardNumber(b: Pick<Board, "board" | "label">): number | null {
  if (b.board !== null && b.board !== undefined) return b.board;
  const n = Number(b.label);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

const ALARM_STATES = new Set(["out_of_sync", "clock_alarm", "no_signal", "guessed"]);

export function hasLiveMismatch(t: Pick<LiveTable, "board_result" | "pairing">): boolean {
  return Boolean(t.board_result && t.pairing?.result && t.board_result !== t.pairing.result);
}

export function hasLiveAlarm(t: Pick<LiveTable, "alarms" | "guessed_plies" | "state" | "board_result" | "pairing">): boolean {
  return t.alarms.length > 0 || t.guessed_plies.length > 0 || ALARM_STATES.has(t.state) || hasLiveMismatch(t);
}

export function hasBoxAlarm(
  b: Pick<BoxBoard, "alarms" | "alarm_detail" | "move_missing" | "pairing_flag" | "start_wrong" | "missing" | "guessed_plies" | "state" | "draw">,
): boolean {
  return (
    Boolean(b.draw) ||
    b.alarms.length > 0 ||
    Boolean(b.alarm_detail) ||
    b.move_missing ||
    Boolean(b.pairing_flag) ||
    Boolean(b.start_wrong) ||
    b.missing.some((m) => !m.ack) ||
    b.guessed_plies.length > 0 ||
    ALARM_STATES.has(b.state)
  );
}

/** Stable sort: boards with active alarms first, preserving order within each group. */
export function sortAlarmsFirst<T>(items: T[], hasAlarm: (item: T) => boolean): T[] {
  const alarming: T[] = [];
  const normal: T[] = [];
  for (const item of items) {
    if (hasAlarm(item)) alarming.push(item);
    else normal.push(item);
  }
  return [...alarming, ...normal];
}

export function filterLiveTables(tables: LiveTable[], filter: SectorFilter, query = ""): LiveTable[] {
  return tables.filter((x) => {
    if (!matchesTableRange(liveTableNumber(x), filter)) return false;
    if (filter.box && String(x.link_id) !== filter.box) return false;
    if (filter.alarmsOnly && !hasLiveAlarm(x)) return false;
    if (!matchesQuery(query, [x.table, x.board_no, x.name, x.serial, x.pairing?.label, x.pairing?.white, x.pairing?.black])) return false;
    return true;
  });
}

export function filterBoxBoards(boards: BoxBoard[], filter: SectorFilter, query = ""): BoxBoard[] {
  return boards.filter((b) => {
    if (!matchesTableRange(boxBoardNumber(b), filter)) return false;
    if (filter.alarmsOnly && !hasBoxAlarm(b)) return false;
    if (!matchesQuery(query, [b.table, b.board_no, b.name, b.serial, b.white, b.black])) return false;
    return true;
  });
}

export function filterRoundBoards(boards: Board[], filter: Pick<SectorFilter, "fromTable" | "toTable">, query = ""): Board[] {
  return boards.filter((b) => {
    if (!matchesTableRange(roundBoardNumber(b), filter)) return false;
    if (!matchesQuery(query, [b.board, b.label, b.white?.name, b.black?.name])) return false;
    return true;
  });
}
