// @vitest-environment happy-dom
//
// The hall box on the phone, against a fake box: getting in, numbering by
// touch, a board's tools, and what an older box gets.

import { cleanup, fireEvent, render, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOX_KEY, type BoxBoard, type BoxState } from "../box";
import type { Tournament } from "../api";
import { goBack, resetBack } from "../back";
import { saveLanguage } from "../i18n";
import type { Foreground } from "../poll";
import type { Ctx } from "./App";
import { BoxScreen } from "./BoxScreen";
import { fastHolds, hold, slowHolds } from "./holdTestkit";

const vault = vi.hoisted(() => new Map<string, string>());

vi.mock("../platform", () => ({
  native: false,
  platform: "web",
  vaultOnly: { get: async (k: string) => vault.get(k) ?? null, set: async (k: string, v: string) => void vault.set(k, v) },
  secureStorage: { get: async () => null, set: async () => undefined },
  storage: { get: async () => null, set: async () => undefined },
  scanQr: vi.fn(async () => null),
  shareText: vi.fn(async () => "shared"),
  onResume: () => () => undefined,
  onPause: () => () => undefined,
  awayOnPurpose: () => false,
}));

const BASE = "http://192.168.1.20:4040";
const still: Foreground = () => () => undefined;

function board(extra: Partial<BoxBoard> = {}): BoxBoard {
  return {
    id: 3, name: "Window", table: 1, serial: "06310", driver: "dgt_serial", enabled: true, tournament: 17,
    linked: true, round: 2, board_no: 4, connected: true, state: "live", flipped: false,
    fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", last_move: null,
    white_ms: 60000, black_ms: 60000, running: "black", alarms: [], alarm_detail: null, guessed_plies: [],
    draft: null, game_status: "running", game_no: 1, result: null, official: null, suggestion: null,
    paused: false, pairing_flag: null, move_missing: false, missing: [], start_wrong: null, no_clock: false,
    white: "White One", black: "Black One", notes: [], ...extra,
  };
}

function hall(extra: Partial<BoxState> = {}): BoxState {
  return {
    boards: [board()],
    tournaments: [
      {
        id: 17, name: "Open", linked: true, round: 2, remote_round: 2, no_clock: false,
        pairings: [{ board: 4, label: null, white: "White One", black: "Black One", result: null, board_id: 3 }],
        changes: [], checks: [],
      },
    ],
    walk: null,
    last_touch: null,
    may: { change: true, add_boards: true },
    ...extra,
  };
}

/** A box: `answers` by "METHOD path", the rest says ok. Records what was sent. */
function fakeBox(answers: Record<string, () => [number, unknown]> = {}, state: () => BoxState = hall) {
  const sent: [string, unknown][] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const key = `${init.method} ${url.replace(`${BASE}/api/phone/v1`, "")}`;
    if (init.method !== "GET") sent.push([key, JSON.parse(String(init.body))]);
    const given =
      answers[key]?.() ??
      (key === "GET "
        ? [200, { api: 1, app: "alnasl", name: "Hall box", version: "0.33.0", sign_in: "pin" }]
        : key === "POST /session"
          ? [201, { token: "tok" }]
          : key === "GET /ports"
            ? [200, { serial: true, ports: [] }]
          : key === "GET /state"
            ? [200, state()]
            : key === "GET /boards/3"
              ? [200, { ...board(), plies: [{ san: "e4", flags: [] }, { san: "e5", flags: [] }], start_fen: null, games: [] }]
              : [200, { ok: true }]);
    return new Response(JSON.stringify(given[1]), { status: given[0] });
  });
  return { sent };
}

const el = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`${selector} not rendered`);
    return found as HTMLElement;
  });

const saved = (base = BASE, label = "Hall box", token: string | null = "tok") => ({ base, label, boxName: "Hall box", token });
const signedIn = (...boxes: ReturnType<typeof saved>[]) => vault.set(BOX_KEY, JSON.stringify({ boxes: boxes.length ? boxes : [saved()], last: null }));
const open = () => render(<BoxScreen onClose={() => undefined} foreground={still} />);

beforeEach(async () => {
  localStorage.clear();
  vault.clear();
  fastHolds();
  await saveLanguage({ get: async () => null, set: async () => undefined }, "en");
});

afterEach(() => {
  slowHolds();
  cleanup();
  resetBack();
  vi.unstubAllGlobals();
});

describe("getting in", () => {
  it("asks the PIN after the address and keeps the token, not the PIN", async () => {
    const box = fakeBox();
    open();
    fireEvent.input(await el("#box-address"), { target: { value: "192.168.1.20" } });
    fireEvent.submit(document.querySelector("#box-address-form")!);
    fireEvent.input(await el("#box-pin"), { target: { value: "1234" } });
    fireEvent.submit(document.querySelector("#box-pin-form")!);
    await el("#box-board-3");
    expect(box.sent[0]).toEqual(["POST /session", { pin: "1234" }]);
    expect(vault.get(BOX_KEY)).toContain("tok");
    expect(vault.get(BOX_KEY)).not.toContain("1234");
  });

  it("signs in with the code of an account's QR without asking", async () => {
    const box = fakeBox({ "GET ": () => [200, { api: 1, app: "alnasl", name: "Hall box", version: "1", sign_in: "code" }] });
    render(<BoxScreen onClose={() => undefined} foreground={still} initial={`${BASE}/log-in/qr/one-time`} />);
    await el("#box-board-3");
    expect(box.sent[0]).toEqual(["POST /session", { code: "one-time" }]);
  });

  it("offers an older box's own web page", async () => {
    fakeBox({ "GET ": () => [404, { errors: { detail: "Not Found" } }] });
    render(<BoxScreen onClose={() => undefined} foreground={still} initial={`${BASE}/`} />);
    expect((await el("#box-open-web")).getAttribute("href")).toBe(`${BASE}/`);
  });

  it("keeps the box and drops the token when the box no longer accepts it", async () => {
    signedIn();
    fakeBox({ "GET /state": () => [401, { error: "unauthorized" }] });
    open();
    await el("#box-pin");
    expect(vault.get(BOX_KEY)).toContain(BASE);
    expect(vault.get(BOX_KEY)).not.toContain('"tok"');
  });
});

describe("saved boxes", () => {
  const two = () => signedIn(saved(), saved("http://192.168.1.30:4040", "Annex", "tok2"));

  it("lists several and opens one without asking the PIN", async () => {
    two();
    const box = fakeBox();
    open();
    expect((await el("#box-list")).textContent).toContain("Annex");
    fireEvent.click(await el("#box-open-0"));
    await el("#box-board-3");
    expect(document.querySelector("#box-pin")).toBeNull();
    expect(box.sent).toEqual([]);
  });

  it("does not hand the token to something else on the same address", async () => {
    two();
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked.push(JSON.stringify(init.headers));
      return new Response(JSON.stringify({ api: 1, app: "alnasl", name: "Somebody else's", version: "1", sign_in: "pin" }), { status: 200 });
    });
    open();
    fireEvent.click(await el("#box-open-0"));
    await el("#box-pin");
    expect(asked.join()).not.toContain("tok");
  });

  it("renames one, and forgets one with its secret", async () => {
    two();
    fakeBox();
    open();
    fireEvent.click(await el("#box-edit-1"));
    fireEvent.input(await el("#box-label"), { target: { value: "Cellar" } });
    fireEvent.submit(document.querySelector("#box-label-form")!);
    await waitFor(() => expect(document.querySelector("#box-list")!.textContent).toContain("Cellar"));
    fireEvent.click(await el("#box-forget-1"));
    expect(vault.get(BOX_KEY)).toContain("tok2");
    fireEvent.click(await el("#box-forget-yes"));
    await waitFor(() => expect(vault.get(BOX_KEY)).not.toContain("tok2"));
    expect(vault.get(BOX_KEY)).toContain(BASE);
  });
});

describe("the hall", () => {
  it("starts numbering by touch", async () => {
    signedIn();
    const box = fakeBox();
    open();
    fireEvent.click(await el("#box-walk-open"));
    fireEvent.input(await el("#box-walk-first"), { target: { value: "7" } });
    fireEvent.click(document.querySelector("#box-walk-start")!);
    await waitFor(() => expect(box.sent).toContainEqual(["POST /hall/walk", { do: "start", first: 7 }]));
  });

  it("makes a code for the tournament on screen and hands it to the box", async () => {
    signedIn();
    const box = fakeBox({ "POST /hall/add_code": () => [200, { ok: true, tournaments: ["Open"] }] });
    const createBoardLink = vi.fn(async () => ({ link: {}, code: "oplt_once" }));
    const ctx = { api: { createBoardLink } } as unknown as Ctx;
    const t = { id: 7, name: "Hall Open", can: ["settings"], read_only: false } as unknown as Tournament;
    render(<BoxScreen onClose={() => undefined} foreground={still} tournament={{ ctx, t }} />);
    fireEvent.click(await el("#box-tools"));
    fireEvent.click(await el("#box-link-tournament"));
    await waitFor(() => expect(box.sent).toContainEqual(["POST /hall/add_code", { code: "oplt_once" }]));
    expect(createBoardLink).toHaveBeenCalledWith(7, "Hall box");
  });

  it("shows the next number of a run, and lights the touched board", async () => {
    signedIn();
    fakeBox({}, () =>
      hall({ walk: { next: 8, first: 7, total: 2, skipped: [], done: [{ board_id: 3, table: 7, name: "Window", serial: null }] }, last_touch: { board_id: 3, ms_ago: 100 } }),
    );
    open();
    expect((await el("#box-walk-next")).textContent).toBe("8");
    expect(document.querySelector(".row.box-touched #box-board-3")).not.toBeNull();
  });

  it("only shows, to a sign-in that may not change", async () => {
    signedIn();
    fakeBox({}, () => hall({ may: { change: false, add_boards: false } }));
    open();
    fireEvent.click(await el("#box-board-3"));
    await el("#box-moves");
    for (const id of ["#box-walk-open", "#box-tools", "#box-flip", "#box-t-17-next"]) expect(document.querySelector(id)).toBeNull();
  });

  it("ends a game at a move after asking, and puts the moves back", async () => {
    signedIn();
    const box = fakeBox({ "POST /boards/3/end_here": () => [200, { ok: true, removed: 1, undo: "u1" }] });
    open();
    fireEvent.click(await el("#box-board-3"));
    fireEvent.click(await el('#box-moves [data-ply="1"]'));
    fireEvent.click(await el("#box-end-here"));
    expect(box.sent).toEqual([]);
    fireEvent.click(await el("#box-board-confirm-yes"));
    fireEvent.click(await el("#box-put-back"));
    await waitFor(() => expect(box.sent).toContainEqual(["POST /boards/3/put_back", { game_no: 1, undo: "u1" }]));
    expect(box.sent[0]).toEqual(["POST /boards/3/end_here", { game_no: 1, keep: 1 }]);
  });

  it("asks before taking a pairing another board has", async () => {
    signedIn();
    let first = true;
    const box = fakeBox({
      "POST /boards/3/link": () => {
        if (!first) return [200, { ok: true }];
        first = false;
        return [409, { error: "occupied", by: "Door" }];
      },
    });
    open();
    fireEvent.click(await el("#box-board-3"));
    fireEvent.click(await el("#box-link"));
    fireEvent.click(await el("#box-link-4"));
    fireEvent.click(await el("#box-move-board-yes"));
    await waitFor(() => expect(box.sent).toHaveLength(2));
    expect(box.sent[1]).toEqual(["POST /boards/3/link", { board_no: 4, round: 2, move: true }]);
  });

  it("enters a result only when held", async () => {
    signedIn();
    const box = fakeBox();
    open();
    fireEvent.click(await el("#box-board-3"));
    await hold(await el("#box-result-1_0"));
    await waitFor(() => expect(box.sent).toContainEqual(["POST /boards/3/result", { game_no: 1, result: "1-0" }]));
  });

  it("opens known.last automatically on startup when multiple boxes are saved", async () => {
    const second = saved("http://192.168.1.30:4040", "Annex", "tok2");
    vault.set(BOX_KEY, JSON.stringify({ boxes: [saved(), second], last: BASE }));
    fakeBox();
    open();
    await el("#box-board-3");
    expect(document.querySelector("#box-list")).toBeNull();
  });

  // An illegal move changes what the board reads and not the game, so the box is
  // not asked for the moves again: the sensors kept showing the board before it.
  it("shows the sensors as they are now, and marks an illegal move on the game too", async () => {
    let now = board({ raw_fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", diff_squares: [] });
    signedIn();
    fakeBox({ "GET /boards/3": () => [200, { ...board({ raw_fen: now.raw_fen, diff_squares: [] }), plies: [{ san: "e4", flags: [] }], start_fen: null, games: [] }] }, () =>
      hall({ boards: [now] }),
    );
    open();
    fireEvent.click(await el("#box-board-3"));
    await el("#box-moves");
    const marked = () => [...document.querySelectorAll("#box-sheet .mini-board .sq.diff")].map((s) => s.getAttribute("data-square")).sort();
    expect(marked()).toEqual([]);

    const illegal = "rnbqkb1r/pppppppp/8/4n3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    now = { ...now, state: "out_of_sync", alarms: ["illegal_move"], alarm_detail: "Illegal move from g8 to e5", raw_fen: illegal, diff_squares: ["g8", "e5"] };
    await waitFor(() => expect(marked()).toEqual(["e5", "g8"]), { timeout: 5000 });
    expect(document.querySelector("#box-sheet .mini-board use[data-on=g8]")).not.toBeNull();
    fireEvent.click(await el("#box-view-sensors"));
    expect(document.querySelector("#box-sheet .mini-board use[data-on=g8]")).toBeNull();
    expect(document.querySelector("#box-sheet .mini-board use[data-on=e5]")).not.toBeNull();
  }, 10_000);

  it("says a repetition as the box does, with the moves it is counted from", async () => {
    const draw = {
      over: true,
      title: "The same position five times",
      text: "The same position 5 times, White to move: after the start, 2...Ng8.",
      checks: ["En passant: not possible in any of them.", "You decide."],
      plies: [0, 4],
    };
    const b = board({ draw, notes: [`${draw.title}. ${draw.text}`, "e4 seems dead"] });
    signedIn();
    const plies = ["Nf3", "Nf6", "Ng1", "Ng8"].map((san) => ({ san, flags: [] }));
    fakeBox({ "GET /boards/3": () => [200, { ...b, plies, start_fen: null, games: [] }] }, () => hall({ boards: [b] }));
    open();
    const row = await el("#box-board-3");
    expect(row.querySelector(".live-chip.alarm")!.textContent).toBe(draw.title);
    fireEvent.click(row);
    const card = await el("#box-draw");
    expect(card.textContent).toContain("White to move");
    expect(card.textContent).toContain("En passant: not possible");
    // Once, not in the notes as well: those are for an app that has no card.
    expect((await el("#box-notes")).textContent).toBe("e4 seems dead");
    await el("#box-moves");
    const same = [...document.querySelectorAll("#box-moves .same")].map((x) => x.textContent);
    expect(same).toEqual(["Ng82×"]);
  });

  it("filters boards with SectorBar, toggles Mosaic view, surfaces clock_check & last_seen, searches link/swap pickers, and toggles Sensors/Game raw_fen", async () => {
    const rawFen = "rnbqkbnr/pppppppp/8/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 1";
    const b1 = board({
      id: 3,
      table: 1,
      name: "Window",
      clock_check: "reversed",
      last_seen: new Date().toISOString(),
      raw_fen: rawFen,
      diff_squares: ["d2", "d4"],
      white: "Alice",
      black: "Bob",
    });
    const b2 = board({
      id: 4,
      table: 20,
      name: "Door",
      clock_check: "ok",
      alarms: ["illegal_move"],
      alarm_detail: "Illegal move",
      white: "Carol",
      black: "Dave",
    });
    signedIn();
    fakeBox(
      {
        "GET /boards/3": () => [
          200,
          { ...b1, plies: [{ san: "e4", flags: [] }], start_fen: null, games: [] },
        ],
      },
      () =>
        hall({
          boards: [b1, b2],
          tournaments: [
            {
              id: 17,
              name: "Open",
              linked: true,
              round: 2,
              remote_round: 2,
              no_clock: false,
              pairings: [
                { board: 4, label: "4", white: "Alice", black: "Bob", result: null, board_id: 3 },
                { board: 5, label: "5", white: "Carol", black: "Dave", result: null, board_id: 4 },
              ],
              changes: [],
              checks: [],
            },
          ],
        }),
    );

    open();
    const row1 = await el("#box-board-3");
    expect(row1.textContent).toContain("clock: reversed");
    expect(row1.textContent).toContain("seen just now");
    expect((await el("#box-board-4")).textContent).toContain("clock ok");

    // Alarms pinned first: board 4 before board 3.
    const order = [...document.querySelectorAll("#box-boards > li > button")].map((x) => x.id);
    expect(order[0]).toBe("box-board-4");

    // SectorBar table range filter.
    fireEvent.input(await el("#box-from"), { target: { value: "10" } });
    await waitFor(() => expect(document.querySelector("#box-board-3")).toBeNull());
    expect(document.querySelector("#box-board-4")).not.toBeNull();
    fireEvent.click(await el("#box-clear"));
    await el("#box-board-3");

    // Mosaic view toggle & column controls.
    fireEvent.click(await el("#box-mosaic-toggle"));
    await el("#box-mosaic-3");
    fireEvent.click(await el("#box-cols-4"));
    expect(document.querySelector("#box-mosaic")!.className).toContain("cols-4");

    // Open board 3 sheet: verify Sensors (raw) / Game (certain) toggle & diff highlights.
    fireEvent.click(await el("#box-mosaic-3"));
    await el("#box-sensor-toggle");
    expect((await el("#box-view-sensors")).textContent).toContain("2");
    fireEvent.click(await el("#box-view-sensors"));
    const diffMsg = await el("#box-sensors-diff");
    expect(diffMsg.textContent).toContain("2 squares differ");
    const diffs = [...document.querySelectorAll("#box-sheet .mini-board .sq.diff")].map((s) => s.getAttribute("data-square")).sort();
    expect(diffs).toEqual(["d2", "d4"]);

    // LinkPanel search filters pairings.
    fireEvent.click(await el("#box-link"));
    await el("#box-link-4");
    fireEvent.input(await el("#box-link-search"), { target: { value: "Dave" } });
    await waitFor(() => expect(document.querySelector("#box-link-4")).toBeNull());
    expect(document.querySelector("#box-link-5")).not.toBeNull();
    goBack();

    // Close board sheet and check ToolsSheet swap search.
    goBack();
    fireEvent.click(await el("#box-tools"));
    fireEvent.input(await el("#box-swap-search"), { target: { value: "Door" } });
    const opts = [...document.querySelectorAll("#box-swap-a option")].map((o) => o.textContent);
    expect(opts).toContain("Table 20 · Door");
    expect(opts).not.toContain("Table 1 · Window");
  });
});
