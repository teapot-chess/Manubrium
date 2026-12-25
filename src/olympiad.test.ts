// @vitest-environment happy-dom
//
// Unit tests for Olympiad-readiness modules: sector filtering, offline round
// cache, alarm buzz cooldown & snooze, board_alarm push deep-links, live game
// PGN formatting, and cloud API request timeout.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALARM_SNOOZE_KEY,
  COOLDOWN_MS,
  SNOOZE_MS,
  alarmKeys,
  clearSnooze,
  filterBuzzable,
  isBoardSnoozed,
  loadSnoozes,
  snoozeBoard,
  snoozedUntil,
} from "./alarmBuzz";
import { CLOUD_TIMEOUT_MS, OfflineError, client, type Board, type FetchLike, type LiveTable, type Round } from "./api";
import type { BoxBoard } from "./box";
import { saveLanguage } from "./i18n";
import { liveGamePgn } from "./pgn";
import { tapTarget } from "./push";
import { textMatches } from "./fold";
import { loadCachedRound, roundCacheKey, saveCachedRound } from "./roundCache";
import {
  clearSector,
  filterBoxBoards,
  filterLiveTables,
  filterRoundBoards,
  hasBoxAlarm,
  hasLiveAlarm,
  hasLiveMismatch,
  isSectorActive,
  loadSector,
  matchesTableRange,
  parseTableInput,
  saveSector,
  sectorScopeBox,
  sectorScopeTournament,
  sortAlarmsFirst,
} from "./sector";
import type { SavedServer } from "./servers";

const START = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

function liveTable(extra: Partial<LiveTable> = {}): LiveTable {
  return {
    link_id: 4,
    board: 1,
    name: "Board 1",
    table: 1,
    serial: "001",
    connected: true,
    last_seen: new Date().toISOString(),
    stale: false,
    state: "live",
    flipped: false,
    alarms: [],
    alarm_detail: null,
    draft: null,
    guessed_plies: [],
    fen: START,
    last_move: "e2e4",
    white_ms: 300_000,
    black_ms: 300_000,
    running: "black",
    clock_at: new Date().toISOString(),
    round: 3,
    board_no: 1,
    game: "g1",
    pairing: { id: 1, round: 3, board: 1, label: "1", white: "Alice", black: "Bob", result: null },
    board_result: null,
    plies: 1,
    ...extra,
  };
}

function boxBoard(extra: Partial<BoxBoard> = {}): BoxBoard {
  return {
    id: 1,
    name: "Board 1",
    table: 1,
    serial: "001",
    driver: "dgt_serial",
    enabled: true,
    tournament: 1,
    linked: true,
    round: 1,
    board_no: 1,
    connected: true,
    state: "live",
    flipped: false,
    fen: START,
    last_move: null,
    white_ms: 60_000,
    black_ms: 60_000,
    running: "black",
    alarms: [],
    alarm_detail: null,
    guessed_plies: [],
    draft: null,
    game_status: "running",
    game_no: 1,
    result: null,
    official: null,
    suggestion: null,
    paused: false,
    pairing_flag: null,
    move_missing: false,
    missing: [],
    start_wrong: null,
    no_clock: false,
    white: "Alice",
    black: "Bob",
    notes: [],
    ...extra,
  };
}

function roundBoard(n: number, white: string, black: string): Board {
  return {
    id: n,
    board: n,
    label: String(n),
    white: { id: n * 10 + 1, name: white, title: null, rating: 2000, score: 0 },
    black: { id: n * 10 + 2, name: black, title: null, rating: 2000, score: 0 },
    bye: false,
    result: "",
    clearable: false,
  };
}

beforeEach(async () => {
  localStorage.clear();
  await saveLanguage({ get: async () => null, set: async () => undefined }, "en");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("sector filtering and persistence", () => {
  it("parses table numbers and persists per-scope filters in localStorage", () => {
    expect(parseTableInput("42")).toBe(42);
    expect(parseTableInput(" 101 ")).toBe(101);
    expect(parseTableInput("0")).toBeUndefined();
    expect(parseTableInput("-5")).toBeUndefined();
    expect(parseTableInput("abc")).toBeUndefined();

    const scope = sectorScopeTournament("https://p.example", 7);
    expect(loadSector(scope)).toEqual({});
    expect(isSectorActive({})).toBe(false);

    saveSector(scope, { fromTable: 101, toTable: 140, box: "4", alarmsOnly: true });
    expect(loadSector(scope)).toEqual({ fromTable: 101, toTable: 140, box: "4", alarmsOnly: true });
    expect(loadSector(sectorScopeBox("http://192.168.1.20:4040"))).toEqual({});

    clearSector(scope);
    expect(loadSector(scope)).toEqual({});
  });

  it("filters live tables by table range, box, alarms, and search query", () => {
    const tables = [
      liveTable({ link_id: 4, board: 1, table: 10, pairing: { id: 1, round: 3, board: 10, label: "10", white: "Carlsen", black: "Caruana", result: null } }),
      liveTable({ link_id: 4, board: 2, table: 25, alarms: ["illegal_move"], pairing: { id: 2, round: 3, board: 25, label: "25", white: "Ding", black: "Gukesh", result: null } }),
      liveTable({ link_id: 5, board: 3, table: 30, board_result: "1-0", pairing: { id: 3, round: 3, board: 30, label: "30", white: "Pragg", black: "Keymer", result: "0-1" } }),
    ];

    expect(matchesTableRange(25, { fromTable: 20, toTable: 30 })).toBe(true);
    expect(matchesTableRange(10, { fromTable: 20, toTable: 30 })).toBe(false);
    expect(matchesTableRange(null, { fromTable: 1 })).toBe(false);

    expect(filterLiveTables(tables, { fromTable: 20, toTable: 30 }).map((x) => x.board)).toEqual([2, 3]);
    expect(filterLiveTables(tables, { box: "5" }).map((x) => x.board)).toEqual([3]);
    expect(filterLiveTables(tables, { alarmsOnly: true }).map((x) => x.board)).toEqual([2, 3]);
    expect(filterLiveTables(tables, {}, "gukesh").map((x) => x.board)).toEqual([2]);

    expect(hasLiveMismatch(tables[2])).toBe(true);
    expect(hasLiveAlarm(tables[0])).toBe(false);
    expect(hasLiveAlarm(tables[1])).toBe(true);
    expect(hasLiveAlarm(tables[2])).toBe(true);
    expect(sortAlarmsFirst(tables, hasLiveAlarm).map((x) => x.board)).toEqual([2, 3, 1]);
  });

  it("filters box boards and round boards accurately", () => {
    const boards = [
      boxBoard({ id: 1, table: 5, white: "Anna", black: "Bert" }),
      boxBoard({ id: 2, table: 12, move_missing: true, white: "Chris", black: "Dana" }),
      boxBoard({ id: 3, table: 20, missing: [{ square: "e4", text: "missing", ack: false }], white: "Eva", black: "Frank" }),
    ];
    expect(filterBoxBoards(boards, { fromTable: 10, toTable: 20 }).map((b) => b.id)).toEqual([2, 3]);
    expect(filterBoxBoards(boards, { alarmsOnly: true }).map((b) => b.id)).toEqual([2, 3]);
    expect(filterBoxBoards(boards, {}, "dana").map((b) => b.id)).toEqual([2]);
    expect(hasBoxAlarm(boards[0])).toBe(false);
    expect(hasBoxAlarm(boards[2])).toBe(true);

    const rBoards = [roundBoard(1, "Alpha", "Beta"), roundBoard(15, "Gamma", "Delta"), roundBoard(30, "Epsilon", "Zeta")];
    expect(filterRoundBoards(rBoards, { fromTable: 10, toTable: 20 }).map((b) => b.id)).toEqual([15]);
    expect(filterRoundBoards(rBoards, {}, "zeta").map((b) => b.id)).toEqual([30]);
  });

  it("finds a name typed without its accents, its comma or its order", () => {
    const name = ["Lefèvre, Mathis"];
    for (const q of ["lefevre", "LEFÈVRE", "mathis lefevre", "lefèvre mat", " "]) expect(textMatches(q, name), q).toBe(true);
    expect(textMatches("lefevre arthur", name)).toBe(false);
    // Letters that are no plain letter with a mark on it, and an accent sent as two characters.
    expect(textMatches("soren", ["Sørensen"])).toBe(true);
    expect(textMatches("lukasz", ["Łukasz"])).toBe(true);
    expect(textMatches("lefevre", ["Lefe\u0300vre"])).toBe(true);
    expect(textMatches("12", [12, null, undefined])).toBe(true);
  });
});

describe("offline round cache", () => {
  const mkRound = (n: number): Round => ({
    number: n,
    latest: true,
    publish_level: 1,
    boards: [roundBoard(1, `W${n}`, `B${n}`)],
    byes: [],
    results: ["1-0", "1/2-1/2", "0-1"],
  });

  it("saves and restores rounds per (server, tournament, round)", () => {
    const r = mkRound(3);
    saveCachedRound("https://p.example", 7, r, 1_700_000_000_000);
    const loaded = loadCachedRound("https://p.example", 7, 3);
    expect(loaded).toEqual({ round: r, cachedAt: 1_700_000_000_000 });
    expect(loadCachedRound("https://p.example", 7, 4)).toBeNull();
  });

  it("prunes oldest entries beyond the 16-entry cap and ignores corrupt values", () => {
    for (let i = 1; i <= 18; i++) {
      saveCachedRound("https://p.example", 1, mkRound(i), 1_000 * i);
    }
    expect(loadCachedRound("https://p.example", 1, 1)).toBeNull();
    expect(loadCachedRound("https://p.example", 1, 2)).toBeNull();
    expect(loadCachedRound("https://p.example", 1, 3)?.round.number).toBe(3);
    expect(loadCachedRound("https://p.example", 1, 18)?.round.number).toBe(18);

    localStorage.setItem(roundCacheKey("https://p.example", 9, 1), "{not json");
    expect(loadCachedRound("https://p.example", 9, 1)).toBeNull();
  });
});

describe("alarm buzz cooldown, snooze, and sector scoping", () => {
  it("enforces per-(board, alarm) cooldown and persistent board snooze", () => {
    const t0 = 1_700_000_000_000;
    const lastBuzzed = new Map<string, number>();

    // First appearance buzzes.
    expect(filterBuzzable(new Set(), ["4:12:clock"], lastBuzzed, new Map(), t0)).toEqual(["4:12:clock"]);
    lastBuzzed.set("4:12:clock", t0);

    // Flapping off then back on within 5m cooldown does not buzz again.
    expect(filterBuzzable(new Set(), ["4:12:clock"], lastBuzzed, new Map(), t0 + COOLDOWN_MS - 1_000)).toEqual([]);
    // After cooldown expires it may buzz again.
    expect(filterBuzzable(new Set(), ["4:12:clock"], lastBuzzed, new Map(), t0 + COOLDOWN_MS)).toEqual(["4:12:clock"]);

    // Manual snooze suppresses every alarm for that board until expiry.
    const until = snoozeBoard("4:12", SNOOZE_MS, t0);
    expect(until).toBe(t0 + SNOOZE_MS);
    expect(isBoardSnoozed("4:12", t0 + 1_000)).toBe(true);
    expect(snoozedUntil("4:12", t0 + 1_000)).toBe(until);
    expect(filterBuzzable(new Set(), ["4:12:illegal_move", "4:13:clock"], new Map(), loadSnoozes(t0 + 1_000), t0 + 1_000)).toEqual(["4:13:clock"]);

    // Once expired, snooze no longer suppresses.
    expect(isBoardSnoozed("4:12", until + 1)).toBe(false);
    expect(filterBuzzable(new Set(), ["4:12:illegal_move"], new Map(), loadSnoozes(until + 1), until + 1)).toEqual(["4:12:illegal_move"]);

    // Explicit clear removes the snooze from storage.
    snoozeBoard("4:12", SNOOZE_MS, t0);
    clearSnooze("4:12", t0);
    expect(localStorage.getItem(ALARM_SNOOZE_KEY)).toBeNull();
  });

  it("scopes buzzable alarm keys when fed sector-filtered boards", () => {
    const tables = [
      liveTable({ link_id: 4, board: 1, table: 5, alarms: ["clock"] }),
      liveTable({ link_id: 4, board: 2, table: 25, alarms: ["illegal_move"] }),
    ];
    const inSector = filterLiveTables(tables, { fromTable: 20, toTable: 30 });
    expect(alarmKeys(inSector.map((x) => ({ key: `${x.link_id}:${x.board}`, alarms: x.alarms })))).toEqual(["4:2:illegal_move"]);
  });
});

describe("push board_alarm deep-link parsing", () => {
  const servers: SavedServer[] = [
    {
      base: "https://pairings.example",
      token: "t",
      label: "pairings.example",
      user: { email: "a@example.org", name: null },
      info: { name: "OpenPairings", version: "1", api: 1, desktop: false },
      deviceId: 1,
      addedAt: "2026-10-21T00:00:00Z",
    },
  ];

  it("extracts liveBoard target for board_alarm notifications with a board number", () => {
    expect(tapTarget({ tag: "https://pairings.example", tournament: "7", kind: "board_alarm", board: "14", link_id: "4", round: "3" }, servers)).toEqual({
      base: "https://pairings.example",
      tournament: 7,
      liveBoard: { board: 14, linkId: 4, round: 3 },
    });
    expect(tapTarget({ tag: "https://pairings.example", tournament: 7, kind: "round_paired" }, servers)).toEqual({
      base: "https://pairings.example",
      tournament: 7,
    });
    expect(tapTarget({ tag: "https://pairings.example", tournament: 7, kind: "board_alarm", board: "0" }, servers)).toEqual({
      base: "https://pairings.example",
      tournament: 7,
    });
  });
});

describe("liveGamePgn", () => {
  it("formats PGN for a LiveBoards table and game", () => {
    const pgn = liveGamePgn(
      liveTable({ round: 4, board_no: 2, board_result: "1-0", pairing: { id: 1, round: 4, board: 2, label: "2", white: "White A", black: "Black B", result: null } }),
      { result: "1-0", moves: ["e4", "c5", "Nf3"], start_fen: null },
      "Olympiad Open",
    );
    expect(pgn).toContain('[Event "Olympiad Open"]');
    expect(pgn).toContain('[Round "4"]');
    expect(pgn).toContain('[Board "2"]');
    expect(pgn).toContain('[White "White A"]');
    expect(pgn).toContain('[Black "Black B"]');
    expect(pgn).toContain('[Result "1-0"]');
    expect(pgn).toContain("1. e4 c5 2. Nf3 1-0");
  });
});

describe("cloud API timeout", () => {
  it("aborts a stalled cloud request after CLOUD_TIMEOUT_MS and throws OfflineError", async () => {
    vi.useFakeTimers();
    let aborted = false;
    const hungFetch: FetchLike = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
    const api = client("https://p.example", "tok", hungFetch);
    const pending = api.tournaments().catch((e) => e);
    await vi.advanceTimersByTimeAsync(CLOUD_TIMEOUT_MS + 10);
    const err = await pending;
    expect(aborted).toBe(true);
    expect(err).toBeInstanceOf(OfflineError);
  });
});
