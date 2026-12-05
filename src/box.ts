// The hall box itself (Alnasl), reached directly on the hall's network.
//
// Live board control through OpenPairings (LiveBoards.tsx) covers what
// travels as a command to a box that calls in. Setting a hall up does not:
// numbering by touch, table numbers, "which board is this?", the round and
// most repairs happen on the box. This talks to the box's phone API,
// `/api/phone/v1` (Alnasl's docs/phone-api.md). An Alnasl without it
// answers 404, and the app says so and offers the box's own web page.
//
// The rule for plain http is the one of src/link.ts: only to an address
// that cannot leave the building. The PIN is sent once, to the box, and is
// not kept; the token it answers is, in the vault.

import { OfflineError, type FetchLike } from "./api";
import { currentLanguage, t as tr } from "./i18n";
import { isLocalHost, isSharedAddress } from "./link";
import type { KeyValue } from "./queue";

/** The port an Alnasl box listens on when the address does not say. */
export const BOX_PORT = 4040;
export const BOX_KEY = "manubrium.box.v1";
const PREFIX = "/api/phone/v1";
const TIMEOUT_MS = 8000;

export interface BoxAddress {
  base: string;
  /** The one-time sign-in code, when the QR was an account's sign-in link. */
  code?: string;
  /** What was scanned or typed, as a link a browser can open. */
  page: string;
}

export type BoxAddressProblem = "empty" | "not_address" | "wifi" | "board_code" | "not_local";

/**
 * What an arbiter scans or types: the address in Setup's QR code
 * (`http://192.168.1.20:4040/`), an account's sign-in link
 * (`.../log-in/qr/<code>`), or just `192.168.1.20`.
 */
export function readBoxAddress(text: string): BoxAddress | { problem: BoxAddressProblem } {
  const raw = text.trim();
  if (!raw) return { problem: "empty" };
  if (/^WIFI:/i.test(raw)) return { problem: "wifi" };
  if (/#op(lt|lg|la|u)_/i.test(raw) || /\/api\/boards\/v1/.test(raw)) return { problem: "board_code" };
  if (/\s/.test(raw)) return { problem: "not_address" };

  const typed = !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  let url: URL;
  try {
    url = new URL(typed ? `http://${raw}` : raw);
  } catch {
    return { problem: "not_address" };
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || !url.hostname) return { problem: "not_address" };
  // A bare word is a typing slip, not a host.
  if (typed && !/[.:]/.test(raw) && url.hostname !== "localhost") return { problem: "not_address" };
  if (url.protocol === "http:" && (!isLocalHost(url.hostname) || isSharedAddress(url.hostname))) return { problem: "not_local" };
  if (typed && !url.port) url.port = String(BOX_PORT);

  const signIn = url.pathname.match(/^(.*)\/log-in\/qr\/([A-Za-z0-9_-]+)\/?$/);
  if (signIn) return { base: url.origin + signIn[1], code: signIn[2], page: url.href };
  // The path of the QR code is the page it was shown on; the box is its origin.
  return { base: url.origin, page: url.href };
}

// --- what the box says -----------------------------------------------------

export interface BoxInfo {
  api: number;
  name: string;
  version: string;
  sign_in: "pin" | "code";
}

export interface BoxBoard {
  id: number;
  name: string;
  table: number | null;
  serial: string | null;
  driver: string;
  enabled: boolean;
  tournament: number | null;
  linked: boolean;
  round: number | null;
  board_no: number | null;
  connected: boolean;
  state: string;
  flipped: boolean;
  fen: string | null;
  last_move: string | null;
  white_ms: number | null;
  black_ms: number | null;
  running: string | null;
  alarms: string[];
  alarm_detail: string | null;
  guessed_plies: number[];
  draft: { id: number; reason: string; from_ply: number | null; plies: number | null } | null;
  game_status: string | null;
  game_no: number | null;
  result: string | null;
  official: string | null;
  suggestion: string | null;
  paused: boolean;
  pairing_flag: string | null;
  move_missing: boolean;
  missing: { square: string; text: string; ack: boolean }[];
  start_wrong: { findings: string[]; startable: boolean } | null;
  no_clock: boolean;
  white: string | null;
  black: string | null;
  notes: string[];
}

export interface BoxGame {
  game_no: number;
  status: string;
  result: string | null;
  plies: number;
}

export interface BoxBoardDetail extends BoxBoard {
  plies: { san: string; flags: string[] }[];
  start_fen: string | null;
  games: BoxGame[];
}

export interface BoxPairing {
  board: number;
  label: string | null;
  white: string | null;
  black: string | null;
  result: string | null;
  board_id: number | null;
}

export interface BoxTournament {
  id: number;
  name: string;
  linked: boolean;
  round: number | null;
  remote_round: number | null;
  no_clock: boolean;
  pairings: BoxPairing[];
  changes: { board_no: number; was: (string | null)[]; now: (string | null)[] | null; adoptable: boolean }[];
  checks: { level: string; tone: string; text: string; board_id: number | null }[];
}

export interface BoxWalk {
  next: number;
  first: number;
  total: number;
  skipped: number[];
  done: { board_id: number; table: number; name: string; serial: string | null }[];
}

export interface BoxState {
  boards: BoxBoard[];
  tournaments: BoxTournament[];
  walk: BoxWalk | null;
  last_touch: { board_id: number; ms_ago: number } | null;
  may: { change: boolean; add_boards: boolean };
}

export interface BoxAnswer {
  ok?: boolean;
  message?: string;
  removed?: number;
  undo?: string;
  tournaments?: string[];
}

export interface BoxAlternatives {
  ply: number;
  from: number;
  to: number;
  current: string[];
  options: string[][];
}

export interface BoxPorts {
  serial: boolean;
  ports: { port: string; description: string; used_by: string | null }[];
}

export class BoxError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** `occupied`: the board that has the number now. */
    readonly by: string | null = null,
  ) {
    super(message);
  }
}

/** The address answers, and not with the phone API: an older Alnasl, or something else. */
export class NoBoxApi extends Error {}

export interface BoxClient {
  readonly base: string;
  info(): Promise<BoxInfo>;
  signIn(secret: { pin: string } | { code: string }): Promise<string>;
  signOut(): Promise<void>;
  state(): Promise<BoxState>;
  board(id: number): Promise<BoxBoardDetail>;
  alternatives(id: number, ply: number): Promise<BoxAlternatives>;
  ports(): Promise<BoxPorts>;
  boardAction(id: number, action: string, body?: Record<string, unknown>): Promise<BoxAnswer>;
  tournamentAction(id: number, action: string, body?: Record<string, unknown>): Promise<BoxAnswer>;
  hallAction(action: string, body?: Record<string, unknown>): Promise<BoxAnswer>;
}

/** The sentence for a refusal: the box's own where it has one, else this app's. */
function refusal(status: number, data: Record<string, unknown>): BoxError {
  const code = typeof data.error === "string" ? data.error : "unknown";
  const by = typeof data.by === "string" ? data.by : null;
  const said = typeof data.message === "string" && data.message ? data.message : null;
  const own =
    status === 401
      ? tr("box.err.signed_out")
      : code === "not_found"
        ? tr("box.err.gone")
        : code === "occupied"
          ? tr("box.err.occupied", { name: by ?? "?" })
          : tr("box.err.refused", { code });
  return new BoxError(status, code, said ?? own, by);
}

export function boxClient(base: string, token: string | null, fetchImpl: FetchLike = fetch): BoxClient {
  async function call<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      // The box speaks English and Dutch; anyone else reads English.
      "Accept-Language": currentLanguage() === "nl" ? "nl" : "en",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const init: RequestInit = { method, headers };
    // The box takes a change only when it says it is JSON, body or none.
    if (method !== "GET") {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body ?? {});
    }

    let response: Response;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS);
      });
      response = await Promise.race([fetchImpl(base + PREFIX + path, init), late]);
    } catch {
      throw new OfflineError(tr("box.err.unreachable"));
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 204) return {} as T;
    // An Alnasl without the phone API answers its address with a 404, in JSON or not.
    if (response.status === 404 && path === "") throw new NoBoxApi(tr("box.err.no_api"));
    let data: Record<string, unknown> | null = null;
    try {
      data = JSON.parse(await response.text());
    } catch {
      data = null;
    }
    if (!data || typeof data !== "object") throw new NoBoxApi(tr("box.err.no_api"));
    if (!response.ok) throw refusal(response.status, data);
    return data as T;
  }

  return {
    base,
    async info() {
      const info = await call<BoxInfo & { app?: string }>("GET", "");
      if (info.app !== "alnasl" || typeof info.api !== "number") throw new NoBoxApi(tr("box.err.no_api"));
      return info;
    },
    signIn: async (secret) => (await call<{ token: string }>("POST", "/session", secret)).token,
    signOut: async () => {
      await call("DELETE", "/session");
    },
    state: () => call("GET", "/state"),
    board: (id) => call("GET", `/boards/${id}`),
    alternatives: (id, ply) => call("GET", `/boards/${id}/alternatives?ply=${ply}`),
    ports: () => call("GET", "/ports"),
    boardAction: (id, action, body) => call("POST", `/boards/${id}/${action}`, body),
    tournamentAction: (id, action, body) => call("POST", `/tournaments/${id}/${action}`, body),
    hallAction: (action, body) => call("POST", `/hall/${action}`, body),
  };
}

// --- the box this phone is signed in to ---------------------------------------

export interface SavedBox {
  base: string;
  name: string;
  token: string;
}

/** One box at a time, in the vault: a phone is in one hall. */
export function boxStore(kv: KeyValue) {
  return {
    async get(): Promise<SavedBox | null> {
      const raw = await kv.get(BOX_KEY);
      if (!raw) return null;
      try {
        const box = JSON.parse(raw) as Partial<SavedBox>;
        if (typeof box.base !== "string" || typeof box.token !== "string" || !box.token) return null;
        // Storage can be edited, and the rule for plain http holds on every load.
        const checked = readBoxAddress(box.base);
        if ("problem" in checked) return null;
        return { base: box.base, token: box.token, name: typeof box.name === "string" ? box.name : "Alnasl" };
      } catch {
        return null;
      }
    },
    set: (box: SavedBox) => kv.set(BOX_KEY, JSON.stringify(box)),
    clear: () => kv.set(BOX_KEY, ""),
  };
}

/** Boards in the order they are walked: by table, the ones without a number last. */
export function byTable<T extends { table: number | null; name: string }>(boards: T[]): T[] {
  return [...boards].sort((a, b) => (a.table ?? Infinity) - (b.table ?? Infinity) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}
