// @vitest-environment happy-dom
//
// The round view's new work - a Lite phone's result to confirm or reject,
// hand edits with the desk's questions, the pool, finishing the edits - and
// the More tab's settings and incident photos, each against a fake API.

import { CommandBook } from "../relay";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { ApiError, OfflineError, type Board, type Client, type Player, type Round, type SearchHit, type Tournament } from "../api";
import { Outbox, type KeyValue } from "../queue";
import type { SavedServer } from "../servers";
import type { Ctx } from "./App";
import { incidentKind, MoreScreen, settingValue } from "./MoreScreen";
import { goBack, pushBack, resetBack } from "../back";
import { Sheet } from "./common";
import { TournamentView } from "./TournamentView";
import { Tournaments } from "./Tournaments";
import { NewTournament } from "./NewTournament";
import { PlayersScreen } from "./PlayersScreen";
import { RoundScreen } from "./RoundScreen";
import { currentRound } from "../currentRound";
import { StandingsScreen } from "./StandingsScreen";
import { changes, initial, SettingsEditor } from "./SettingsEditor";
import { fastHolds, hold, slowHolds } from "./holdTestkit";

const phone = vi.hoisted(() => {
  const kv = () => {
    const data = new Map<string, string>();
    return { data, get: async (k: string) => data.get(k) ?? null, set: async (k: string, v: string) => void data.set(k, v) };
  };
  return { storage: kv(), vault: kv(), scanned: null as string | null, reminders: [] as { id: number; at: Date }[], active: null as null | ((on: boolean) => void) };
});

vi.mock("../platform", () => ({
  native: true,
  platform: "web",
  storage: phone.storage,
  secureStorage: phone.vault,
  onResume: () => () => undefined,
  onPause: () => () => undefined,
  onActiveChange: (h: (on: boolean) => void) => {
    phone.active = h;
    return () => {
      phone.active = null;
    };
  },
  awayOnPurpose: () => false,
  takePhoto: vi.fn(async () => "/9j/PHOTO"),
  shareText: vi.fn(async () => "shared"),
  scanQr: vi.fn(async () => phone.scanned),
  remindAt: vi.fn(async (id: number, at: Date) => {
    phone.reminders.push({ id, at });
    return true;
  }),
  cancelReminder: vi.fn(async () => undefined),
  deviceUnlockAvailable: async () => false,
  deviceUnlock: async () => false,
  selfUpdating: false,
  appVersion: async () => null,
}));

class Memory implements KeyValue {
  data = new Map<string, string>();
  async get(key: string) {
    return this.data.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.data.set(key, value);
  }
}

const server: SavedServer = {
  base: "https://pairings.example",
  token: "mnb_t",
  label: "pairings.example",
  user: { email: "arbiter@example.org", name: null },
  info: { name: "OpenPairings", version: "1", api: 1, desktop: false },
  deviceId: 1,
  addedAt: "2026-10-21T00:00:00Z",
};

const p = (id: number, name: string) => ({ id, name, title: null, rating: 2000, score: 0 });

function board(id: number, n: number, extra: Partial<Board> = {}): Board {
  return {
    id,
    board: n,
    label: String(n),
    white: p(id * 10 + 1, `White ${n}`),
    black: p(id * 10 + 2, `Black ${n}`),
    bye: false,
    vacant: false,
    empty: false,
    result: "",
    clearable: false,
    phone: null,
    ...extra,
  };
}

function round(boards: Board[], extra: Partial<Round> = {}): Round {
  return {
    number: 1,
    latest: true,
    publish_level: 1,
    boards,
    byes: [],
    pool: [],
    hand_edits: { open: false, pibe: null },
    results: ["1-0", "1/2-1/2", "0-1", "+-", "-+"],
    ...extra,
  };
}

function tournament(role: "owner" | "arbiter", settings: Record<string, unknown> = {}): Tournament {
  return {
    id: 7,
    name: "Hall Open",
    role,
    status: "running",
    rounds_count: 5,
    paired_rounds: 1,
    can: role === "owner" ? ["results", "incidents", "pair", "publish", "players", "standings", "settings"] : ["results", "incidents"],
    read_only: false,
    archived: false,
    handed_off: false,
    pairing_system: "swiss",
    team: false,
    rounds: [{ number: 1, publish_level: 1, missing_results: 2 }],
    next_round: null,
    settings,
  };
}

/** To another round, through the list behind the round's name. */
async function goTo(n: number) {
  fireEvent.click(await el("#round-pick"));
  fireEvent.click(await el(`#round-go-${n}`));
}

type FakeApi = { [K in keyof Client]: Mock };

function fakeApi(r: Round): FakeApi {
  return {
    round: vi.fn(async () => r),
    sync: vi.fn(async (_id: number, entries: { cid: string }[]) =>
      entries.map((e) => ({ cid: e.cid, status: "saved", reason: null, message: "" })),
    ),
    confirmResult: vi.fn(async () => undefined),
    rejectResult: vi.fn(async () => undefined),
    edit: vi.fn(async () => r),
    finishEdits: vi.fn(async () => ({ pibe: null, round: r })),
    discardEdits: vi.fn(async () => r),
    updateSettings: vi.fn(async () => ({})),
    attachPhoto: vi.fn(async () => ({})),
    photo: vi.fn(async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" })),
    incidents: vi.fn(async () => []),
    players: vi.fn(async () => []),
    updatePlayer: vi.fn(async () => ({})),
    createPlayer: vi.fn(async () => ({})),
    setByes: vi.fn(async () => null),
    tournamentOptions: vi.fn(async () => ({
      systems: [
        { id: "swiss_dutch", label: "Swiss (Dutch)" },
        { id: "round_robin", label: "Round robin" },
      ],
      player_sources: [
        { id: "fide", label: "FIDE" },
        { id: "bel", label: "Belgian" },
      ],
      defaults: { federation: "BEL", rounds_count: 7, time_control: "90+30", rated: true },
    })),
    searchPlayers: vi.fn(async () => []),
    addPlayerFrom: vi.fn(async () => ({})),
    boardLinks: vi.fn(async () => []),
    hall: vi.fn(async () => ({ apps: ["polis", "nunki"], devices: [{ app: "polis", id: 4, name: "Printer desk", room: "Hall A", online: true, last_seen_at: "2026-11-08T13:05:10Z" }, { app: "nunki", id: 2, name: "Announcer PC", room: "", online: false, last_seen_at: null }], round: 3, countdown: null })),
    hallPrint: vi.fn(async () => ({ sent_to: 1, round: 3 })),
    hallCountdown: vi.fn(async () => ({ sent_to: 1, round: 3, countdown: { round: 3, seconds_left: 300 } })),
    hallCancelCountdown: vi.fn(async () => ({ sent_to: 1, round: 3, countdown: null })),
    hallAnnounce: vi.fn(async () => ({ sent_to: 1 })),
    createBoardLink: vi.fn(async () => ({ link: { id: 3, kind: "relay", label: "Top boards", reach: null, created_at: "", last_seen_at: null }, code: "alnasl_ONCE" })),
    revokeBoardLink: vi.fn(async () => undefined),
    createTournament: vi.fn(async () => ({ id: 9, name: "Hall Open" })),
    standings: vi.fn(async () => ({ tiebreaks: [], rows: [] })),
    arrivals: vi.fn(async () => []),
    prizes: vi.fn(async () => ({ configured: false, final: false, currency: "EUR", paid: "", tables: [] })),
    playerCard: vi.fn(async () => {
      throw new OfflineError();
    }),
  } as never;
}

let outbox: Outbox;
let n = 0;

function ctxWith(api: FakeApi): Ctx {
  return { server, api: api as unknown as Client, outbox, commands: new CommandBook({ get: async () => null, set: async () => undefined }), bump: () => undefined };
}

// The element, once the screen has rendered it.
const el = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`${selector} not rendered`);
    return found;
  });

const needs = (body: Record<string, unknown>) => new ApiError(409, "needs_acknowledgement", "Confirm first.", { error: "needs_acknowledgement", ...body });

beforeEach(async () => {
  fastHolds();
  phone.storage.data.clear();
  phone.vault.data.clear();
  phone.scanned = null;
  phone.reminders.length = 0;
  n = 0;
  outbox = new Outbox(new Memory(), () => `cid-${++n}`);
  await outbox.load();
});

afterEach(() => {
  slowHolds();
  cleanup();
  resetBack();
});

describe("a Lite phone's result in the round", () => {
  const fromPhone = () =>
    round([board(1, 1, { result: "1-0", clearable: true, phone: { by: "Hall phone", state: "unconfirmed", at: "2026-10-21T10:00:00" } }), board(2, 2)]);

  it("is marked, counted, and confirmed with what the board showed", async () => {
    const api = fakeApi(fromPhone());
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);

    expect((await el("#filter-check")).textContent).toBe("Check 1");
    expect(document.querySelector("#board-1")!.className).toContain("from-phone");

    fireEvent.click(document.querySelector("#board-1")!);
    expect(screen.getByText(/was entered on the phone/).textContent).toContain("Hall phone");
    await hold(document.querySelector("#confirm-result")!);

    await waitFor(() => expect(api.confirmResult).toHaveBeenCalledWith(7, 1, 1, "1-0"));
    await screen.findByText(/confirmed\./);
  });

  it("is rejected, which the server turns into a cleared board", async () => {
    const api = fakeApi(fromPhone());
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    fireEvent.click(document.querySelector("#reject-result")!);
    // It asks first: nothing has gone to the server yet.
    await screen.findByText(/Reject the result on board 1\?/);
    expect(api.rejectResult).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector("#reject-confirm")!);

    await waitFor(() => expect(api.rejectResult).toHaveBeenCalledWith(7, 1, 1, "1-0"));
    await screen.findByText(/rejected and cleared/);
  });

  it("is kept when the question is answered with Keep it", async () => {
    const api = fakeApi(fromPhone());
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    fireEvent.click(document.querySelector("#reject-result")!);
    fireEvent.click(await el("#ask-keep"));

    expect(await el("#reject-result")).toBeTruthy();
    expect(api.rejectResult).not.toHaveBeenCalled();
  });

  it("shows the server's refusal when the board changed meanwhile", async () => {
    const api = fakeApi(fromPhone());
    api.confirmResult.mockRejectedValueOnce(new ApiError(409, "conflict", "Not done: the board now says 0-1, entered elsewhere."));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    // The sentence is up until the round is read again; look for it while the button is held.
    const refusal = screen.findByText(/the board now says 0-1/);
    await hold(document.querySelector("#confirm-result")!);
    await refusal;
  });
});

describe("clearing a result", () => {
  it("asks first, naming the result that goes", async () => {
    const api = fakeApi(round([board(1, 1, { result: "1-0", clearable: true })]));
    (api as unknown as { clear: Mock }).clear = vi.fn(async () => undefined);
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    fireEvent.click(document.querySelector("#clear-result")!);
    await screen.findByText(/Clear board 1\?/);
    expect(api.clear).not.toHaveBeenCalled();

    fireEvent.click(document.querySelector("#clear-confirm")!);
    await waitFor(() => expect(api.clear).toHaveBeenCalledWith(7, 1, 1, "1-0"));
    await screen.findByText("Board 1: cleared.");
  });
});

describe("hand edits", () => {
  it("swaps two players, asking first when the server has a question", async () => {
    const r = round([board(1, 1), board(2, 2)]);
    const api = fakeApi(r);
    api.edit.mockRejectedValueOnce(
      needs({ confirm: ["pairing_rules"], summary: "White 1  ⇄  White 2", warnings: ["White 2 and Black 1 already played each other, in round 1."] }),
    );
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    fireEvent.click(document.querySelector("#edit-pairing")!);
    fireEvent.click(document.querySelector("#swap-11")!);
    fireEvent.click(document.querySelector("#swap-with-21")!);

    await screen.findByText(/already played each other/);
    expect(api.edit).toHaveBeenCalledWith(7, 1, { kind: "swap", a: 11, b: 21 }, []);
    fireEvent.click(document.querySelector("#ask-yes")!);

    await waitFor(() => expect(api.edit).toHaveBeenLastCalledWith(7, 1, { kind: "swap", a: 11, b: 21 }, ["pairing_rules"]));
    await screen.findByText(/White 1 and White 2 swapped/);
  });

  it("marks a player as not playing, then gives the opponent the bye", async () => {
    const r = round([board(1, 1, { black: null, vacant: true }), board(2, 2)], { pool: [{ player: p(12, "Black 1"), type: "absent", absent: false }] });
    const api = fakeApi(r);
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    fireEvent.click(document.querySelector("#give-bye")!);
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(7, 1, { kind: "bye", pairing: 1 }, []));
  });

  it("fills an empty seat from the pool", async () => {
    const r = round([board(1, 1, { black: null, vacant: true })], { pool: [{ player: p(12, "Black 1"), type: "absent", absent: false }] });
    const api = fakeApi(r);
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    fireEvent.click(document.querySelector("#fill-seat")!);
    fireEvent.click(document.querySelector("#fill-with-12")!);
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(7, 1, { kind: "fill", pairing: 1, player: 12 }, []));
  });

  it("pairs the bye with a player who is not playing", async () => {
    const r = round([board(1, 1), board(2, 2, { black: null, bye: true })], {
      pool: [{ player: p(31, "Late One"), type: "absent", absent: true }],
    });
    const api = fakeApi(r);
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-2"));
    fireEvent.click(document.querySelector("#pair-bye")!);
    fireEvent.click(document.querySelector("#bye-pair-with-31")!);
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(7, 1, { kind: "bye_pair", pairing: 2, player: 31 }, []));
  });

  it("asks first when pairing the bye needs an answer", async () => {
    const r = round([board(1, 1, { black: null, bye: true })], { pool: [{ player: p(31, "Late One"), type: null, absent: false }] });
    const api = fakeApi(r);
    api.edit.mockRejectedValueOnce(needs({ confirm: ["sent_round_changed"], summary: "White 1 - Late One on board 1", warnings: [] }));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    fireEvent.click(document.querySelector("#pair-bye")!);
    fireEvent.click(document.querySelector("#bye-pair-with-31")!);
    await screen.findByText(/White 1 - Late One on board 1/);
    fireEvent.click(document.querySelector("#ask-yes")!);
    await waitFor(() => expect(api.edit).toHaveBeenLastCalledWith(7, 1, { kind: "bye_pair", pairing: 1, player: 31 }, ["sent_round_changed"]));
  });

  it("offers no pairing of the bye when nobody is outside the boards", async () => {
    const r = round([board(1, 1, { black: null, bye: true })]);
    render(<RoundScreen ctx={ctxWith(fakeApi(r))} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    expect(document.querySelector("#pair-bye")).toBeNull();
  });

  it("vacates a seat, with the bye type where the tournament asks it", async () => {
    const api = fakeApi(round([board(1, 1)]));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner", { ask_bye_type: true })} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    fireEvent.click(document.querySelector("#edit-pairing")!);
    fireEvent.click(document.querySelector("#vacate-12")!);
    fireEvent.change(document.querySelector("#vacate-type")!, { target: { value: "requested-half" } });
    fireEvent.click(document.querySelector("#vacate-confirm")!);

    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(7, 1, { kind: "vacate", player: 12, bye_type: "requested-half" }, []));
  });

  it("pairs two players from the pool on a new board", async () => {
    const r = round([board(1, 1)], {
      pool: [
        { player: p(31, "Late One"), type: null, absent: false },
        { player: p(32, "Late Two"), type: null, absent: false },
      ],
    });
    const api = fakeApi(r);
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#pool-31"));
    expect(document.querySelector("#pool-bye")).not.toBeNull();
    fireEvent.click(document.querySelector("#pool-32")!);
    fireEvent.click(document.querySelector("#pool-pair")!);

    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(7, 1, { kind: "pool_pair", a: 31, b: 32 }, []));
  });

  it("finishes the edits, keeping the checker's disagreement only when told to", async () => {
    const api = fakeApi(round([board(1, 1)], { hand_edits: { open: true, pibe: null } }));
    api.finishEdits.mockRejectedValueOnce(
      needs({ confirm: ["mpa_pibe"], checker: { checked: true, line: "MPA 1 ...", missing: ["White 1 - Black 2"], added: ["White 1 - Black 1"], warnings: [] } }),
    );
    api.finishEdits.mockResolvedValueOnce({ pibe: "MPA 1 ...", round: round([board(1, 1)]) });
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#finish-edits"));
    await screen.findByText(/would pair this round differently/);
    fireEvent.click(document.querySelector("#ask-yes")!);

    await waitFor(() => expect(api.finishEdits).toHaveBeenLastCalledWith(7, 1, ["mpa_pibe"]));
    await screen.findByText(/recorded as MPA 1/);
  });

  it("are undone after a question, back to where they began", async () => {
    const api = fakeApi(round([board(1, 1)], { hand_edits: { open: true, pibe: null, discardable: true } }));
    api.discardEdits.mockRejectedValueOnce(new ApiError(409, "has_results", "A result was entered in this round since the hand edits began."));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#discard-edits"));
    await screen.findByText(/go back to how they were before the first one/);
    expect(api.discardEdits).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector("#discard-keep")!);
    expect(document.querySelector("#discard-ask")).toBeNull();

    fireEvent.click(document.querySelector("#discard-edits")!);
    fireEvent.click(await el("#discard-yes"));
    await screen.findByText(/since the hand edits began/);

    fireEvent.click(document.querySelector("#discard-yes")!);
    await waitFor(() => expect(api.discardEdits).toHaveBeenCalledTimes(2));
    expect(api.discardEdits).toHaveBeenCalledWith(7, 1);
    await screen.findByText(/round 1 undone/);
  });

  it("offer no undo where the server says there is none", async () => {
    const api = fakeApi(round([board(1, 1)], { hand_edits: { open: true, pibe: null } }));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    await el("#finish-edits");
    expect(document.querySelector("#discard-edits")).toBeNull();
  });

  it("do not call a box on another code \"no board connected\"", async () => {
    // A box connected with an account's code is in the live boards and not among the tournament's codes.
    const api = Object.assign(fakeApi(round([])), {
      liveBoards: vi.fn(async () => ({ poll_seconds: 5, round: 1, tables: [], commands: [], boxes: [{ link_id: 9, name: "Hall box", version: null, last_seen_at: null, online: true, tables_at: "" }] })),
    });
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);
    expect((await el("#board-boxes")).textContent).toContain("Hall box");
    await el("#open-live-boards");
    expect(document.querySelector("#board-links-section")!.textContent).not.toContain("No board connected");
  });

  it("are not offered to an arbiter", async () => {
    const api = fakeApi(round([board(1, 1), board(2, 2, { black: null, bye: true, result: "bye" })], { pool: [{ player: p(9, "X"), type: null, absent: false }] }));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-1"));
    expect(document.querySelector("#edit-pairing")).toBeNull();
    expect(document.querySelector("#pool")).toBeNull();
    expect((document.querySelector("#board-2") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("an incident photo", () => {
  it("travels with the incident through the outbox", async () => {
    const api = fakeApi(round([board(1, 1)]));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#log-incident"));
    fireEvent.change(document.querySelector("#incident-board")!, { target: { value: "1" } });
    fireEvent.click(document.querySelector("#incident-photo")!);
    await waitFor(() => expect(document.querySelector(".photo-preview img")).not.toBeNull());
    fireEvent.submit(document.querySelector("form.form")!);

    await waitFor(() =>
      expect(api.sync).toHaveBeenCalledWith(7, [expect.objectContaining({ kind: "incident", photo: "/9j/PHOTO", type: "arbiter_call" })]),
    );
  });

  it("is added to a logged incident and shown from the More tab", async () => {
    const api = fakeApi(round([]));
    api.incidents.mockResolvedValue([
      { id: 3, round: 1, board: 2, kind: "clock", note: "", white: null, black: null, occurred_at: "", by: null, has_photo: false },
      { id: 4, round: 1, board: 1, kind: "illegal_move", note: "", white: null, black: null, occurred_at: "", by: null, has_photo: true },
    ]);
    URL.createObjectURL = vi.fn(() => "blob:photo");
    URL.revokeObjectURL = vi.fn();
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#add-photo-3"));
    await waitFor(() => expect(api.attachPhoto).toHaveBeenCalledWith(7, 3, "/9j/PHOTO"));
    await screen.findByText("Photo added.");

    fireEvent.click(document.querySelector("#photo-4")!);
    await waitFor(() => expect(api.photo).toHaveBeenCalledWith(7, 4));
    await waitFor(() => expect(document.querySelector("#incident-photo-view")!.getAttribute("src")).toBe("blob:photo"));
  });
});

describe("an incident put right", () => {
  const logged = { id: 3, round: 1, board: 2, kind: "clock", note: "Flag fell", white: null, black: null, occurred_at: "", by: null, has_photo: true };

  it("is changed from the More tab: its type and its note", async () => {
    const api = fakeApi(round([]));
    api.incidents.mockResolvedValue([logged]);
    (api as unknown as { updateIncident: Mock }).updateIncident = vi.fn(async () => ({ ...logged, kind: "time_added" }));
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#edit-incident-3"));
    fireEvent.change(await el("#incident-edit-type"), { target: { value: "time_added" } });
    fireEvent.input(document.querySelector("#incident-edit-note")!, { target: { value: " Two minutes to Black " } });
    fireEvent.submit(document.querySelector("#incident-edit-form")!);

    await waitFor(() => expect(api.updateIncident).toHaveBeenCalledWith(7, 3, { kind: "time_added", note: "Two minutes to Black" }));
    await screen.findByText("Incident changed.");
    expect(api.incidents).toHaveBeenCalledTimes(2);
  });

  it("is deleted after a question, and a refusal is shown where it was asked", async () => {
    const api = fakeApi(round([]));
    api.incidents.mockResolvedValue([logged]);
    const deleteIncident = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, "archived", "The tournament is archived."))
      .mockResolvedValue(undefined);
    (api as unknown as { deleteIncident: Mock }).deleteIncident = deleteIncident;
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#edit-incident-3"));
    fireEvent.click(await el("#incident-delete"));
    await screen.findByText(/its photo with it/);
    expect(deleteIncident).not.toHaveBeenCalled();

    fireEvent.click(document.querySelector("#incident-delete-confirm")!);
    await screen.findByText("The tournament is archived.");

    fireEvent.click(document.querySelector("#incident-delete-confirm")!);
    await waitFor(() => expect(deleteIncident).toHaveBeenCalledTimes(2));
    expect(deleteIncident).toHaveBeenCalledWith(7, 3);
    await screen.findByText("Incident deleted.");
  });

  it("is not offered on a read-only tournament", async () => {
    const api = fakeApi(round([]));
    api.incidents.mockResolvedValue([logged]);
    render(<MoreScreen ctx={ctxWith(api)} t={{ ...tournament("owner"), read_only: true }} />);

    await el("#incident-list");
    expect(document.querySelector("#edit-incident-3")).toBeNull();
  });
});

describe("the offline queue on the organiser's phone", () => {
  it("asks which board a round-level incident is about, and sends that board", async () => {
    const api = fakeApi(round([board(1, 1), board(2, 2)]));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#log-incident"));
    expect((document.querySelector("form.form button[type=submit]") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(document.querySelector("form.form")!);
    expect(api.sync).not.toHaveBeenCalledWith(7, [expect.objectContaining({ kind: "incident" })]);

    fireEvent.change(document.querySelector("#incident-board")!, { target: { value: "2" } });
    fireEvent.submit(document.querySelector("form.form")!);

    await waitFor(() =>
      expect(api.sync).toHaveBeenCalledWith(7, [expect.objectContaining({ kind: "incident", pairing: 2, board: 2 })]),
    );
  });

  it("names the board of a refused result even when the server could not, and never says 'check with the arbiter'", async () => {
    const api = fakeApi(round([board(1, 1), board(2, 2)]));
    api.sync.mockImplementation(async (_id: number, entries: { cid: string }[]) =>
      entries.map((e) => ({ cid: e.cid, status: "refused", reason: "not_saved", message: "Board ?: not saved. Check with the arbiter." })),
    );
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    fireEvent.click(await el("#board-2"));
    await hold(await el(".result-grid button"));

    // Still there until somebody reads it: refused is not dropped.
    await waitFor(() => expect(outbox.list(server.base, 7)).toMatchObject([{ state: "refused", reason: "not_saved" }]));

    // The app re-renders on its outbox bump; the fake context does not, so look again.
    cleanup();
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);
    const notice = await screen.findByText(/Not accepted/);
    expect(notice.textContent).toContain("Board 2: not saved.");
    expect(notice.textContent).not.toContain("?");
    expect(notice.textContent).not.toMatch(/check with the arbiter/i);
  });
});

describe("standings with a round in progress", () => {
  const row = (id: number, name: string, points: number, bh: number) => ({
    rank: id,
    player: { id, name, title: null, rating: 2000 },
    points,
    tiebreaks: { BHC1: 0, BH: bh, SB: 0 },
  });
  const tiebreaks = [
    { code: "BHC1", name: "Buchholz Cut-1" },
    { code: "BH", name: "Buchholz" },
    { code: "SB", name: "Sonneborn-Berger" },
  ];

  it("shows each tie-break under its own column and says they stop at the last complete round", async () => {
    const api = fakeApi(round([]));
    api.standings.mockResolvedValue({
      tiebreaks,
      rows: [row(1, "Bosmans", 2, 0), row(2, "Peeters", 0, 1)],
      tiebreaks_through: 1,
      rounds_paired: 2,
    });
    render(<StandingsScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    const note = await el("#standings-tiebreak-note");
    expect(note.textContent).toContain("up to round 1");
    const head = Array.from(document.querySelectorAll("#standings thead th")).map((th) => th.textContent);
    const peeters = Array.from(document.querySelectorAll("#standings tbody tr")[1].querySelectorAll("td")).map((td) => td.textContent);
    expect(peeters[head.indexOf("BH")]).toBe("1");
    expect(peeters[head.indexOf("BHC1")]).toBe("0");
  });

  it("says nothing once every paired round is complete, or on a server that does not tell", async () => {
    const api = fakeApi(round([]));
    api.standings.mockResolvedValue({ tiebreaks, rows: [row(1, "Bosmans", 2, 1)], tiebreaks_through: 2, rounds_paired: 2 });
    render(<StandingsScreen ctx={ctxWith(api)} t={tournament("owner")} />);
    await el("#standings");
    expect(document.querySelector("#standings-tiebreak-note")).toBeNull();

    cleanup();
    api.standings.mockResolvedValue({ tiebreaks, rows: [row(1, "Bosmans", 2, 1)] });
    render(<StandingsScreen ctx={ctxWith(api)} t={tournament("owner")} />);
    await el("#standings");
    expect(document.querySelector("#standings-tiebreak-note")).toBeNull();
  });
});

describe("settings", () => {
  const settings = {
    time_control: "90+30",
    chief_arbiter: "IA Somebody",
    deputy_arbiter: null,
    rounds_count: 5,
    bye_value: 1,
    ask_bye_type: false,
    shared_places: false,
    tiebreaks: ["BH-C1"],
    configured_tiebreaks: ["BH-C1"],
    editable: ["time_control", "chief_arbiter", "deputy_arbiter", "venue", "city", "ask_bye_type", "shared_places"],
    tiebreak_options: [
      { code: "BH-C1", name: "Buchholz Cut 1" },
      { code: "SB", name: "Sonneborn-Berger" },
    ],
  };

  it("sends only what changed and the server said it takes", () => {
    const t = tournament("owner", settings);
    expect(changes(t, { ...initial(t), time_control: "60+30", rounds_count: 7, tiebreaks: ["SB"] })).toEqual({ time_control: "60+30" });
  });

  it("is changed from the More tab; locked fields are shown but not editable", async () => {
    const api = fakeApi(round([]));
    const reload = vi.fn(async () => undefined);
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner", settings)} reloadTournament={reload} />);

    fireEvent.click(await el("#edit-settings"));
    expect((document.querySelector("#set-rounds_count") as HTMLInputElement).disabled).toBe(true);
    expect(document.querySelector("#set-add-tiebreak")).toBeNull();
    expect((document.querySelector("#settings-save") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.input(document.querySelector("#set-time_control")!, { target: { value: "60+30" } });
    fireEvent.click(document.querySelector("#set-shared_places")!);
    fireEvent.submit(document.querySelector("#settings-form")!);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith(7, { time_control: "60+30", shared_places: true }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("shows the server's refusal", async () => {
    const api = fakeApi(round([]));
    api.updateSettings.mockRejectedValueOnce(new ApiError(422, "locked_in_fide_mode", "Not saved: this setting is locked in FIDE mode."));
    render(<SettingsEditor ctx={ctxWith(api)} t={tournament("owner", settings)} onClose={() => undefined} onSaved={() => undefined} />);

    fireEvent.input(document.querySelector("#set-time_control")!, { target: { value: "5+3" } });
    fireEvent.submit(document.querySelector("#settings-form")!);
    await screen.findByText(/locked in FIDE mode/);
  });

  it("is read-only for an arbiter", async () => {
    const api = fakeApi(round([]));
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("arbiter", { time_control: "90+30" })} />);
    expect(document.querySelector("#edit-settings")).toBeNull();
  });
});

function player(id: number, name: string, extra: Partial<Player> = {}): Player {
  return {
    id,
    name,
    title: null,
    sex: null,
    federation: "BEL",
    club: null,
    birth_year: null,
    fide_id: null,
    fide_rating: null,
    national_rating: null,
    rating: 1800,
    pairing_number: id,
    start_round: null,
    status: "active",
    absent: false,
    absent_rounds: [],
    present: false,
    byes: [],
    ...extra,
  };
}

describe("check-in", () => {
  it("ticks players present, counts them, and filters to who is not here yet", async () => {
    const api = fakeApi(round([]));
    api.players.mockResolvedValue([player(1, "Ann"), player(2, "Bob", { present: true }), player(3, "Cy", { status: "withdrawn" })]);
    api.updatePlayer.mockImplementation(async (_t: number, id: number, c: Record<string, unknown>) => player(id, "Ann", c));
    render(<PlayersScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    expect((await el("#checkin-count")).textContent).toBe("1 of 2 present");
    fireEvent.click(document.querySelector("#checkin-toggle")!);
    fireEvent.click(document.querySelector("#present-1")!);

    await waitFor(() => expect(api.updatePlayer).toHaveBeenCalledWith(7, 1, { present: true }));
    await waitFor(() => expect(document.querySelector("#checkin-count")!.textContent).toBe("2 of 2 present"));

    fireEvent.click(document.querySelector("#checkin-missing")!);
    expect(document.querySelector("#present-1")).toBeNull();
    await screen.findByText("Everybody is here.");
  });

  it("puts the tick back when the server says no", async () => {
    const api = fakeApi(round([]));
    api.players.mockResolvedValue([player(1, "Ann")]);
    api.updatePlayer.mockRejectedValueOnce(new ApiError(422, "locked", "Not saved: the tournament is archived."));
    render(<PlayersScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#checkin-toggle"));
    fireEvent.click(document.querySelector("#present-1")!);
    await screen.findByText(/archived/);
    expect(document.querySelector("#checkin-count")!.textContent).toBe("0 of 1 present");
  });
});

describe("adding players from a list", () => {
  const hit = (extra: Partial<SearchHit>): SearchHit => ({
    source: "fide",
    fide_id: 1503014,
    national_id: null,
    name: "Carlsen, Magnus",
    federation: "NOR",
    title: "GM",
    sex: "m",
    birth_year: 1990,
    fide_rating: 2830,
    national_rating: null,
    club: null,
    already_in: false,
    ...extra,
  });

  it("waits for three letters and the thumbs to stop, then adds the tapped one", async () => {
    const api = fakeApi(round([]));
    api.searchPlayers.mockResolvedValue([hit({}), hit({ fide_id: 2, name: "Carlsen, Henrik", already_in: true })]);
    render(<PlayersScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#add-player"));
    await el("#source-bel");
    const input = document.querySelector("#player-search")!;
    fireEvent.input(input, { target: { value: "ca" } });
    fireEvent.input(input, { target: { value: "car" } });
    fireEvent.input(input, { target: { value: "carl" } });

    await el("#search-hits");
    expect(api.searchPlayers).toHaveBeenCalledTimes(1);
    expect(api.searchPlayers).toHaveBeenCalledWith(7, "carl", "fide");
    expect((document.querySelector("#hit-1") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(document.querySelector("#hit-0")!);
    await waitFor(() => expect(api.addPlayerFrom).toHaveBeenCalledWith(7, { source: "fide", fide_id: 1503014 }));
    await screen.findByText("Added");
    expect(api.players).toHaveBeenCalledTimes(2);
  });

  it("searches the Belgian list by its own id when switched to it", async () => {
    const api = fakeApi(round([]));
    api.searchPlayers.mockResolvedValue([hit({ source: "bel", national_id: 12345 })]);
    render(<PlayersScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#add-player"));
    fireEvent.click(await el("#source-bel"));
    fireEvent.input(document.querySelector("#player-search")!, { target: { value: "Carlsen" } });
    fireEvent.click(await el("#hit-0"));

    await waitFor(() => expect(api.addPlayerFrom).toHaveBeenCalledWith(7, { source: "bel", national_id: 12345 }));
    expect(api.searchPlayers).toHaveBeenCalledWith(7, "Carlsen", "bel");
  });

  it("keeps entering by hand as the way out", async () => {
    const api = fakeApi(round([]));
    render(<PlayersScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#add-player"));
    fireEvent.click(await el("#add-by-hand"));
    fireEvent.input(await el("#p-name"), { target: { value: "Hand, Made" } });
    fireEvent.submit(document.querySelector("form.form")!);
    await waitFor(() => expect(api.createPlayer).toHaveBeenCalledWith(7, expect.objectContaining({ name: "Hand, Made" })));
  });
});

describe("withdrawing a player", () => {
  it("asks first; re-entering does not", async () => {
    const api = fakeApi(round([]));
    api.players.mockResolvedValue([player(1, "Ann"), player(2, "Bob", { status: "withdrawn" })]);
    render(<PlayersScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#player-1"));
    fireEvent.click(await el("#withdraw-player"));
    await screen.findByText(/Ann is left out of the next pairing/);
    expect(api.updatePlayer).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector("#withdraw-keep")!);
    fireEvent.click(await el("#withdraw-player"));
    fireEvent.click(await el("#withdraw-confirm"));
    await waitFor(() => expect(api.updatePlayer).toHaveBeenCalledWith(7, 1, { withdrawn: true }, []));
  });

  it("re-enters at once", async () => {
    const api = fakeApi(round([]));
    api.players.mockResolvedValue([player(2, "Bob", { status: "withdrawn" })]);
    render(<PlayersScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#player-2"));
    fireEvent.click(await el("#withdraw-player"));
    await waitFor(() => expect(api.updatePlayer).toHaveBeenCalledWith(7, 2, { withdrawn: false }, []));
  });
});

describe("byes", () => {
  const kinds = {
    bye_kinds: [
      { id: "half", label: "Half-point bye" },
      { id: "zero", label: "Zero-point bye" },
    ],
  };

  it("are edited for unpaired rounds only, and the server's refusal is shown as it is", async () => {
    const api = fakeApi(round([]));
    api.players.mockResolvedValue([player(1, "Ann", { byes: [{ round: 1, kind: "half" }] })]);
    api.setByes.mockRejectedValueOnce(new ApiError(422, "bye_not_allowed", "Round 5 takes no half-point bye: it is one of the last two."));
    render(<PlayersScreen ctx={ctxWith(api)} t={{ ...tournament("owner"), ...kinds }} />);

    fireEvent.click(await el("#player-1"));
    expect((await el("#bye-1")).tagName).toBe("SPAN");
    expect(document.querySelector("#bye-1")!.textContent).toContain("Half-point bye");
    expect((document.querySelector("#save-byes") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(document.querySelector("#bye-5")!, { target: { value: "half" } });
    fireEvent.click(document.querySelector("#save-byes")!);

    await waitFor(() => expect(api.setByes).toHaveBeenCalledWith(7, 1, [{ round: 5, kind: "half" }]));
    await screen.findByText("Round 5 takes no half-point bye: it is one of the last two.");
  });
});

describe("the hall boards' word", () => {
  it("is shown beside the pairing, red when it differs, and never entered", async () => {
    const r = round([
      board(1, 1, { result: "1-0", board_report: { status: "finished", result: "0-1", mismatch: true, moves_count: 41, updated_at: "2026-11-07T14:32:05Z" } }),
      board(2, 2, { board_report: { status: "live", result: null, mismatch: false, moves_count: 23, updated_at: "2026-11-07T14:32:05Z" } }),
    ]);
    const api = fakeApi(r);
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);

    const one = await el("#board-report-1");
    expect(document.querySelector("#board-1")!.className).toContain("mismatch");
    expect(one.textContent).toContain("board 0-1");
    expect(document.querySelector("#board-report-2")!.textContent).toBe("move 23");
    // Both the result and the board's own word are there to compare, and the arbiter is told to.
    expect(document.querySelector("#filter-check")!.textContent).toBe("Check 1");

    fireEvent.click(document.querySelector("#board-2")!);
    expect(document.querySelector(".result-grid .btn.primary")).toBeNull();
    expect(api.sync).not.toHaveBeenCalled();
    expect(outbox.count(server.base, 7)).toBe(0);
  });
});

describe("sharing", () => {
  it("shares the round's pairings with the OpenResults link", async () => {
    const { shareText } = await import("../platform");
    const api = fakeApi(round([board(1, 1, { result: "1-0" })]));
    const t = { ...tournament("arbiter"), openresults_url: "https://openresults.cloud/t/7" };
    render(<RoundScreen ctx={ctxWith(api)} t={t} reloadTournament={async () => undefined} />);

    await el("#board-1");
    fireEvent.click(await el("#round-pick"));
    fireEvent.click(await el("#share-round"));
    await waitFor(() => expect(shareText).toHaveBeenCalledWith("Hall Open, round 1", expect.stringContaining(" 1  White 1  1-0  Black 1")));
    expect((shareText as Mock).mock.calls.at(-1)![1]).toContain("https://openresults.cloud/t/7");
  });
});

describe("hall board codes", () => {
  it("makes a code, shows it once as a QR code, and revokes one after asking", async () => {
    const api = fakeApi(round([]));
    api.boardLinks.mockResolvedValue([{ id: 2, kind: "relay", label: "Bottom boards", reach: "hall", created_at: "", last_seen_at: null }]);
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#new-board-link"));
    fireEvent.input(document.querySelector("#board-link-label")!, { target: { value: "Top boards" } });
    fireEvent.submit(document.querySelector("#board-link-form")!);

    await waitFor(() => expect(api.createBoardLink).toHaveBeenCalledWith(7, "Top boards"));
    expect((await el("#board-link-code")).textContent).toBe("alnasl_ONCE");
    await waitFor(() => expect(document.querySelector("#board-link-qr svg")).not.toBeNull());
    await screen.findByText(/Shown once/);

    fireEvent.click(await el("#revoke-link-2"));
    expect(api.revokeBoardLink).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector("#revoke-confirm")!);
    await waitFor(() => expect(api.revokeBoardLink).toHaveBeenCalledWith(7, 2));
  });

  it("are not offered to an arbiter", async () => {
    const api = fakeApi(round([]));
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("arbiter")} />);
    expect(document.querySelector("#board-links-section")).toBeNull();
    expect(api.boardLinks).not.toHaveBeenCalled();
  });
});

describe("the hall apps", () => {
  it("lists who is online and sends each command, saying how many it reached", async () => {
    const api = fakeApi(round([]));
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    await el("#hall-device-polis-4");
    expect(document.querySelector("#hall-device-polis-4")!.textContent).toContain("online");
    expect(document.querySelector("#hall-device-nunki-2")!.textContent).toContain("offline");

    fireEvent.change(document.querySelector("#hall-print-what")!, { target: { value: "standings" } });
    fireEvent.click(document.querySelector("#hall-print")!);
    await waitFor(() => expect(api.hallPrint).toHaveBeenCalledWith(7, "standings"));
    await screen.findByText("Sent to 1 device.");

    fireEvent.change(document.querySelector("#hall-minutes")!, { target: { value: "15" } });
    fireEvent.click(document.querySelector("#hall-countdown-start")!);
    await waitFor(() => expect(api.hallCountdown).toHaveBeenCalledWith(7, 15));

    fireEvent.click(document.querySelector("#hall-canned-silence")!);
    await waitFor(() => expect(api.hallAnnounce).toHaveBeenCalledWith(7, { canned: "silence" }));

    fireEvent.input(document.querySelector("#hall-text")!, { target: { value: "  Boards 1 to 10, come over.  " } });
    fireEvent.submit(document.querySelector("#hall-announce-form")!);
    await waitFor(() => expect(api.hallAnnounce).toHaveBeenCalledWith(7, { text: "Boards 1 to 10, come over." }));
  });

  it("does not call zero devices a success", async () => {
    const api = fakeApi(round([]));
    api.hallPrint.mockResolvedValue({ sent_to: 0, round: 3 });
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#hall-print"));
    await screen.findByText(/no print station or announcer is online/);
  });

  it("offers a running countdown to be cancelled", async () => {
    const api = fakeApi(round([]));
    api.hall.mockResolvedValue({ apps: ["nunki"], devices: [], round: 3, countdown: { round: 3, seconds_left: 170 } });
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    expect((await el("#hall-countdown-running")).textContent).toContain("3 min");
    fireEvent.click(document.querySelector("#hall-countdown-cancel")!);
    await waitFor(() => expect(api.hallCancelCountdown).toHaveBeenCalledWith(7));
  });

  it("says the hall apps are off when none is, and offers no command", async () => {
    const api = fakeApi(round([]));
    api.hall.mockResolvedValue({ apps: [], devices: [], round: null, countdown: null });
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    await screen.findByText(/No hall app is switched on/);
    expect(document.querySelector("#hall-print")).toBeNull();
    expect(document.querySelector("#hall-canned-silence")).toBeNull();
  });

  it("puts a refusal in the app's words, and the offline case in the offline words", async () => {
    const api = fakeApi(round([]));
    api.hallPrint.mockRejectedValueOnce(new ApiError(409, "hall_no_round", "Publish a round first (server)."));
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);

    fireEvent.click(await el("#hall-print"));
    await screen.findByText("Publish a round first.");

    api.hallAnnounce.mockRejectedValueOnce(new OfflineError());
    fireEvent.click(document.querySelector("#hall-canned-phones")!);
    await screen.findByText(/No connection/);
  });

  it("is not offered to an arbiter", async () => {
    const api = fakeApi(round([]));
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("arbiter")} />);
    expect(document.querySelector("#hall-section")).toBeNull();
    expect(api.hall).not.toHaveBeenCalled();
  });
});

describe("a new tournament", () => {
  it("starts from the server's defaults and opens what it made", async () => {
    const api = fakeApi(round([]));
    const created = vi.fn();
    render(<NewTournament ctx={ctxWith(api)} onCancel={() => undefined} onCreated={created} />);

    fireEvent.input(await el("#nt-name"), { target: { value: "  Hall Open  " } });
    fireEvent.input(document.querySelector("#nt-city")!, { target: { value: "Gent" } });
    fireEvent.change(document.querySelector("#nt-system")!, { target: { value: "round_robin" } });
    fireEvent.submit(document.querySelector("#new-tournament")!);

    await waitFor(() => expect(created).toHaveBeenCalledWith({ id: 9, name: "Hall Open" }));
    expect(api.createTournament).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Hall Open",
        city: "Gent",
        venue: null,
        system: "round_robin",
        rounds_count: 7,
        time_control: "90+30",
        federation: "BEL",
        rated: true,
      }),
    );
  });

  it("says it needs a connection rather than queueing it", async () => {
    const api = fakeApi(round([]));
    api.tournamentOptions.mockRejectedValueOnce(new OfflineError());
    render(<NewTournament ctx={ctxWith(api)} onCancel={() => undefined} onCreated={() => undefined} />);
    await screen.findByText(/No connection/);
    expect(document.querySelector("#new-tournament")).toBeNull();
  });
});

describe("the way back", () => {
  it("closes the sheet on top before it goes back a screen, and says when there is nothing left", () => {
    const screenBack = vi.fn();
    const sheetBack = vi.fn();
    const undoScreen = pushBack(screenBack, "screen");
    const undoSheet = pushBack(sheetBack);
    expect(goBack()).toBe(true);
    expect(sheetBack).toHaveBeenCalledTimes(1);
    expect(screenBack).not.toHaveBeenCalled();
    undoSheet();
    expect(goBack()).toBe(true);
    expect(screenBack).toHaveBeenCalledTimes(1);
    undoScreen();
    expect(goBack()).toBe(false);
  });

  it("closes a sheet, which takes the focus while it is open", async () => {
    const closed = vi.fn();
    render(
      <Sheet title="A sheet" onClose={closed}>
        <p>Inside</p>
      </Sheet>,
    );
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("dialog"));
    expect(goBack()).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("leaves a sticky sheet alone, from the back button and from the backdrop", () => {
    const closed = vi.fn();
    render(
      <Sheet title="The code" onClose={closed} sticky>
        <p>Shown once</p>
      </Sheet>,
    );
    expect(goBack()).toBe(true); // the step is taken, and goes nowhere
    fireEvent.click(document.querySelector(".sheet-backdrop")!);
    expect(closed).not.toHaveBeenCalled();
  });

  it("keeps a hall board code on screen when the backdrop is tapped", async () => {
    const api = fakeApi(round([]));
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("owner")} />);
    fireEvent.click(await el("#new-board-link"));
    fireEvent.submit(document.querySelector("#board-link-form")!);
    await el("#board-link-code");
    fireEvent.click(document.querySelector(".sheet-backdrop")!);
    expect(document.querySelector("#board-link-code")).not.toBeNull();
  });
});

describe("a load that failed", () => {
  it("offers the tournaments again", async () => {
    const api = fakeApi(round([]));
    (api as unknown as { tournaments: Mock }).tournaments = vi.fn().mockRejectedValueOnce(new OfflineError()).mockResolvedValue([]);
    render(<Tournaments ctx={ctxWith(api)} onServers={() => undefined} onNew={() => undefined} onOpen={() => undefined} />);
    fireEvent.click(await el("#tournaments-retry"));
    await screen.findByText(/No tournaments/);
  });

  it("offers the tournament again", async () => {
    const api = fakeApi(round([]));
    (api as unknown as { tournament: Mock }).tournament = vi.fn().mockRejectedValueOnce(new OfflineError()).mockResolvedValue(tournament("arbiter"));
    render(<TournamentView ctx={ctxWith(api)} line={{ id: 7, name: "Hall Open" } as never} onBack={() => undefined} />);
    fireEvent.click(await el("#tournament-retry"));
    await el("#boards");
  });

  it("offers the standings and the players again", async () => {
    const api = fakeApi(round([]));
    api.standings.mockRejectedValueOnce(new OfflineError());
    render(<StandingsScreen ctx={ctxWith(api)} t={tournament("owner")} />);
    fireEvent.click(await el("#standings-retry"));
    await screen.findByText("No players yet.");

    cleanup();
    api.players.mockRejectedValueOnce(new OfflineError());
    render(<PlayersScreen ctx={ctxWith(api)} t={tournament("owner")} />);
    fireEvent.click(await el("#players-retry"));
    await screen.findByText("No players yet.");
  });
});

describe("a read-only tournament", () => {
  it("says why nothing can be tapped", async () => {
    const api = fakeApi(round([board(1, 1)]));
    (api as unknown as { tournament: Mock }).tournament = vi.fn().mockResolvedValue({ ...tournament("owner"), read_only: true, archived: true });
    render(<TournamentView ctx={ctxWith(api)} line={{ id: 7, name: "Hall Open" } as never} onBack={() => undefined} />);
    await screen.findByText(/This tournament is archived/);
    expect(((await el("#board-1")) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("words, not tokens", () => {
  it("names incident kinds and settings as a person would", () => {
    expect(incidentKind("illegal_move")).toBe("Illegal move");
    expect(incidentKind("brand_new")).toBe("brand new");
    expect(settingValue("type", "team-swiss")).toBe("Team Swiss");
    expect(settingValue("publish_mode", "manual")).toBe("By hand");
    expect(settingValue("bye_value", 0.5)).toBe("½ point");
    expect(settingValue("fide_rated", true)).toBe("Yes");
    expect(settingValue("city", "Gent")).toBe("Gent");
  });

  it("shows the outbox's results with the glyph, and lets a refused one be dismissed under More", async () => {
    const api = fakeApi(round([]));
    await outbox.addResult(server.base, 7, { round: 1, pairing: 1, board: 1, white: 11, black: 12, result: "1/2-1/2", expected: "" }, "1");
    await outbox.flush(server.base, 7, async (entries) =>
      entries.map((e) => ({ cid: e.cid, status: "refused" as const, reason: "changed", message: "Board 1: changed meanwhile." })),
    );
    render(<MoreScreen ctx={ctxWith(api)} t={tournament("arbiter")} />);
    await screen.findByText(/board 1: ½-½/);
    fireEvent.click(await el("#dismiss-cid-1"));
    await waitFor(() => expect(outbox.count(server.base, 7)).toBe(0));
  });

  it("shows tie-breaks by name and incident kinds by label", async () => {
    const api = fakeApi(round([]));
    api.incidents.mockResolvedValue([
      { id: 1, round: 1, board: 2, kind: "illegal_move", note: "", white: null, black: null, occurred_at: "", by: null, has_photo: true },
    ]);
    const t = { ...tournament("owner"), settings: { tiebreaks: ["BH"], tiebreak_options: [{ code: "BH", name: "Buchholz" }] } };
    render(<MoreScreen ctx={ctxWith(api)} t={t} />);
    await screen.findByText(/Illegal move/);
    expect(document.querySelector("#settings")!.textContent).toContain("Buchholz");
  });

  it("shows an unrated player's score without a stray dot", async () => {
    const api = fakeApi(round([board(1, 1, { white: { id: 11, name: "Unrated", title: null, rating: null, score: 1.5 } })]));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);
    expect((await el("#board-1 .board-score")).textContent).toBe("1.5");
  });
});

describe("saving byes", () => {
  it("keeps the player's sheet open, with what was typed above it", async () => {
    const api = fakeApi(round([]));
    api.players.mockResolvedValue([player(1, "Ann")]);
    const t = { ...tournament("owner"), bye_kinds: [{ id: "half", label: "Half-point bye" }] };
    render(<PlayersScreen ctx={ctxWith(api)} t={t} />);

    fireEvent.click(await el("#player-1"));
    fireEvent.input(await el("#p-club"), { target: { value: "KSK" } });
    fireEvent.change(document.querySelector("#bye-3")!, { target: { value: "half" } });
    fireEvent.click(document.querySelector("#save-byes")!);

    await screen.findByText("Byes saved.");
    expect((document.querySelector("#p-club") as HTMLInputElement).value).toBe("KSK");
    expect((document.querySelector("#save-byes") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("undoing a round", () => {
  it("can be called off from the question itself", async () => {
    const api = fakeApi(round([board(1, 1)]));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);
    fireEvent.click(await el("#desk-actions"));
    fireEvent.click(await screen.findByText("Undo round 1"));
    fireEvent.click(await el("#unpair-keep"));
    await screen.findByText("Undo round 1");
  });
});

describe("the round follows the tournament record", () => {
  const unpaired = (): Tournament => ({ ...tournament("owner"), paired_rounds: 0, next_round: null });

  it("moves off 'Round 0' when the organiser pairs round 1 meanwhile", async () => {
    const api = fakeApi(round([board(1, 1)]));
    const ctx = ctxWith(api);
    const reload = vi.fn(async () => undefined);
    const view = render(<RoundScreen ctx={ctx} t={unpaired()} reloadTournament={reload} />);
    await el("#round-refresh");
    expect(api.round).not.toHaveBeenCalled();

    view.rerender(<RoundScreen ctx={ctx} t={tournament("owner")} reloadTournament={reload} />);
    await el("#board-1");
    expect(api.round).toHaveBeenCalledWith(7, 1);
    expect(screen.getByText("Round 1")).toBeTruthy();
  });

  it("has a Refresh button that reloads the tournament, also for an arbiter", async () => {
    const api = fakeApi(round([board(1, 1)]));
    const reload = vi.fn(async () => undefined);
    render(<RoundScreen ctx={ctxWith(api)} t={{ ...unpaired(), can: ["results"] }} reloadTournament={reload} />);
    fireEvent.click(await el("#round-refresh"));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("keeps an arbiter who looks at an older round there, and a follower on the last round following", async () => {
    const api = fakeApi(round([board(1, 1)]));
    api.round.mockImplementation(async (_id: number, number: number) => round([board(number, number)], { number }));
    const ctx = ctxWith(api);
    const reload = async () => undefined;
    const at = (paired: number) => ({ ...tournament("owner"), paired_rounds: paired });
    const view = render(<RoundScreen ctx={ctx} t={at(2)} reloadTournament={reload} />);
    await el("#board-2");
    await goTo(1);
    await el("#board-1");
    view.rerender(<RoundScreen ctx={ctx} t={at(3)} reloadTournament={reload} />);
    expect(screen.getByText("Round 1")).toBeTruthy();

    await goTo(3);
    await el("#board-3");
    view.rerender(<RoundScreen ctx={ctx} t={at(4)} reloadTournament={reload} />);
    await el("#board-4");
    expect(screen.getByText("Round 4")).toBeTruthy();
  });
});

describe("the round's list", () => {
  const show = (boards: Board[], extra: Partial<Tournament> = {}, kept?: Map<string, unknown>) => {
    const api = fakeApi(round(boards));
    const view = render(<RoundScreen ctx={ctxWith(api)} t={{ ...tournament("owner"), ...extra }} reloadTournament={async () => undefined} kept={kept} />);
    return { api, view };
  };
  // The test browser is as wide as a tablet; these are about the phone.
  beforeEach(() => void vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })));
  afterEach(() => void vi.unstubAllGlobals());
  const soon = () => new Promise((resolve) => setTimeout(resolve, 30));
  const numbers = () => [...document.querySelectorAll("#boards .board-no")].map((n) => n.textContent);

  it("counts what is in, a result waiting on this phone included", async () => {
    const { api } = show([board(1, 1, { result: "1-0" }), board(2, 2), board(3, 3)]);
    await el("#board-1");
    expect(document.querySelector("#round-in")!.textContent).toBe("1 of 3 in · Hall Open");
    api.sync.mockRejectedValue(new OfflineError());
    fireEvent.click(await el("#board-2"));
    await hold(await screen.findByText("0-1"));
    await waitFor(() => expect(document.querySelector("#round-in")!.textContent).toBe("2 of 3 in · Hall Open"));
    expect(document.querySelector("#filter-open")!.textContent).toBe("Open 1");
    expect(document.querySelector("#board-2 .result")!.textContent).toBe("0-1Waiting");
  });

  it("shows only what wants a look, and everything again on a second tap", async () => {
    const phone = { by: "Hall phone", state: "unconfirmed" as const, at: "2026-10-21T10:00:00" };
    show([board(1, 1), board(2, 2, { result: "1-0", phone }), board(3, 3, { result: "1-0" })]);
    fireEvent.click(await el("#filter-check"));
    expect(numbers()).toEqual(["2"]);
    fireEvent.click(await el("#filter-check"));
    expect(numbers()).toEqual(["1", "2", "3"]);
  });

  it("offers the next open board after a result, past the finished ones and round to the start", async () => {
    const { api } = show([board(1, 1), board(2, 2), board(3, 3, { result: "1-0" }), board(4, 4)]);
    fireEvent.click(await el("#board-2"));
    await hold(await el("#result-1_0"));
    expect((await el("#entered")).textContent).toContain("Board 2: 1-0");
    // Nothing opened by itself.
    expect(document.querySelector(".sheet")).toBeNull();
    fireEvent.click(await el("#next-board"));
    expect(document.querySelector(".sheet h2")!.textContent).toBe("Board 4");
    api.sync.mockClear();
    await hold(document.querySelector("#result-1_0")!);
    await waitFor(() => expect(api.sync).toHaveBeenCalledWith(7, [expect.objectContaining({ pairing: 4, result: "1-0" })]));
    expect((await el("#next-board")).textContent).toBe("Next: 1");
  });

  it("opens the next board by itself once switched on, and remembers the switch", async () => {
    show([board(1, 1), board(2, 2)]);
    fireEvent.click(await el("#board-1"));
    fireEvent.click(await el("#go-on"));
    await hold(document.querySelector("#result-1_0")!);
    await waitFor(() => expect(document.querySelector(".sheet h2")?.textContent).toBe("Board 2"));
    // Which board this is, and which one just went in, are both said.
    expect(document.querySelector("#just-entered")!.textContent).toBe("Board 1: 1-0");
    await waitFor(() => expect(JSON.parse(phone.storage.data.get("manubrium.phone.v1")!).nextBoard).toBe(true));
    await hold(document.querySelector("#result-0_1")!);
    // The last one: nothing left to open.
    await waitFor(() => expect(document.querySelector(".sheet")).toBeNull());
    expect(document.querySelector("#next-board")).toBeNull();
    phone.storage.data.delete("manubrium.phone.v1");
  });

  it("offers to pair the next round when the last result is in", async () => {
    const next = { number: 2, blocker: null, warnings: [] } as unknown as Tournament["next_round"];
    show([board(1, 1, { result: "1-0" })], { next_round: next });
    fireEvent.click(await el("#chip-pair"));
    await el("#pair-next");
    cleanup();
    show([board(1, 1)], { next_round: next });
    await el("#board-1");
    expect(document.querySelector("#chip-pair")).toBeNull();
  });

  it("comes back from another tab as it was left, and drops an answer that lands after it is gone", async () => {
    const kept = new Map<string, unknown>();
    const { api, view } = show([board(1, 1, { result: "1-0" }), board(2, 2)], {}, kept);
    fireEvent.click(await el("#filter-open"));
    view.unmount();
    api.round.mockImplementation(() => new Promise<Round>(() => undefined));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} kept={kept} />);
    // Drawn at once, before the server has said anything.
    expect(numbers()).toEqual(["2"]);
    expect(document.querySelector("#filter-open")!.getAttribute("aria-pressed")).toBe("true");
    cleanup();

    localStorage.clear();
    let answer: (r: Round) => void = () => undefined;
    api.round.mockImplementation(() => new Promise<Round>((resolve) => (answer = resolve)));
    const late = render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);
    late.unmount();
    await soon();
    answer(round([board(1, 1)]));
    await soon();
    expect(Object.keys(localStorage).filter((k) => k.startsWith("manubrium.round"))).toEqual([]);
  });

  it("does not ask for the round again when the queue is only sent after the screen is gone", async () => {
    const { api, view } = show([board(1, 1), board(2, 2)]);
    let sent: () => void = () => undefined;
    api.sync.mockImplementation((_id: number, entries: { cid: string }[]) => new Promise((resolve) => (sent = () => resolve(entries.map((e) => ({ cid: e.cid, status: "ok" }))))));
    fireEvent.click(await el("#board-1"));
    await hold(document.querySelector("#result-1_0")!);
    await waitFor(() => expect(api.sync).toHaveBeenCalled());
    view.unmount();
    await soon();
    localStorage.clear();
    api.round.mockClear();
    sent();
    await soon();
    expect(api.round).not.toHaveBeenCalled();
    expect(Object.keys(localStorage).filter((k) => k.startsWith("manubrium.round"))).toEqual([]);
  });

  it("puts the board beside the list on a tablet, and the list stays usable", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("760px"), addEventListener: () => undefined, removeEventListener: () => undefined }));
    show([board(1, 1), board(2, 2)]);
    expect((await el("#round-pane")).textContent).toContain("Tap a board");
    fireEvent.click(await el("#board-1"));
    expect(document.querySelector(".pane h2")!.textContent).toBe("Board 1");
    expect(document.querySelector(".sheet-backdrop")).toBeNull();
    fireEvent.click(await el("#board-2"));
    expect(document.querySelector(".pane h2")!.textContent).toBe("Board 2");
    expect(document.querySelector("#board-2")!.className).toContain("selected");
    // A half-written incident is over the list, not beside it: no other board can be tapped away under it.
    fireEvent.click(screen.getByText("Log an incident", { selector: ".pane .btn" }));
    await el(".sheet-backdrop #incident-note");
  });
});

describe("the current round comes from the server", () => {
  // A round robin of three, paired in one go, with round 1 still playing:
  // the server marks round 1 `latest`, not round 3.
  const roundRobin = () => ({ ...tournament("owner"), paired_rounds: 3 });

  it("opens on the round the server marks current, not the last paired one", async () => {
    const api = fakeApi(round([]));
    api.round.mockImplementation(async (_id: number, number: number) =>
      round([board(number * 10, 1)], { number, latest: number === 1 }),
    );
    render(<RoundScreen ctx={ctxWith(api)} t={roundRobin()} reloadTournament={async () => undefined} />);
    await el("#board-10");
    expect(screen.getByText("Round 1")).toBeTruthy();
  });

  it("opens on the last paired round for a server that marks that one", async () => {
    const api = fakeApi(round([]));
    api.round.mockImplementation(async (_id: number, number: number) =>
      round([board(number * 10, 1)], { number, latest: number === 3 }),
    );
    render(<RoundScreen ctx={ctxWith(api)} t={roundRobin()} reloadTournament={async () => undefined} />);
    await el("#board-30");
    expect(screen.getByText("Round 3")).toBeTruthy();
    expect(api.round).not.toHaveBeenCalledWith(7, 2);
  });

  it("offers pairing and undoing on the last paired round only", async () => {
    const api = fakeApi(round([]));
    api.round.mockImplementation(async (_id: number, number: number) =>
      round([board(number * 10, 1)], { number, latest: number === 1 }),
    );
    render(<RoundScreen ctx={ctxWith(api)} t={roundRobin()} reloadTournament={async () => undefined} />);
    await el("#board-10");
    fireEvent.click(await el("#desk-actions"));
    await screen.findByText("Not public");
    expect(screen.queryByText("Next round")).toBeNull();
  });

  it("still offers them on the last paired round when the server marks another current", async () => {
    const api = fakeApi(round([]));
    api.round.mockImplementation(async (_id: number, number: number) =>
      round([board(number * 10, 1)], { number, latest: number === 1 }),
    );
    render(<RoundScreen ctx={ctxWith(api)} t={roundRobin()} reloadTournament={async () => undefined} />);
    await el("#board-10");
    await goTo(3);
    await el("#board-30");
    fireEvent.click(await el("#desk-actions"));
    await screen.findByText("Next round");
  });
});

describe("currentRound", () => {
  const marked = (current: number) => async (n: number) => ({ latest: n === current });

  it("walks down from the last paired round to the one marked latest", async () => {
    const asked: number[] = [];
    const fetch = async (n: number) => {
      asked.push(n);
      return marked(2)(n);
    };
    expect(await currentRound(fetch, 4)).toBe(2);
    expect(asked).toEqual([4, 3, 2]);
  });

  it("is the last paired round when the server marks that one, or none, or cannot be asked", async () => {
    expect(await currentRound(marked(4), 4)).toBe(4);
    expect(await currentRound(marked(0), 4)).toBe(4);
    expect(await currentRound(async () => Promise.reject(new OfflineError()), 4)).toBe(4);
    expect(await currentRound(marked(1), 0)).toBe(0);
  });
});

describe("a slow answer for another round", () => {
  it("is not drawn under this round's header, and entries carry the round shown", async () => {
    const api = fakeApi(round([]));
    let release: (r: Round) => void = () => undefined;
    api.round.mockImplementation((_id: number, number: number) =>
      number === 2
        ? new Promise<Round>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(round([board(11, 1)], { number: 1, latest: false })),
    );
    render(<RoundScreen ctx={ctxWith(api)} t={{ ...tournament("owner"), paired_rounds: 2 }} reloadTournament={async () => undefined} />);

    await goTo(1);
    await el("#board-11");
    release(round([board(22, 1)], { number: 2 }));
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelector("#board-22")).toBeNull();
    expect(screen.getByText("Round 1")).toBeTruthy();

    fireEvent.click(document.querySelector("#board-11")!);
    await hold(await screen.findByText("1-0"));
    await waitFor(() => expect(api.sync).toHaveBeenCalledWith(7, [expect.objectContaining({ kind: "result", round: 1, pairing: 11 })]));
  });

  it("shows no boards under a new header while its answer is on the way", async () => {
    const api = fakeApi(round([]));
    api.round.mockImplementation((_id: number, number: number) =>
      number === 1 ? new Promise<Round>(() => undefined) : Promise.resolve(round([board(22, 1)], { number: 2 })),
    );
    render(<RoundScreen ctx={ctxWith(api)} t={{ ...tournament("owner"), paired_rounds: 2 }} reloadTournament={async () => undefined} />);
    await el("#board-22");
    await goTo(1);
    expect(screen.getByText("Round 1")).toBeTruthy();
    expect(document.querySelector("#board-22")).toBeNull();
  });
});

describe("a sheet with something typed in it", () => {
  it("asks before a tap beside it throws the text away, and keeps it on 'Keep it'", async () => {
    const closed = vi.fn();
    render(
      <Sheet title="Edit" onClose={closed} dirty>
        <input id="typed" defaultValue="" />
      </Sheet>,
    );
    fireEvent.input(document.querySelector("#typed")!, { target: { value: "half a note" } });
    fireEvent.click(document.querySelector(".sheet-backdrop")!);
    expect(closed).not.toHaveBeenCalled();
    await el("#discard-draft");
    fireEvent.click(document.querySelector("#discard-draft-keep")!);
    expect(document.querySelector("#discard-draft")).toBeNull();
    expect((document.querySelector("#typed") as HTMLInputElement).value).toBe("half a note");

    expect(goBack()).toBe(true);
    await el("#discard-draft");
    expect(closed).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector("#discard-draft-yes")!);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("closes at once when nothing was typed", () => {
    const closed = vi.fn();
    render(
      <Sheet title="Edit" onClose={closed} dirty={false}>
        <p>Empty</p>
      </Sheet>,
    );
    fireEvent.click(document.querySelector(".sheet-backdrop")!);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("guards a half-written incident", async () => {
    const api = fakeApi(round([board(1, 1)]));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("owner")} reloadTournament={async () => undefined} />);
    fireEvent.click(await el("#log-incident"));
    fireEvent.click(document.querySelector(".sheet-backdrop")!);
    expect(document.querySelector("#incident-note")).toBeNull(); // nothing typed: gone at once

    fireEvent.click(await el("#log-incident"));
    fireEvent.input(await el("#incident-note"), { target: { value: "clock stopped" } });
    fireEvent.click(document.querySelector(".sheet-backdrop")!);
    await el("#discard-draft");
    fireEvent.click(document.querySelector("#discard-draft-keep")!);
    expect((document.querySelector("#incident-note") as HTMLTextAreaElement).value).toBe("clock stopped");
    expect((document.querySelector("#incident-note") as HTMLTextAreaElement).maxLength).toBe(280);
  });
});

describe("1.2: the default time, scanning and a player's card", () => {
  const FF = ["1-0", "1/2-1/2", "0-1", "1-0FF", "0-1FF", "0-0FF"];
  const roundKey = "manubrium.defaulttime.v1.https://pairings.example#7#1";
  const card = {
    player: { id: 11, name: "White 1", title: null, rating: 2100, club: "KSK", federation: "BEL", status: "active", present: true, byes: [{ round: 4, kind: "half" }] },
    rank: 3,
    score: 1.5,
    games: [
      { round: 1, opponent: { id: 5, name: "Opp A", title: null, rating: 1900 }, colour: "w", result: "1" },
      { round: 2, opponent: { id: 6, name: "Opp B", title: "FM", rating: 2300 }, colour: "b", result: "½" },
    ],
  };

  it("lists a board with a player not checked in and, once the time is up, enters the forfeit after asking", async () => {
    phone.storage.data.set(roundKey, JSON.stringify({ start: Date.now() - 31 * 60_000, minutes: 30, cleared: [] }));
    const api = fakeApi(round([board(1, 1), board(2, 2)], { results: FF }));
    api.arrivals.mockResolvedValue([{ id: 11, present: false }]);
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);
    fireEvent.click(await el("#default-time"));
    await el("#dt-board-1");
    expect(document.querySelector("#dt-board-2")).toBeNull();
    fireEvent.click(await el("#dt-forfeit-1"));
    await hold(await el("#dt-forfeit-confirm-0-1FF"));
    await waitFor(() => expect(api.sync).toHaveBeenCalledWith(7, [expect.objectContaining({ kind: "result", pairing: 1, result: "0-1FF" })]));
  });

  it("starts the clock with the minutes typed, and asks for a reminder when the phone is set to", async () => {
    phone.storage.data.set("manubrium.phone.v1", JSON.stringify({ remindDefaultTime: true }));
    const api = fakeApi(round([board(1, 1)], { results: FF }));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);
    fireEvent.click(await el("#default-time"));
    fireEvent.input(await el("#default-time-minutes"), { target: { value: "15" } });
    fireEvent.click(await el("#default-time-go"));
    await el("#default-time-left");
    await waitFor(() => expect(phone.reminders).toHaveLength(1));
    expect(JSON.parse(phone.storage.data.get(roundKey)!).minutes).toBe(15);
  });

  it("opens the board a scanned result slip names, and refuses another tournament's", async () => {
    const api = fakeApi(round([board(1, 1), board(2, 2)]));
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);
    phone.scanned = "OP1:B:7:1:2";
    fireEvent.click(await el("#scan-slip"));
    expect((await el("#result-white")).textContent).toBe("White 2");
    phone.scanned = "OP1:B:8:1:2";
    fireEvent.click(await el("#scan-slip"));
    await waitFor(() => expect(document.querySelector(".notice.error")).not.toBeNull());
  });

  it("on a relayed tournament opens a uid slip by uid (the laptop's tournament id too) and never an OP1 id", async () => {
    const U1 = "aaaaaaaaaaaaaaaaaaaaaaaa";
    const U2 = "bbbbbbbbbbbbbbbbbbbbbbbb";
    const api = fakeApi(round([board(1, 1, { uid: U1 }), board(2, 2, { uid: U2 })]));
    const t = { ...tournament("arbiter"), relay: { label: "laptop", since: null, last_seen_at: null, mirrored_at: null, hall: { urls: ["http://192.168.1.20:4748"], tournament_id: 3, seen_at: null, token: "oph1.x", expires_at: "2099-01-01T00:00:00Z" } } };
    const scan = async (text: string) => {
      cleanup();
      render(<RoundScreen ctx={ctxWith(api)} t={t} reloadTournament={async () => undefined} />);
      phone.scanned = text;
      fireEvent.click(await el("#scan-slip"));
    };
    await scan(`OP2:B:3:1:${U2.toUpperCase()}`);
    expect((await el("#result-white")).textContent).toBe("White 2");

    // The laptop's print with ids: board 1 on the laptop is not board 1 here.
    await scan("OP1:B:3:1:1");
    await waitFor(() => expect(document.querySelector(".notice.error")?.textContent).toContain("older print"));
    expect(document.querySelector("#result-white")).toBeNull();

    // A uid this round does not have: gone, not guessed.
    await scan("OP2:B:7:1:cccccccccccccccccccccccc");
    await waitFor(() => expect(document.querySelector(".notice.error")?.textContent).toContain("no longer in the round"));
    expect(document.querySelector("#result-white")).toBeNull();
  });

  it("shows a player's card from the result sheet: score, colours, byes and games", async () => {
    const api = fakeApi(round([board(1, 1)]));
    api.playerCard.mockResolvedValue(card);
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);
    fireEvent.click(await el("#board-1"));
    fireEvent.click(await el("#result-white"));
    await el("#player-card");
    expect(api.playerCard).toHaveBeenCalledWith(7, 11);
    expect(document.querySelector("#player-colours")!.textContent).toBe("WB");
    expect(document.querySelector("#player-score")!.textContent).toContain("1½");
    expect(document.querySelector("#player-byes")).not.toBeNull();
    expect(document.querySelectorAll("#player-games li")).toHaveLength(2);
    expect(document.querySelector("#player-missing")).toBeNull();
  });

  it("says when a player is not checked in, and opens from the standings too", async () => {
    const api = fakeApi(round([]));
    api.standings.mockResolvedValue({ tiebreaks: [], rows: [{ rank: 1, player: p(11, "White 1"), points: 1.5, tiebreaks: {} }] });
    api.playerCard.mockResolvedValue({ ...card, player: { ...card.player, present: false } });
    render(<StandingsScreen ctx={ctxWith(api)} t={tournament("owner")} />);
    fireEvent.click(await el("#standings-player-11"));
    await el("#player-missing");
  });
});

describe("1.2: a board seen playing leaves the default-time list", () => {
  it("takes it off by hand before the time is up", async () => {
    const api = fakeApi(round([board(1, 1)], { results: ["1-0", "0-1", "1-0FF", "0-1FF", "0-0FF"] }));
    api.arrivals.mockResolvedValue([{ id: 12, present: false }]);
    render(<RoundScreen ctx={ctxWith(api)} t={tournament("arbiter")} reloadTournament={async () => undefined} />);
    fireEvent.click(await el("#default-time"));
    fireEvent.click(await el("#dt-clear-1"));
    await waitFor(() => expect(document.querySelector("#dt-board-1")).toBeNull());
    expect(JSON.parse(phone.storage.data.get("manubrium.defaulttime.v1.https://pairings.example#7#1")!).cleared).toEqual([1]);
  });
});

describe("1.2: this phone - theme and app lock", () => {
  it("keeps the theme picked, and turns the lock on only with a code typed twice", async () => {
    const { PhoneSettings } = await import("./PhoneSettings");
    render(<PhoneSettings />);
    fireEvent.click(await el("#theme-paper"));
    await waitFor(() => expect(phone.storage.data.get("manubrium.theme.v1")).toBe("paper"));
    expect(document.documentElement.dataset.theme).toBe("paper");

    fireEvent.click(await el("#app-lock-on"));
    fireEvent.input(await el("#lock-code-new"), { target: { value: "2468" } });
    fireEvent.input(await el("#lock-code-again"), { target: { value: "2469" } });
    expect((document.querySelector("#lock-code-save") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(await el("#lock-code-again"), { target: { value: "2468" } });
    fireEvent.click(await el("#lock-code-save"));
    await waitFor(() => expect(JSON.parse(phone.storage.data.get("manubrium.lock.v1") ?? "{}").enabled).toBe(true));
    expect(phone.vault.data.get("manubrium.lock.code.v1")).toMatch(/\$/);
    await el("#app-lock-after");
  });

  it("opens with the right code and not with a wrong one", async () => {
    const { AppLock } = await import("./AppLock");
    const { storeCode } = await import("../lock");
    phone.storage.data.set("manubrium.lock.v1", JSON.stringify({ enabled: true, after: 5 }));
    await storeCode(phone.vault, "1357");
    render(
      <AppLock>
        <p id="inside">in</p>
      </AppLock>,
    );
    await el("#app-lock");
    expect(document.querySelector("#inside")).toBeNull();
    fireEvent.input(await el("#lock-code"), { target: { value: "1111" } });
    fireEvent.submit(await el("#lock-code-form"));
    await waitFor(() => expect(document.querySelector(".lock-wrong")).not.toBeNull());
    fireEvent.input(await el("#lock-code"), { target: { value: "1357" } });
    fireEvent.submit(await el("#lock-code-form"));
    await el("#inside");
  });
});

describe("a lock whose code cannot be read", () => {
  it("offers a reset that signs the servers out, keeps the outbox and takes a new code", async () => {
    const { AppLock } = await import("./AppLock");
    phone.storage.data.set("manubrium.lock.v1", JSON.stringify({ enabled: true, after: 5 }));
    phone.storage.data.delete("manubrium.lock.misses.v1");
    phone.storage.data.set("manubrium.outbox.v1", "[]");
    phone.vault.data.delete("manubrium.lock.code.v1");
    phone.vault.data.set("manubrium.servers.v1", JSON.stringify([{ base: "https://s.example", token: "t", label: "s.example", user: {}, info: {}, deviceId: 1, addedAt: "" }]));
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    render(<AppLock><p id="inside3">in</p></AppLock>);
    fireEvent.input(await el("#lock-code"), { target: { value: "1111" } });
    fireEvent.submit(await el("#lock-code-form"));
    await el("#lock-unreadable");
    // Not a miss: nothing was counted.
    expect(phone.storage.data.get("manubrium.lock.misses.v1")).toBeUndefined();
    fireEvent.click(await el("#lock-reset"));
    fireEvent.click(await el("#lock-reset-yes"));
    await el("#lock-reset-form");
    expect(JSON.parse(phone.vault.data.get("manubrium.servers.v1") ?? "[]")).toHaveLength(0);
    expect(phone.storage.data.get("manubrium.outbox.v1")).toBe("[]");
    expect(JSON.parse(phone.vault.data.get("manubrium.revoke.v1") ?? "[]")[0]).toMatchObject({ base: "https://s.example", token: "t" });
    fireEvent.input(await el("#lock-reset-code"), { target: { value: "2468" } });
    fireEvent.input(await el("#lock-reset-again"), { target: { value: "2469" } });
    expect((document.querySelector("#lock-reset-save") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(await el("#lock-reset-again"), { target: { value: "2468" } });
    fireEvent.submit(await el("#lock-reset-form"));
    await el("#inside3");
    expect(phone.vault.data.get("manubrium.lock.code.v1")).toMatch(/\$/);
    vi.unstubAllGlobals();
  });
});

describe("the app lock's cover", () => {
  it("covers the app when it stops being in front, keeps what was on screen, and lifts on return", async () => {
    const { AppLock } = await import("./AppLock");
    const { storeCode } = await import("../lock");
    phone.storage.data.set("manubrium.lock.v1", JSON.stringify({ enabled: true, after: 5 }));
    await storeCode(phone.vault, "1357");
    render(
      <AppLock>
        <p id="inside2">in</p>
      </AppLock>,
    );
    fireEvent.input(await el("#lock-code"), { target: { value: "1357" } });
    fireEvent.submit(await el("#lock-code-form"));
    await el("#inside2");
    expect(document.querySelector("#app-cover")).toBeNull();

    act(() => phone.active?.(false));
    await el("#app-cover");
    expect(document.querySelector("#inside2")).not.toBeNull();

    act(() => phone.active?.(true));
    await waitFor(() => expect(document.querySelector("#app-cover")).toBeNull());
    expect(document.querySelector("#inside2")).not.toBeNull();
  });

  it("remembers wrong codes across a restart", async () => {
    const { AppLock } = await import("./AppLock");
    const { storeCode } = await import("../lock");
    phone.storage.data.delete("manubrium.lock.misses.v1");
    phone.storage.data.set("manubrium.lock.v1", JSON.stringify({ enabled: true, after: 5 }));
    await storeCode(phone.vault, "1357");
    const first = render(<AppLock><p>in</p></AppLock>);
    for (let i = 0; i < 5; i++) {
      fireEvent.input(await el("#lock-code"), { target: { value: "1111" } });
      fireEvent.submit(await el("#lock-code-form"));
      await waitFor(() => expect(JSON.parse(phone.storage.data.get("manubrium.lock.misses.v1") ?? "{}").misses).toBe(i + 1));
    }
    first.unmount();
    render(<AppLock><p>in</p></AppLock>);
    await el("#app-lock");
    await waitFor(() => expect((document.querySelector("#lock-code-go") as HTMLButtonElement).disabled).toBe(true));
    fireEvent.input(await el("#lock-code"), { target: { value: "1357" } });
    await waitFor(() => expect(document.querySelector(".lock-wrong")).not.toBeNull());
    phone.storage.data.delete("manubrium.lock.misses.v1");
  });
});

describe("1.2: prizes under the standings", () => {
  const rows = [{ rank: 1, player: p(11, "White 1"), points: 1, tiebreaks: {} }];

  it("lists who gets what, provisional until the end, and opens the winner's card", async () => {
    const api = fakeApi(round([]));
    api.standings.mockResolvedValue({ tiebreaks: [], rows });
    api.prizes.mockResolvedValue({
      configured: true,
      final: false,
      currency: "EUR",
      paid: "250.00 EUR",
      tables: [
        { name: null, unclaimed: 1, awards: [{ place: "1", label: "1st", item: "", amount: "250.00 EUR", rank: 1, player: { id: 11, name: "White 1", title: null } }] },
        { name: "U1600", unclaimed: 0, awards: [{ place: "1", label: "", item: "Book", amount: "", rank: 4, player: { id: 12, name: "Black 1", title: null } }] },
      ],
    });
    api.playerCard.mockResolvedValue({ player: { id: 11, name: "White 1", status: "active", present: true }, rank: 1, score: 1, games: [] });
    render(<StandingsScreen ctx={ctxWith(api)} t={tournament("owner")} />);
    const list = await el("#prizes");
    expect(list.querySelectorAll(".prize-table")).toHaveLength(2);
    expect(list.textContent).toContain("250.00 EUR");
    expect(list.textContent).toContain("Book");
    await el("#prizes-provisional");
    fireEvent.click(list.querySelector("button.link")!);
    await el("#player-card");
  });

  it("shows nothing without prize money, or on a server that has no prize list", async () => {
    const api = fakeApi(round([]));
    api.standings.mockResolvedValue({ tiebreaks: [], rows });
    api.prizes.mockRejectedValue(new ApiError(404, "not_found", "Not found."));
    render(<StandingsScreen ctx={ctxWith(api)} t={tournament("owner")} />);
    await el("#standings");
    await waitFor(() => expect(api.prizes).toHaveBeenCalled());
    expect(document.querySelector("#prizes")).toBeNull();
  });
});
