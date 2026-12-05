// @vitest-environment happy-dom
//
// The hall box on the phone, against a fake box: getting in, numbering by
// touch, a board's tools, and what an older box gets.

import { cleanup, fireEvent, render, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOX_KEY, type BoxBoard, type BoxState } from "../box";
import type { Tournament } from "../api";
import { resetBack } from "../back";
import { saveLanguage } from "../i18n";
import type { Foreground } from "../poll";
import type { Ctx } from "./App";
import { BoxScreen } from "./BoxScreen";
import { fastHolds, hold, slowHolds } from "./holdTestkit";

const vault = vi.hoisted(() => new Map<string, string>());

vi.mock("../platform", () => ({
  native: false,
  platform: "web",
  secureStorage: { get: async (k: string) => vault.get(k) ?? null, set: async (k: string, v: string) => void vault.set(k, v) },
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

const signedIn = () => vault.set(BOX_KEY, JSON.stringify({ base: BASE, name: "Hall box", token: "tok" }));
const open = () => render(<BoxScreen onClose={() => undefined} foreground={still} />);

beforeEach(async () => {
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

  it("forgets a token the box no longer accepts", async () => {
    signedIn();
    fakeBox({ "GET /state": () => [401, { error: "unauthorized" }] });
    open();
    await el("#box-address");
    expect(vault.get(BOX_KEY)).toBe("");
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
});
