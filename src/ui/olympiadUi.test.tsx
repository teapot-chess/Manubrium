// @vitest-environment happy-dom
//
// UI tests for RoundScreen offline round cache, sector filter, hidden-tab timer
// pausing, and TournamentView board_alarm push deep-linking.

import { cleanup, fireEvent, render, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OfflineError, type Board, type Client, type LiveBoards, type Round, type Tournament } from "../api";
import { goBack, resetBack } from "../back";
import { saveLanguage } from "../i18n";
import type { Foreground } from "../poll";
import { Outbox } from "../queue";
import { CommandBook } from "../relay";
import type { SavedServer } from "../servers";
import type { Ctx } from "./App";
import { RoundScreen } from "./RoundScreen";
import { TournamentView } from "./TournamentView";

vi.mock("../platform", () => ({
  native: false,
  platform: "web",
  storage: { get: async () => null, set: async () => undefined },
  secureStorage: { get: async () => null, set: async () => undefined },
  onResume: () => () => undefined,
  onPause: () => () => undefined,
  awayOnPurpose: () => false,
  takePhoto: vi.fn(async () => null),
  shareText: vi.fn(async () => "shared"),
  scanQr: vi.fn(async () => null),
  remindAt: vi.fn(async () => false),
  cancelReminder: vi.fn(async () => undefined),
  deviceUnlockAvailable: async () => false,
  deviceUnlock: async () => false,
  selfUpdating: false,
  appVersion: async () => null,
}));

const server: SavedServer = {
  base: "https://pairings.example",
  token: "mnb_t",
  label: "pairings.example",
  user: { email: "arbiter@example.org", name: null },
  info: { name: "OpenPairings", version: "1", api: 1, desktop: false },
  deviceId: 1,
  addedAt: "2026-10-21T00:00:00Z",
};

function board(id: number, n: number, white: string, black: string): Board {
  return {
    id,
    board: n,
    label: String(n),
    white: { id: id * 10 + 1, name: white, title: null, rating: 2000, score: 0 },
    black: { id: id * 10 + 2, name: black, title: null, rating: 2000, score: 0 },
    bye: false,
    result: "",
    clearable: false,
  };
}

const round1: Round = {
  number: 1,
  latest: true,
  publish_level: 1,
  boards: [board(101, 1, "Alpha", "Beta"), board(102, 15, "Gamma", "Delta")],
  byes: [],
  results: ["1-0", "1/2-1/2", "0-1"],
};

const tObj: Tournament = {
  id: 7,
  name: "Olympiad Hall",
  role: "owner",
  status: "running",
  rounds_count: 11,
  paired_rounds: 1,
  can: ["results", "incidents", "pair", "publish", "players", "standings", "settings"],
  read_only: false,
  archived: false,
  handed_off: false,
  pairing_system: "swiss",
  team: false,
  rounds: [{ number: 1, publish_level: 1, missing_results: 2 }],
  next_round: null,
  settings: {},
};

function makeForeground() {
  let cb: ((active: boolean) => void) | null = null;
  const f: Foreground = (fn) => {
    cb = fn;
    return () => {
      cb = null;
    };
  };
  return { f, set: (active: boolean) => cb?.(active) };
}

const el = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`${selector} not rendered`);
    return found as HTMLElement;
  });

beforeEach(async () => {
  localStorage.clear();
  await saveLanguage({ get: async () => null, set: async () => undefined }, "en");
});

afterEach(() => {
  cleanup();
  resetBack();
  vi.useRealTimers();
});

describe("RoundScreen offline cache, sector filter, and hidden-tab pause", () => {
  it("restores the cached round when switching back offline and filters by table range and search", async () => {
    let isOnline = true;
    const roundFn = vi.fn(async () => {
      if (!isOnline) throw new OfflineError();
      return round1;
    });
    const api = {
      round: roundFn,
      sync: vi.fn(async () => []),
      pushStatus: vi.fn(async () => ({ available: false, platforms: { apns: false, fcm: false }, events: [], registration: null })),
      team: vi.fn(async () => ({ others: [], heartbeat_seconds: 60 })),
      notes: vi.fn(async () => []),
    } as unknown as Client;
    const ctx: Ctx = {
      server,
      api,
      outbox: new Outbox({ get: async () => null, set: async () => undefined }),
      commands: new CommandBook({ get: async () => null, set: async () => undefined }),
      bump: () => undefined,
    };

    // First mount loads round 1 online and writes it to localStorage.
    const first = render(<RoundScreen ctx={ctx} t={tObj} reloadTournament={async () => undefined} />);
    await el("#board-101");
    await el("#board-102");
    first.unmount();

    // Second mount (e.g. tab switch back to Round) while offline restores cached round 1.
    isOnline = false;
    render(<RoundScreen ctx={ctx} t={tObj} reloadTournament={async () => undefined} />);
    await el("#board-101");
    await el("#board-102");
    expect(document.body.textContent).toContain("Showing saved round");

    // Sector table range filter keeps only board 15.
    fireEvent.click(await el("#round-find"));
    fireEvent.input(await el("#round-from"), { target: { value: "10" } });
    await waitFor(() => expect(document.querySelector("#board-101")).toBeNull());
    expect(document.querySelector("#board-102")).not.toBeNull();

    // Clear and search by player name.
    fireEvent.click(await el("#round-clear"));
    await el("#board-101");
    fireEvent.input(await el("#round-search"), { target: { value: "Alpha" } });
    await waitFor(() => expect(document.querySelector("#board-102")).toBeNull());
    expect(document.querySelector("#board-101")).not.toBeNull();
  });

  it("pauses the 20s background refresh timer while hidden and refreshes on resume", async () => {
    vi.useFakeTimers();
    const roundFn = vi.fn(async () => round1);
    const reloadTournament = vi.fn(async () => undefined);
    const api = {
      round: roundFn,
      sync: vi.fn(async () => []),
      pushStatus: vi.fn(async () => ({ available: false, platforms: { apns: false, fcm: false }, events: [], registration: null })),
      team: vi.fn(async () => ({ others: [], heartbeat_seconds: 60 })),
      notes: vi.fn(async () => []),
    } as unknown as Client;
    const ctx: Ctx = {
      server,
      api,
      outbox: new Outbox({ get: async () => null, set: async () => undefined }),
      commands: new CommandBook({ get: async () => null, set: async () => undefined }),
      bump: () => undefined,
    };
    const fg = makeForeground();
    render(<RoundScreen ctx={ctx} t={tObj} reloadTournament={reloadTournament} foreground={fg.f} />);
    await vi.advanceTimersByTimeAsync(50);
    const initialCalls = roundFn.mock.calls.length;

    // Go hidden: advancing 60s should not fire any interval refreshes.
    fg.set(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(roundFn.mock.calls.length).toBe(initialCalls);

    // Resume: refreshes immediately.
    fg.set(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(roundFn.mock.calls.length).toBeGreaterThan(initialCalls);
  });
});

describe("TournamentView board_alarm push deep-link", () => {
  it("opens LiveBoardsScreen directly focused on the board named in initialLiveBoard", async () => {
    const liveData: LiveBoards = {
      poll_seconds: 5,
      round: 1,
      boxes: [{ link_id: 4, name: "Hall A", version: "0.35.0", last_seen_at: new Date().toISOString(), online: true, tables_at: new Date().toISOString() }],
      tables: [
        {
          link_id: 4,
          board: 14,
          name: "Board 14",
          table: 14,
          serial: "014",
          connected: true,
          last_seen: new Date().toISOString(),
          stale: false,
          state: "clock_alarm",
          flipped: false,
          alarms: ["clock"],
          alarm_detail: "Clock alarm",
          draft: null,
          guessed_plies: [],
          fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
          last_move: "e2e4",
          white_ms: 100_000,
          black_ms: 100_000,
          running: "black",
          clock_at: new Date().toISOString(),
          round: 1,
          board_no: 14,
          game: "g14",
          pairing: { id: 14, round: 1, board: 14, label: "14", white: "White 14", black: "Black 14", result: null },
          board_result: null,
          plies: 1,
        },
      ],
      commands: [],
    };

    const api = {
      tournament: vi.fn(async () => tObj),
      round: vi.fn(async () => round1),
      liveBoards: vi.fn(async () => liveData),
      liveGame: vi.fn(async () => ({
        game: "g14",
        status: "live",
        result: null,
        moves: ["e4"],
        move_clocks: [100_000],
        white_ms: 100_000,
        black_ms: 100_000,
        running: "black",
        start_fen: null,
        reconstructed: 0,
        guessed: 0,
        reported_at: null,
      })),
      sync: vi.fn(async () => []),
      pushStatus: vi.fn(async () => ({ available: false, platforms: { apns: false, fcm: false }, events: [], registration: null })),
      team: vi.fn(async () => ({ others: [], heartbeat_seconds: 60 })),
      notes: vi.fn(async () => []),
    } as unknown as Client;

    const ctx: Ctx = {
      server,
      api,
      outbox: new Outbox({ get: async () => null, set: async () => undefined }),
      commands: new CommandBook({ get: async () => null, set: async () => undefined }),
      bump: () => undefined,
    };

    const onClear = vi.fn();
    render(
      <TournamentView
        ctx={ctx}
        line={{ id: 7, name: "Olympiad Hall", role: "owner", status: "running", start_date: null, end_date: null, city: null, rounds_count: 11, paired_rounds: 1 }}
        initialLiveBoard={{ board: 14, linkId: 4 }}
        onClearLiveBoard={onClear}
        onBack={() => undefined}
        foreground={makeForeground().f}
      />,
    );

    await el("#live-sheet");
    expect(document.querySelector("#live-sheet")!.textContent).toContain("White 14");
  });
});

describe("the tabs", () => {
  // Whether a tournament has boards is remembered while the app runs, so each test has its own.
  let id = 70;
  const line = () => ({ id: ++id, name: "Olympiad Hall", role: "owner" as const, status: "running" as const, start_date: null, end_date: null, city: null, rounds_count: 11, paired_rounds: 1 });
  const box = { link_id: 4, name: "Hall A", version: "0.35.0", last_seen_at: null, online: true, tables_at: null };
  const open = (boxes: unknown[]) => {
    const api = {
      tournament: vi.fn(async () => tObj),
      round: vi.fn(async () => round1),
      liveBoards: vi.fn(async () => ({ poll_seconds: 5, round: 1, boxes, tables: [], commands: [] })),
      players: vi.fn(async () => []),
      incidents: vi.fn(async () => []),
      boardLinks: vi.fn(async () => []),
      hall: vi.fn(async () => ({ apps: [], devices: [], round: 1, countdown: null })),
      sync: vi.fn(async () => []),
      pushStatus: vi.fn(async () => ({ available: false, platforms: { apns: false, fcm: false }, events: [], registration: null })),
      team: vi.fn(async () => ({ others: [], heartbeat_seconds: 60 })),
      notes: vi.fn(async () => []),
    } as unknown as Client;
    const ctx: Ctx = {
      server,
      api,
      outbox: new Outbox({ get: async () => null, set: async () => undefined }),
      commands: new CommandBook({ get: async () => null, set: async () => undefined }),
      bump: () => undefined,
    };
    render(<TournamentView ctx={ctx} line={line()} onBack={() => undefined} foreground={makeForeground().f} />);
    return api;
  };

  it("has no Boards tab without a hall box, and the way in stays under More", async () => {
    const api = open([]);
    await waitFor(() => expect(api.liveBoards).toHaveBeenCalled());
    await el("#board-101");
    expect(document.querySelector("#tab-boards")).toBeNull();
    fireEvent.click(await el("#tab-more"));
    await el("#open-live-boards");
  });

  it("has one once a box reports, with the back button still leaving the tournament", async () => {
    open([box]);
    fireEvent.click(await el("#tab-boards"));
    await el("#live-boards.in-tab");
    // A tab is not a screen on top of one: nothing to go back through.
    expect(goBack()).toBe(false);
    fireEvent.click(await el("#tab-more"));
    await el("#fold-boards");
    expect(document.querySelector("#open-live-boards")).toBeNull();
  });

  it("remembers the filter and the search of a tab that was left", async () => {
    open([]);
    fireEvent.click(await el("#round-find"));
    fireEvent.input(await el("#round-search"), { target: { value: "alpha" } });
    await waitFor(() => expect(document.querySelector("#board-102")).toBeNull());
    fireEvent.click(await el("#tab-players"));
    await el(".players");
    fireEvent.click(await el("#tab-round"));
    expect(((await el("#round-search")) as HTMLInputElement).value).toBe("alpha");
    expect(document.querySelector("#board-101")).not.toBeNull();
    expect(document.querySelector("#board-102")).toBeNull();
  });
});
