// The OpenPairings Manubrium API, v1 (`/api/manubrium/v1`, documented in
// OpenPairings' docs/manubrium.md, "Full app"). Plain fetch: on a phone,
// Capacitor routes it through the native HTTP stack (CapacitorHttp in
// capacitor.config.ts); in a browser it is the browser's, which is how the
// bundle is developed against a local server.

import { normaliseServer } from "./link";
import { t as tr } from "./i18n";
import { hallCapable, hallPath, hallRoutes, HALL_TIMEOUT_MS, readHall, type HallRoutes, type RelayHall } from "./hall";
import { KeyMemory, RelayedWrite, relayCommandOf, type Relay, type RelayCommand, type WriteRequest } from "./relay";

export type Role = "owner" | "editor" | "arbiter";
export type Capability = "results" | "incidents" | "pair" | "publish" | "players" | "standings" | "settings";

export interface ServerInfo { name: string; version: string; api: number; desktop: boolean }
export interface Device { id: number; name: string | null; platform: string | null }
export interface UserInfo { email: string; name: string | null }

export type TournamentStatus = "setup" | "running" | "finished";

/** One line of `GET /tournaments`, and what `POST /tournaments` answers. */
export interface TournamentLine {
  id: number;
  name: string;
  role: Role;
  status: TournamentStatus;
  start_date: string | null;
  end_date: string | null;
  city: string | null;
  rounds_count: number | null;
  paired_rounds: number;
}

export interface Warning { id: string; confirm: boolean; message: string }

/**
 * One tournament (`GET /tournaments/:id`). Not a TournamentLine with extras:
 * its dates and city live in `settings`, and the server sends them nowhere else.
 */
export interface Tournament extends Omit<TournamentLine, "start_date" | "end_date" | "city"> {
  can: Capability[];
  read_only: boolean;
  archived: boolean;
  handed_off: boolean;
  pairing_system: string;
  team: boolean;
  rounds: { number: number; publish_level: number; missing_results: number }[];
  next_round: { number: number; blocker: string | null; warnings: Warning[] } | null;
  settings: Record<string, unknown>;
  /** The kinds of requested bye this tournament takes, for a player's byes. */
  bye_kinds?: { id: string; label: string }[];
  /** The public page on OpenResults, when the tournament is published there. */
  openresults_url?: string | null;
  /** A team tournament's board layout (newer servers only; absent means "teams"). */
  team_board_layout?: TeamBoardLayout;
  /** Run from a laptop through the cloud relay (contract revision 6); null or absent when not. */
  relay?: Relay | null;
}

/**
 * How a team match's boards are laid out, on the desk, in print and here:
 * each team on its own side on every board, or White on the left on every
 * board. The tournament says which; the three must never disagree.
 */
export type TeamBoardLayout = "teams" | "white_left";

/** What `GET /tournament-options` offers a new tournament. */
export interface TournamentOptions {
  systems: { id: string; label: string }[];
  player_sources: { id: string; label: string }[];
  defaults: Record<string, unknown>;
}

/** A new tournament, as `POST /tournaments` takes it. */
export interface NewTournament {
  name: string;
  start_date: string | null;
  end_date: string | null;
  city: string | null;
  venue: string | null;
  system: string;
  rounds_count: number | null;
  time_control: string | null;
  federation: string | null;
  rated: boolean;
}

/**
 * A row as a request names it (contract revision 8): its uid when the
 * server gave one, which both copies of a relayed tournament understand,
 * or this server's id.
 */
export type Ref = number | string;

export function refOf(row: { id: number; uid?: string | null }): Ref {
  return row.uid || row.id;
}

/** Whether a request's ref names this row, whichever copy the row came from. */
export function sameRow(ref: Ref | null | undefined, row: { id: number; uid?: string | null } | null | undefined): boolean {
  if (ref === null || ref === undefined || !row) return false;
  return typeof ref === "string" ? ref === row.uid : ref === row.id;
}

export interface BoardPlayer { id: number; uid?: string; name: string; title: string | null; rating: number | null; score: number }

export interface Board {
  id: number;
  /** The row on every copy of the tournament (contract revision 8; absent from older servers). */
  uid?: string;
  /** Null for a board with a fixed table and no number; `label` is what to show. */
  board: number | null;
  label: string;
  white: BoardPlayer | null;
  black: BoardPlayer | null;
  bye: boolean;
  /** One seat empty and no bye: the board waits for a player or a bye. */
  vacant?: boolean;
  /** Both seats empty: only a last board left so can be removed. */
  empty?: boolean;
  result: string;
  clearable: boolean;
  /** Entered on a Manubrium Lite phone (`/m`): waiting for the arbiter's word, or confirmed. */
  phone?: { by: string; state: "unconfirmed" | "confirmed"; at: string } | null;
  /** What the board in the hall (Alnasl) reports. Shown, never entered. */
  board_report?: BoardReport | null;
}

/** The box's state of the game: set up and untouched, under way, or over. There is no "playing". */
export type BoardStatus = "waiting" | "live" | "finished";

export interface BoardReport {
  status: BoardStatus;
  result: string | null;
  mismatch: boolean;
  /** FULL moves, not plies: the number of the move the game has reached. */
  moves_count: number;
  updated_at: string;
}

export interface PoolEntry { player: BoardPlayer; type: string | null; absent: boolean }

export interface Round {
  number: number;
  uid?: string;
  latest: boolean;
  publish_level: number;
  boards: Board[];
  byes: { player: BoardPlayer; type: string }[];
  /** Everyone not on a board, and why: what a seat is filled from. */
  pool?: PoolEntry[];
  /** Whether hand edits are open on this round, and the MPA PIBE recorded for it. */
  /** `discardable`: the hand edits can still be undone (absent from older servers: no). */
  hand_edits?: { open: boolean; pibe: string | null; discardable?: boolean };
  results: string[];
  /** A team event's matches (newer servers only). Absent: the flat board list is all there is. */
  matches?: Match[];
}

// A team event, as matches (contract revision 4).

export interface MatchTeam { id: number; uid?: string; name: string; short_name: string | null }

/** One of a match's boards: which of the round's boards, and where the first-named team sits. */
export interface MatchBoard {
  /** The pairing id: the `id` of one of the round's boards. */
  id: number;
  uid?: string;
  /** The board within the match, from 1. */
  number: number;
  /** The first-named team has White on this board. */
  a_white: boolean;
}

export type MatchDecision = "forfeit_a" | "forfeit_b" | "double_forfeit" | "match_score";
export type MatchSide = "a" | "b";

export interface Match {
  id: number;
  /** The row on every copy of the tournament (contract revision 8; absent from older servers). */
  uid?: string;
  number: number | null;
  team_a: MatchTeam;
  /** Null for the round's bye. */
  team_b: MatchTeam | null;
  bye: boolean;
  boards: MatchBoard[];
  game_points: { a: number; b: number };
  /** Null until every board has a result. */
  match_points: { a: number | null; b: number | null } | null;
  /** Every board has a result and no postponed game is left. */
  complete: boolean;
  /** Settled as a whole at the desk, not on its boards. */
  decision: MatchDecision | null;
  /** Whether each side's line-up for the round is confirmed. */
  lineups: { a: boolean; b: boolean; confirmed: boolean };
}

// One match in full, the teams and what happens in the middle of an event
// (contract revision 5). The server decides everything here; `can` says
// which of a match's actions apply now, and the phone shows only those.

export interface PlayerBrief { id: number; uid?: string; name: string; title: string | null; rating: number | null }

/** A line-up: a player id per board, board 1 first, null for an empty seat. */
export type Seats = (number | null)[];

/** A line-up as it is sent, its players named by uid where the server gave one. */
export type SeatRefs = (Ref | null)[];

export interface LineupRosterPlayer {
  id: number;
  uid?: string;
  name: string;
  title: string | null;
  rating: number | null;
  /** The place in the roster's board order. */
  order: number;
  /** May play this round: active, not absent for it, started. */
  available: boolean;
}

/** What a plug-in's regulations make of a line-up. A finding never blocks a save. */
export interface LineupFinding {
  severity: "violation" | "warning";
  team: MatchSide | null;
  board: number | null;
  rule: string;
  message: string;
  penalty: string | null;
}

/** Null when no plug-in checks the line-ups; an empty list when they were checked and nothing was found. */
export type LineupFindings = LineupFinding[] | null;

export interface MatchLineup {
  /** `ticks`: tick who sits out, the roster in board order fills the boards. `selects`: a player per board. */
  mode: "ticks" | "selects";
  /** An empty seat is a player not entered, not a forfeit. */
  optional: boolean;
  free_order: boolean;
  boards: number;
  a: Seats;
  b: Seats;
  /** What the rosters would seat: where a reset goes. */
  default_a: Seats;
  default_b: Seats;
  roster_a: LineupRosterPlayer[];
  roster_b: LineupRosterPlayer[];
  findings: LineupFindings;
}

export interface MatchCan {
  lineups: boolean;
  unconfirm_a: boolean;
  unconfirm_b: boolean;
  swap_home: boolean;
  decide: boolean;
  double_forfeit: boolean;
  withdraw_decision: boolean;
  score: boolean;
  clear_score: boolean;
}

/** One team match in full: the round's match row and what the match page knows besides. */
export interface MatchDetail extends Match {
  round: number;
  /** `a`: the first-named team is at home (league-style colours). */
  home: "a" | null;
  match_score: { a: number; b: number } | null;
  /** Null for a bye. */
  lineup: MatchLineup | null;
  can: MatchCan;
}

/** A line-up as it is sent: a player per board, or who sits out. */
export type LineupsBody = { a: SeatRefs; b: SeatRefs } | { out: { a: Ref[]; b: Ref[] } };

export type MatchDecisionKind = "forfeit_a" | "forfeit_b" | "double_forfeit";

/** The answer to every change of a match: the round as it now is, and the match in full. */
export interface MatchChange { round: Round; match: MatchDetail }

export interface RosterPlayer {
  id: number;
  uid?: string;
  name: string;
  title: string | null;
  rating: number | null;
  federation: string | null;
  /** The place in the team's board order; 1 is the top board. */
  order: number;
  status: "active" | "withdrawn" | "expelled";
  /** The next round to pair could seat this player. */
  plays_next: boolean;
}

/** A team of a team event, with its roster in board order. */
export interface EventTeam {
  id: number;
  /** The row on every copy of the tournament (contract revision 8; absent from older servers). */
  uid?: string;
  name: string;
  short_name: string | null;
  number: number | null;
  captain: string | null;
  /** Owner and editors only. */
  captain_contact?: string | null;
  club: string | null;
  series: string | null;
  rating: number | null;
  /** The first round the team no longer plays; null while it is in the event. */
  withdrawn_from_round: number | null;
  /** Rounds the team sits out as a team; it plays every other one. */
  rounds: { round: number; status: "absent" | "half_bye" }[];
  roster: RosterPlayer[];
}

/** One match of a team, from that team's side. */
export interface TeamMatchLine {
  round: number;
  match_id: number;
  /** Null for a bye. */
  opponent: MatchTeam | null;
  bye: boolean;
  game_points: number;
  opponent_game_points: number | null;
  match_points: number | null;
  complete: boolean;
}

export interface TeamDetail { team: EventTeam; matches: TeamMatchLine[] }

export type TeamRoundStatus = "plays" | "absent" | "half_bye";

export interface TeamStandingRow {
  rank: number;
  team: { id: number; uid?: string; name: string; short_name: string | null; series: string | null };
  mp: number;
  gp: number;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  /** Postponed boards still to be played: counted as draws until they are. */
  pending_boards: number;
  annulled: boolean;
  withdrawn_from_round: number | null;
  tiebreaks: Record<string, number | null>;
}

export interface TeamPlayerRow {
  rank: number;
  player: PlayerBrief;
  team: MatchTeam | null;
  games: number;
  points: number;
  percentage: number | null;
}

export interface TeamStandings {
  /** The score ranked by first: match points, or game points where the competition does. */
  primary: "MP" | "GP";
  rounds_paired: number;
  series: string[];
  tiebreaks: { code: string; name: string }[];
  rows: TeamStandingRow[];
  players: TeamPlayerRow[];
}

export interface BoardPrizeRow {
  rank: number;
  player: PlayerBrief;
  team: MatchTeam | null;
  /** Boards with a result, forfeits included. */
  games: number;
  /** Games actually played. */
  played: number;
  points: number;
  percentage: number | null;
  performance: number | null;
}

export interface BoardPrizes {
  min_games: number;
  default_min_games: number;
  boards: { board: number; rows: BoardPrizeRow[] }[];
}

/** One hand edit, as `POST /rounds/:n/edits` takes it. */
export type HandEdit =
  | { kind: "swap"; a: Ref; b: Ref }
  | { kind: "vacate"; player: Ref; bye_type?: string }
  | { kind: "bye"; pairing: Ref }
  | { kind: "fill"; pairing: Ref; player: Ref }
  | { kind: "pool_pair"; a: Ref; b: Ref; board?: number }
  | { kind: "pool_bye"; player: Ref }
  | { kind: "bye_pair"; pairing: Ref; player: Ref }
  | { kind: "delete"; pairing: Ref };

/**
 * A hand edit with its boards and players named by uid, where the round
 * gives one (contract revision 8): the same edit on the laptop and the cloud.
 */
export function editRefs(edit: HandEdit, round: Pick<Round, "boards" | "byes" | "pool">): HandEdit {
  const players = new Map<Ref, Ref>();
  const pairings = new Map<Ref, Ref>();
  for (const b of round.boards) {
    if (b.uid) pairings.set(b.id, b.uid);
    for (const p of [b.white, b.black]) if (p?.uid) players.set(p.id, p.uid);
  }
  for (const p of [...round.byes.map((x) => x.player), ...(round.pool ?? []).map((x) => x.player)]) if (p.uid) players.set(p.id, p.uid);
  const out: Record<string, unknown> = { ...edit };
  for (const k of ["a", "b", "player"] as const) if (k in edit) out[k] = players.get((edit as Record<string, Ref>)[k]) ?? (edit as Record<string, Ref>)[k];
  if ("pairing" in edit) out.pairing = pairings.get(edit.pairing) ?? edit.pairing;
  return out as HandEdit;
}

/** The settings a phone may change (`PATCH /settings`), by field. */
export type SettingsChange = Partial<{
  rounds_count: number;
  tiebreaks: string[];
  time_control: string;
  chief_arbiter: string;
  deputy_arbiter: string;
  venue: string;
  city: string;
  bye_value: number;
  ask_bye_type: boolean;
  shared_places: boolean;
}>;

export interface StandingRow {
  rank: string | number | null;
  player: { id: number; uid?: string; name: string; title: string | null; rating: number | null } | null;
  points: number | null;
  tiebreaks: Record<string, number | null>;
}

export interface Standings {
  tiebreaks: { code: string; name: string }[];
  rows: StandingRow[];
  /** Points count every result entered; tie-breaks only rounds up to this one, the complete ones (newer servers only). */
  tiebreaks_through?: number;
  rounds_paired?: number;
}

export interface Player {
  id: number;
  /** The row on every copy of the tournament (contract revision 8; absent from older servers). */
  uid?: string;
  name: string;
  title: string | null;
  sex: string | null;
  federation: string | null;
  club: string | null;
  birth_year: number | null;
  fide_id: number | null;
  fide_rating: number | null;
  national_rating: number | null;
  rating: number | null;
  pairing_number: number | null;
  start_round: number | null;
  status: "active" | "withdrawn" | "expelled";
  absent: boolean;
  absent_rounds: number[];
  /** Checked in at the hall. */
  present?: boolean;
  /** Requested byes, by round. */
  byes?: Bye[];
}

export interface Bye { round: number; kind: string }

/** One game on a player's card, from the player's side. */
export interface CardGame {
  round: number;
  /** Null for a bye. */
  opponent: { id: number; name: string; title: string | null; rating: number | null } | null;
  colour: "w" | "b" | null;
  /** As the printed card says it: "1", "½", "0", "1FF", "0FF", "1 bye", "½ bye", "0 bye", "*", "". */
  result: string;
}

/** `GET /players/:pid/card`: one player, for anyone on the tournament. */
export interface PlayerCard {
  player: Player;
  rank: string | number | null;
  score: number;
  games: CardGame[];
}

/** `GET /arrivals`: who is checked in. */
export interface Arrival { id: number; present: boolean }

/** One prize won: the place ("3", or "3-5" when shared), what it pays, who. */
export interface PrizeAward {
  place: string;
  label: string;
  item: string;
  /** Formatted by the server ("250.00 EUR"); empty for a prize without money. */
  amount: string;
  rank: string | number | null;
  player: { id: number; name: string; title: string | null };
}

/** `GET /prizes`: who gets what, from the current standings (desk roles). */
export interface Prizes {
  configured: boolean;
  /** False while rounds, results or postponed games are still to come. */
  final: boolean;
  currency: string;
  paid: string;
  /** The general table (name null) and the categories, in priority order. */
  tables: { name: string | null; unclaimed: number; awards: PrizeAward[] }[];
}

/** One hit from `GET /player-search`: a player on the FIDE or a national list. */
export interface SearchHit {
  source: string;
  fide_id: number | null;
  national_id: string | number | null;
  name: string;
  federation: string | null;
  title: string | null;
  sex: string | null;
  birth_year: number | null;
  fide_rating: number | null;
  national_rating: number | null;
  club: string | null;
  already_in: boolean;
}

/** Where a player added from a list comes from. */
export type PlayerSource = { source: "fide"; fide_id: number } | { source: string; national_id: string | number };

/** A hall board's link to the tournament (Alnasl). */
export interface BoardLink {
  id: number;
  kind: string;
  label: string | null;
  reach: string | null;
  created_at: string;
  last_seen_at: string | null;
}

export interface Incident {
  id: number;
  /** The row on every copy of the tournament (contract revision 8; absent from older servers). */
  uid?: string;
  round: number;
  board: number | null;
  kind: string;
  note: string;
  white: string | null;
  black: string | null;
  occurred_at: string;
  by: string | null;
  has_photo: boolean;
}

export interface ResultEntry {
  cid: string;
  kind: "result";
  round: number;
  /** The board: by uid where the round gave one, so the same entry goes to the laptop or the cloud. */
  pairing: Ref;
  board: number | null;
  white: Ref | null;
  black: Ref | null;
  result: string;
  expected: string;
}

export interface IncidentEntry {
  cid: string;
  kind: "incident";
  round: number;
  /** Every incident names its board: the server refuses one without as `no_board`. */
  pairing: Ref;
  board?: number | null;
  type: string;
  note: string;
  at?: string;
  /** A JPEG, base64, without the `data:` prefix. */
  photo?: string;
}

export type Entry = ResultEntry | IncidentEntry;

export interface EntryAnswer {
  cid: string | null;
  /** `pending`: a relayed tournament; the laptop has not decided yet. Keep it and ask again. */
  status: "saved" | "refused" | "retry" | "pending";
  reason: string | null;
  message: string | null;
  /** A refused conflict only: what the board holds now ("" for no result); null when the server no longer knows. */
  current?: string | null;
}

// Several arbiters on one tournament (contract revision 3).

/** Another arbiter with the tournament open, at a desk or in the app. */
export interface TeamPerson {
  id: number;
  label: string;
  initials: string;
  device: "desk" | "phone";
  page: string;
  round: number | null;
  entering_results: boolean;
  /** Entering results in the round this phone said it was looking at. */
  entering_here: boolean;
}

export interface Team {
  others: TeamPerson[];
  heartbeat_seconds: number;
}

export interface HandoverNote {
  id: number;
  body: string;
  round: number | null;
  pinned: boolean;
  resolved: boolean;
  author: string | null;
  created_at: string;
}

export interface HistoryEntry {
  id: number;
  /** `row-N`, the same on both copies of a relayed tournament; null for a change only the desk can undo (revision 8). */
  uid?: string | null;
  who: string;
  at: string;
  text: string;
  undo: { status: "none" | "ok" | "refused"; reason: string | null };
}

export interface BoardHistory {
  title: string;
  entries: HistoryEntry[];
}



export type HallApp = "polis" | "nunki";
export type HallPrintWhat = "pairings" | "placecards" | "both" | "standings" | "playerlist" | "slips";
export type HallCanned = "silence" | "phones" | "seats" | "results" | "arbiter";
export const HALL_MINUTES = [1, 2, 5, 10, 15, 20, 30] as const;
export const HALL_PRINT_WHATS: HallPrintWhat[] = ["pairings", "placecards", "both", "standings", "playerlist", "slips"];
export const HALL_CANNED: HallCanned[] = ["silence", "phones", "seats", "results", "arbiter"];
export const HALL_TEXT_MAX = 300;

export interface HallCountdown { round: number; seconds_left: number }

/** A print station or an announcer joined to the tournament (`GET /hall`). */
export interface HallDevice {
  app: HallApp;
  id: number;
  name: string;
  room: string;
  online: boolean;
  last_seen_at: string | null;
}

export interface Hall {
  /** The hall apps switched on for the owner's account. Empty: nobody to command. */
  apps: HallApp[];
  devices: HallDevice[];
  round: number | null;
  countdown: HallCountdown | null;
}

/** What a hall command answers: how many online devices it went to (0 is an answer, not a failure). */
export interface HallSent { sent_to: number; round?: number | null; countdown?: HallCountdown | null }
/** The things a server can push to this phone (`GET /push`). */
export type PushEvent = "round_paired" | "round_published" | "phone_result" | "incident" | "board_alarm" | "coarbiter_result" | "default_time";
export const PUSH_EVENTS: PushEvent[] = ["round_paired", "round_published", "phone_result", "incident", "board_alarm", "coarbiter_result", "default_time"];
export type PushPlatform = "apns" | "fcm";
export type PushEnvironment = "production" | "sandbox";

export interface PushRegistration { platform: PushPlatform; environment: PushEnvironment; events: PushEvent[]; tag: string }

/** Whether the server can push at all, to which platforms, and what this phone registered. */
export interface PushStatus {
  available: boolean;
  platforms: { apns: boolean; fcm: boolean };
  events: PushEvent[];
  registration: PushRegistration | null;
}

export interface PushRegister { platform: PushPlatform; token: string; environment?: PushEnvironment; events?: PushEvent[]; tag?: string }
/** PUT /push/live-activity-start: the token, and the strings the server draws a started activity with. */
export interface LiveActivityStart { token: string; environment?: PushEnvironment; tag?: string; title?: string; format?: string; complete?: string }

// --- Live board control (the hall's boards, through OpenPairings) ---------
// What the boxes (Alnasl) report about every physical board, and the
// commands the arbiter sends them. The phone never talks to a box: it asks
// OpenPairings, and the box fetches the command when it next calls in.

/** A box behind one of the tournament's board codes. */
export interface LiveBox {
  link_id: number;
  name: string;
  version: string | null;
  last_seen_at: string | null;
  /** The box called within the last 30 seconds. */
  online: boolean;
  tables_at: string;
}

/** The pairing the board's game is, as OpenPairings knows it. `result` is the ARBITER's. */
export interface LivePairing {
  id: number;
  round: number;
  board: number | null;
  label: string;
  white: string | null;
  black: string | null;
  result: string | null;
}

export interface LiveDraft {
  id: number;
  reason?: string | null;
  from_ply?: number;
  plies?: number;
}

export type LiveSide = "white" | "black" | "none";

/** One physical board, as its box last reported it. */
export interface LiveTable {
  link_id: number;
  board: number;
  name: string;
  table: number | null;
  serial: string | null;
  connected: boolean;
  last_seen: string | null;
  /** The box's last report is older than 90 seconds. */
  stale: boolean;
  /** live, waiting, finished, no_signal, unlinked, out_of_sync, clock_alarm, recovered, guessed, paused, or something newer. */
  state: string;
  flipped: boolean;
  alarms: string[];
  alarm_detail: string | null;
  draft: LiveDraft | null;
  guessed_plies: number[];
  fen: string | null;
  last_move: string | null;
  white_ms: number | null;
  black_ms: number | null;
  running: LiveSide | null;
  /** When the report arrived: the running clock counts down from here. */
  clock_at: string;
  round: number | null;
  board_no: number | null;
  game: string | null;
  pairing: LivePairing | null;
  /** What the board saw (its latest game report), never entered by itself. */
  board_result: string | null;
  plies: number;
}

export type BoardCommandKind =
  | "accept_result"
  | "confirm_guess"
  | "reject_guess"
  | "accept_draft"
  | "dismiss_draft"
  | "set_position"
  | "takeback"
  | "flip"
  | "link"
  | "unlink"
  | "restart"
  | "resync"
  | "finish";

export type BoardCommandState = "pending" | "sent" | "done" | "failed" | "expired";

export interface BoardCommand {
  id: number;
  kind: string;
  link_id: number | null;
  board: number | null;
  game: string | null;
  args: Record<string, unknown>;
  state: BoardCommandState | string;
  error: string | null;
  detail: string | null;
  created_at: string;
  sent_at: string | null;
  done_at: string | null;
  expires_at: string | null;
  by: string | null;
}

/** What `POST live-boards/commands` takes. */
export type BoardCommandRequest =
  | { kind: "accept_result"; game: string }
  | { kind: Exclude<BoardCommandKind, "accept_result">; link_id: number; board: number; game?: string; args: Record<string, unknown> };

export interface LiveBoards {
  poll_seconds: number;
  round: number | null;
  boxes: LiveBox[];
  tables: LiveTable[];
  /** The tournament's most recent commands, newest first. */
  commands: BoardCommand[];
}

/** The moves of a game as the board last reported them, for the sheet. */
export interface LiveGame {
  game: string;
  status: string;
  result: string | null;
  moves: string[];
  move_clocks: (number | null)[];
  white_ms: number | null;
  black_ms: number | null;
  running: LiveSide | null;
  start_fen: string | null;
  /** How many moves were reconstructed from the board's memory. */
  reconstructed: number;
  /** How many moves are guessed. */
  guessed: number;
  reported_at: string | null;
}

export interface Connected { token: string; device: Device; user: UserInfo; server: ServerInfo }

/** The server said no, with a code and a sentence for the person holding the phone. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** The request never got an answer: no network, or the server is not there. */
export class OfflineError extends Error {
  constructor(message = tr("api.no_connection")) {
    super(message);
  }
}

/**
 * The server wants a question answered first (`409 needs_acknowledgement`):
 * the ids to send back in `acknowledged`, and what the desk's dialog would
 * show. Null for any other error.
 */
export function needsAcknowledgement(error: unknown): {
  confirm: string[];
  summary?: string;
  warnings: string[];
  checker?: { checked: boolean; line: string | null; missing: string[]; added: string[]; warnings: string[] };
} | null {
  if (!(error instanceof ApiError) || error.code !== "needs_acknowledgement") return null;
  const b = error.body;
  return {
    confirm: Array.isArray(b.confirm) ? (b.confirm as string[]) : [],
    summary: typeof b.summary === "string" ? b.summary : undefined,
    warnings: Array.isArray(b.warnings) ? (b.warnings as string[]) : [],
    checker: (b.checker as never) ?? undefined,
  };
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const PREFIX = "/api/manubrium/v1";

/** Upper bound on a single cloud request so a half-open socket never stalls polling or outbox flushes. */
export const CLOUD_TIMEOUT_MS = 12_000;

/** What a client does with the relay's answers; see src/relay.ts. */
export interface ClientOptions {
  /** The Idempotency-Key of each write, kept while its answer is missing. */
  keys?: KeyMemory;
  /** A write went to the laptop instead (a relayed tournament): keep it, and ask about it. */
  onCommand?: (tournament: number, command: RelayCommand, request: WriteRequest) => void | Promise<void>;
  /** Where relayed tournaments' laptops answer in the hall (src/hall.ts); the app's one by default. */
  routes?: HallRoutes;
}

const isWrite = (method: string) => method !== "GET" && method !== "HEAD";
const tournamentOf = (path: string): number | null => {
  const m = /^\/tournaments\/(\d+)(?:\/|$)/.exec(path);
  return m ? Number(m[1]) : null;
};
/** `GET /tournaments/:id` itself: where the hall path comes from. */
const tournamentRead = (method: string, path: string): number | null => {
  const m = /^\/tournaments\/(\d+)$/.exec(path);
  return method === "GET" && m ? Number(m[1]) : null;
};

/** One key memory for the whole app: a lost answer on any screen is the same write again. */
export const writeKeys = new KeyMemory();

/** An answer, read but not yet judged: the same judging for either path. */
interface Answer {
  status: number;
  data: Record<string, unknown>;
}

/** Waits for `fetch`, at most `ms`. A timeout is no answer, like no network. */
async function fetchWithin(fetchImpl: FetchLike, url: string, init: RequestInit, ms: number): Promise<Response> {
  const abort = typeof AbortController === "function" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort?.abort();
      reject(new Error("timeout"));
    }, ms);
  });
  try {
    return await Promise.race([fetchImpl(url, abort ? { ...init, signal: abort.signal } : init), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The body as JSON; null when it is not (a proxy's page, a captive portal). */
async function bodyOf(response: Response): Promise<Record<string, unknown> | null> {
  if (response.status === 204) return {};
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The laptop, on the hall's network: each address in turn, all of them
 * within one short wait. Null when it gave no answer worth keeping and the
 * cloud is to be asked instead: no answer in time, a refused pass (401), a
 * route that is the cloud's (409 cloud_only), a failure of its own (5xx),
 * something that is not the API. Any other answer is the desk's.
 */
async function viaHall(
  fetchImpl: FetchLike,
  routes: HallRoutes,
  base: string,
  tournament: number,
  hall: RelayHall,
  method: string,
  path: string,
  body: unknown,
  key: string | null,
): Promise<Answer | null> {
  const headers: Record<string, string> = { accept: "application/json", authorization: `Bearer ${hall.token}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (key) headers["idempotency-key"] = key;
  const started = Date.now();
  for (const url of routes.urls(base, tournament)) {
    const left = HALL_TIMEOUT_MS - (Date.now() - started);
    if (left <= 0) break;
    let response: Response;
    let data: Record<string, unknown> | null;
    try {
      response = await fetchWithin(
        fetchImpl,
        url + PREFIX + hallPath(path, hall),
        { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
        left,
      );
      data = await bodyOf(response);
    } catch {
      continue;
    }
    if (response.status === 401) {
      routes.refused(base, tournament);
      return null;
    }
    if (response.status === 409 && data?.error === "cloud_only") return null;
    // A command the laptop has not seen may still be waiting in the cloud's inbox.
    if (response.status === 404 && /\/commands\/[^/]+$/.test(path)) return null;
    if (response.status >= 500 || data === null) {
      routes.missed(base, tournament);
      return null;
    }
    routes.reached(base, tournament, url);
    return { status: response.status, data };
  }
  routes.missed(base, tournament);
  return null;
}

async function call<T>(
  fetchImpl: FetchLike,
  base: string,
  token: string | null,
  method: string,
  path: string,
  body?: unknown,
  options: ClientOptions & { key?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";

  // Every write carries a key, so the same write sent twice is one command:
  // also on the laptop first and the cloud after, or the other way round.
  const request: WriteRequest = body === undefined ? { method, path } : { method, path, body };
  const keys = options.keys ?? writeKeys;
  const routes = options.routes ?? hallRoutes;
  const write = isWrite(method) && token !== null;
  const key = write ? (options.key ?? keys.keyFor(base, request)) : null;
  if (key) headers["idempotency-key"] = key;

  const tournament = token !== null ? tournamentOf(path) : null;
  // A pass that ran out: the next read of the tournament brings a new one.
  if (tournament !== null && tournamentRead(method, path) === null && routes.wantsRefresh(base, tournament)) {
    void call(fetchImpl, base, token, "GET", `/tournaments/${tournament}`, undefined, options).catch(() => undefined);
  }
  const hall = tournament !== null && hallCapable(method, path, body) ? routes.get(base, tournament) : null;

  const cloud = async (): Promise<Answer> => {
    let response: Response;
    try {
      response = await fetchWithin(
        fetchImpl,
        base + PREFIX + path,
        {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        CLOUD_TIMEOUT_MS,
      );
    } catch (error) {
      throw new OfflineError(error instanceof Error && error.message ? tr("api.no_connection_detail", { detail: error.message }) : undefined);
    }
    const data = await bodyOf(response);
    // A proxy's HTML error page, a captive portal: not the API answering.
    if (data === null) {
      if (key) keys.answered(base, request);
      if (!response.ok) throw new ApiError(response.status, "not_api", tr("api.not_openpairings", { status: response.status }));
      throw new ApiError(response.status, "not_api", tr("api.not_json"));
    }
    if (hall && tournament !== null) routes.cloud(base, tournament);
    return { status: response.status, data };
  };

  let answer: Answer | null = null;
  if (hall && tournament !== null) {
    // Writes always try the laptop first: a second or two is worth the
    // shorter road. Reads too, unless it did not answer a moment ago; then
    // the cloud first, and the laptop only if the cloud cannot be reached.
    if (write || !routes.quiet(base, tournament)) {
      answer = await viaHall(fetchImpl, routes, base, tournament, hall, method, path, body, key);
    } else {
      try {
        answer = await cloud();
      } catch (error) {
        if (!(error instanceof OfflineError)) throw error;
        answer = await viaHall(fetchImpl, routes, base, tournament, hall, method, path, body, key);
        if (!answer) throw error;
      }
    }
  }
  answer ??= await cloud();
  if (key) keys.answered(base, request);

  const { status, data } = answer;
  // The cloud no longer knows this phone (only the cloud answers 401 here:
  // the laptop's 401 is about the pass, and goes round). Its passes go too.
  if (status === 401 && token !== null) routes.forgetServer(base);
  if (status === 204) return undefined as T;

  // The tournament says where its laptop answers in the hall, or that it does not.
  const read = tournamentRead(method, path);
  if (read !== null && token !== null && status === 200) {
    const relay = (data.tournament as { relay?: { hall?: unknown } | null } | undefined)?.relay;
    routes.set(base, read, readHall(relay?.hall), data.tournament);
  }

  // A relayed tournament: the write went to the laptop. 202 while it decides;
  // 200 when the laptop answered at once (the hall path) or a resend finds
  // it already answered.
  const command = write && tournament !== null && (status === 202 || status === 200) ? relayCommandOf(data) : null;
  if (command && tournament !== null) {
    await options.onCommand?.(tournament, command, request);
    throw new RelayedWrite(tournament, command, request);
  }

  if (status < 200 || status >= 300) {
    const code = typeof data.error === "string" ? data.error : `http_${status}`;
    const message = typeof data.message === "string" ? data.message : tr("api.answered", { status });
    throw new ApiError(status, code, message, data);
  }

  return data as T;
}

/** Trades a connect code for this phone's token. */
export function connect(
  server: string,
  secret: string,
  device: { name: string; platform: string },
  fetchImpl: FetchLike = fetch,
): Promise<Connected> {
  const base = normaliseServer(server);
  return call<Connected>(fetchImpl, base, null, "POST", "/connect", { secret, ...device });
}

export interface Client {
  me(): Promise<{ device: Device; user: UserInfo; server: ServerInfo }>;
  signOut(): Promise<void>;
  tournaments(): Promise<TournamentLine[]>;
  tournament(id: number): Promise<Tournament>;
  round(id: number, n: number): Promise<Round>;
  sync(id: number, entries: Entry[]): Promise<EntryAnswer[]>;
  clear(id: number, n: number, pairing: Ref, expected: string): Promise<void>;
  pair(id: number, acknowledged?: string[]): Promise<Round>;
  unpair(id: number, n: number): Promise<void>;
  publish(id: number, n: number, level: 0 | 1 | 2 | 3): Promise<number>;
  standings(id: number): Promise<Standings>;
  incidents(id: number, round?: number): Promise<Incident[]>;
  players(id: number): Promise<Player[]>;
  createPlayer(id: number, player: Partial<Player> & { name: string }): Promise<Player>;
  updatePlayer(id: number, playerId: Ref, changes: Record<string, unknown>, acknowledged?: string[]): Promise<Player>;
  edit(id: number, n: number, edit: HandEdit, acknowledged?: string[]): Promise<Round>;
  finishEdits(id: number, n: number, acknowledged?: string[]): Promise<{ pibe: string | null; round: Round }>;
  discardEdits(id: number, n: number): Promise<Round>;
  confirmResult(id: number, n: number, pairing: Ref, expected: string): Promise<void>;
  rejectResult(id: number, n: number, pairing: Ref, expected: string): Promise<void>;
  updateSettings(id: number, settings: SettingsChange): Promise<Record<string, unknown>>;
  attachPhoto(id: number, incident: Ref, jpegBase64: string): Promise<Incident>;
  updateIncident(id: number, incident: Ref, changes: { kind?: string; note?: string }): Promise<Incident>;
  deleteIncident(id: number, incident: Ref): Promise<void>;
  photo(id: number, incident: Ref): Promise<Blob>;
  tournamentOptions(): Promise<TournamentOptions>;
  /** The new tournament as a line of the list; `tournament()` has the rest. */
  createTournament(tournament: NewTournament): Promise<TournamentLine>;
  searchPlayers(id: number, q: string, source: string): Promise<SearchHit[]>;
  addPlayerFrom(id: number, from: PlayerSource): Promise<Player>;
  setByes(id: number, playerId: Ref, byes: Bye[], acknowledged?: string[]): Promise<Player | null>;
  boardLinks(id: number): Promise<BoardLink[]>;
  createBoardLink(id: number, label?: string): Promise<{ link: BoardLink; code: string }>;
  revokeBoardLink(id: number, linkId: number): Promise<void>;
  hall(id: number): Promise<Hall>;
  hallPrint(id: number, what: HallPrintWhat): Promise<HallSent>;
  hallCountdown(id: number, minutes: number): Promise<HallSent>;
  hallCancelCountdown(id: number): Promise<HallSent>;
  hallAnnounce(id: number, what: { canned: HallCanned } | { text: string }): Promise<HallSent>;
  /** One player's card; open to arbiters, unlike `players()`. */
  playerCard(id: number, playerId: Ref): Promise<PlayerCard>;
  /** Who is checked in; open to arbiters. */
  arrivals(id: number): Promise<Arrival[]>;
  /** The prize list; the desk roles, like the standings. */
  prizes(id: number): Promise<Prizes>;
  pushStatus(): Promise<PushStatus>;
  registerPush(push: PushRegister): Promise<PushStatus>;
  unregisterPush(): Promise<void>;
  /** `follows` (contract revision 10): "tournament" keeps one activity across rounds; an older server ignores it. */
  putLiveActivity(id: number, activity: { round: number; token: string; environment?: PushEnvironment; follows?: "round" | "tournament" }): Promise<void>;
  deleteLiveActivity(id: number): Promise<void>;
  /** The push-to-start token (iOS 17.2+, revision 10): the server may start the activity again once iOS ended it. */
  putLiveActivityStart(start: LiveActivityStart): Promise<void>;
  deleteLiveActivityStart(): Promise<void>;
  setDefaultTime(id: number, round: number, at: string): Promise<void>;
  cancelDefaultTime(id: number, round: number): Promise<void>;

  /** Confirms one side's line-up of a team match (or both) as it stands; answers the round. */
  confirmLineup(id: number, n: number, match: Ref, side: MatchSide | "both"): Promise<Round>;
  /** Confirms every line-up of the round that still waits; answers the round. */
  confirmLineups(id: number, n: number): Promise<Round>;

  /** One team match in full: line-ups, rosters, findings, and what this account may do to it. */
  match(id: number, n: number, match: Ref): Promise<MatchDetail>;
  /** Saves both line-ups (a player per board, or who sits out); a side that changed counts as confirmed. */
  setLineups(id: number, n: number, match: Ref, lineups: LineupsBody): Promise<MatchChange>;
  /** What a plug-in's regulations make of line-ups not saved yet. Writes nothing. */
  checkLineups(id: number, n: number, match: Ref, lineups: LineupsBody): Promise<LineupFindings>;
  /** Both line-ups back to the rosters', both provisional again. */
  resetLineups(id: number, n: number, match: Ref): Promise<MatchChange>;
  /** Takes a confirmation back: that side is provisional again. */
  unconfirmLineup(id: number, n: number, match: Ref, side: MatchSide | "both"): Promise<MatchChange>;
  /** League-style colours: the away team becomes the home team. */
  swapHome(id: number, n: number, match: Ref): Promise<MatchChange>;
  /** Settles the match as a whole: a forfeit to one team, or a double forfeit. */
  decideMatch(id: number, n: number, match: Ref, decision: MatchDecisionKind, acknowledged?: string[]): Promise<MatchChange>;
  withdrawDecision(id: number, n: number, match: Ref): Promise<MatchChange>;
  /** Decides a match nobody sits at by its score, in boards. */
  setMatchScore(id: number, n: number, match: Ref, score: { a: number; b: number }): Promise<MatchChange>;
  clearMatchScore(id: number, n: number, match: Ref): Promise<MatchChange>;
  /** The teams in draw order, rosters in board order; open to arbiters. */
  teams(id: number): Promise<EventTeam[]>;
  teamDetail(id: number, team: Ref): Promise<TeamDetail>;
  /** The team leaves from round `fromRound` on; its open matches are forfeited to the opponents. */
  withdrawTeam(id: number, team: Ref, fromRound: number, acknowledged?: string[]): Promise<TeamDetail>;
  reinstateTeam(id: number, team: Ref): Promise<TeamDetail>;
  /** What the team does in a round not yet paired. */
  setTeamRound(id: number, team: Ref, round: number, status: TeamRoundStatus): Promise<TeamDetail>;
  /** A player of the tournament onto the team's roster, at the bottom of its board order. */
  addTeamPlayer(id: number, team: Ref, player: Ref): Promise<TeamDetail>;
  removeTeamPlayer(id: number, team: Ref, player: Ref): Promise<TeamDetail>;
  teamStandings(id: number): Promise<TeamStandings>;
  /** The board prizes; `minGames` absent means the desk's default. */
  boardPrizes(id: number, minGames?: number): Promise<BoardPrizes>;

  /** A heartbeat: this phone has the tournament open at `round`; answers who else does. */
  team(id: number, round: number | null): Promise<Team>;
  /** The open handover notes, pinned first. */
  notes(id: number): Promise<HandoverNote[]>;
  createNote(id: number, note: { body: string; round?: number | null; pinned?: boolean }): Promise<HandoverNote>;
  updateNote(id: number, noteId: number, changes: { body?: string; round?: number | null; pinned?: boolean; resolved?: boolean }): Promise<HandoverNote>;
  /** Who changed a board's result, with whether each change can be undone. */
  boardHistory(id: number, n: number, pairing: Ref): Promise<BoardHistory>;
  /** Undoes one result change; the server's sentence, or an ApiError `undo_refused` with the reason. */
  undo(id: number, n: number, pairing: Ref, entry: Ref): Promise<string>;

  liveBoards(id: number): Promise<LiveBoards>;
  liveGame(id: number, game: string): Promise<LiveGame>;
  sendBoardCommand(id: number, command: BoardCommandRequest): Promise<BoardCommand>;
  boardCommand(id: number, commandId: number): Promise<BoardCommand>;

  /** Where a relayed write stands (contract revision 7): 202 pending, 200 answered. */
  relayCommand(id: number, cid: string): Promise<RelayCommand>;
  /** A relayed write again, as it was or with the desk's question answered, under a new key. */
  resend(request: WriteRequest): Promise<unknown>;
}

export function client(base: string, token: string, fetchImpl: FetchLike = fetch, options: ClientOptions = {}): Client {
  const req = <T>(method: string, path: string, body?: unknown) => call<T>(fetchImpl, base, token, method, path, body, options);
  const t = (id: number) => `/tournaments/${id}`;

  return {
    me: () => req("GET", "/me"),
    signOut: () => req("DELETE", "/me"),
    tournaments: async () => (await req<{ tournaments: TournamentLine[] }>("GET", "/tournaments")).tournaments,
    tournament: async (id) => (await req<{ tournament: Tournament }>("GET", t(id))).tournament,
    round: async (id, n) => (await req<{ round: Round }>("GET", `${t(id)}/rounds/${n}`)).round,
    sync: async (id, entries) => (await req<{ results: EntryAnswer[] }>("POST", `${t(id)}/sync`, { entries })).results,
    clear: async (id, n, pairing, expected) => {
      await req("POST", `${t(id)}/rounds/${n}/boards/${pairing}/clear`, { expected });
    },
    pair: async (id, acknowledged = []) => (await req<{ round: Round }>("POST", `${t(id)}/rounds`, { acknowledged })).round,
    unpair: (id, n) => req("DELETE", `${t(id)}/rounds/${n}`),
    publish: async (id, n, level) =>
      (await req<{ publish_level: number }>("PUT", `${t(id)}/rounds/${n}/publish`, { level })).publish_level,
    standings: async (id) => (await req<{ standings: Standings }>("GET", `${t(id)}/standings`)).standings,
    incidents: async (id, round) =>
      (await req<{ incidents: Incident[] }>("GET", `${t(id)}/incidents${round ? `?round=${round}` : ""}`)).incidents,
    players: async (id) => (await req<{ players: Player[] }>("GET", `${t(id)}/players`)).players,
    createPlayer: async (id, player) => (await req<{ player: Player }>("POST", `${t(id)}/players`, { player })).player,
    updatePlayer: async (id, playerId, changes, acknowledged = []) =>
      (await req<{ player: Player }>("PATCH", `${t(id)}/players/${playerId}`, { player: changes, acknowledged })).player,
    edit: async (id, n, edit, acknowledged = []) =>
      (await req<{ round: Round }>("POST", `${t(id)}/rounds/${n}/edits`, { edit, acknowledged })).round,
    finishEdits: (id, n, acknowledged = []) => req("POST", `${t(id)}/rounds/${n}/edits/finish`, { acknowledged }),
    discardEdits: async (id, n) => (await req<{ round: Round }>("POST", `${t(id)}/rounds/${n}/edits/discard`, {})).round,
    confirmResult: async (id, n, pairing, expected) => {
      await req("POST", `${t(id)}/rounds/${n}/boards/${pairing}/confirm`, { expected });
    },
    rejectResult: async (id, n, pairing, expected) => {
      await req("POST", `${t(id)}/rounds/${n}/boards/${pairing}/reject`, { expected });
    },
    updateSettings: async (id, settings) =>
      (await req<{ settings: Record<string, unknown> }>("PATCH", `${t(id)}/settings`, { settings })).settings,
    attachPhoto: async (id, incident, jpegBase64) =>
      (await req<{ incident: Incident }>("POST", `${t(id)}/incidents/${incident}/photo`, { photo: jpegBase64 })).incident,
    updateIncident: async (id, incident, changes) =>
      (await req<{ incident: Incident }>("PATCH", `${t(id)}/incidents/${incident}`, changes)).incident,
    deleteIncident: async (id, incident) => {
      await req("DELETE", `${t(id)}/incidents/${incident}`);
    },
    tournamentOptions: () => req("GET", "/tournament-options"),
    createTournament: async (tournament) => (await req<{ tournament: TournamentLine }>("POST", "/tournaments", { tournament })).tournament,
    searchPlayers: async (id, q, source) => {
      const query = new URLSearchParams({ q, source }).toString();
      return (await req<{ results: SearchHit[] }>("GET", `${t(id)}/player-search?${query}`)).results;
    },
    addPlayerFrom: async (id, from) => (await req<{ player: Player }>("POST", `${t(id)}/players`, { player: { from } })).player,
    setByes: async (id, playerId, byes, acknowledged = []) =>
      (await req<{ player?: Player } | undefined>("PUT", `${t(id)}/players/${playerId}/byes`, acknowledged.length ? { byes, acknowledged } : { byes }))
        ?.player ?? null,
    boardLinks: async (id) => (await req<{ links: BoardLink[] }>("GET", `${t(id)}/board-links`)).links,
    createBoardLink: (id, label) => req("POST", `${t(id)}/board-links`, label ? { link: { label } } : {}),
    revokeBoardLink: async (id, linkId) => {
      await req("DELETE", `${t(id)}/board-links/${linkId}`);
    },
    hall: (id) => req("GET", `${t(id)}/hall`),
    hallPrint: (id, what) => req("POST", `${t(id)}/hall/print`, { what }),
    hallCountdown: (id, minutes) => req("POST", `${t(id)}/hall/countdown`, { minutes }),
    hallCancelCountdown: (id) => req("POST", `${t(id)}/hall/countdown`, { cancel: true }),
    hallAnnounce: (id, what) => req("POST", `${t(id)}/hall/announce`, what),
    playerCard: async (id, playerId) => (await req<{ card: PlayerCard }>("GET", `${t(id)}/players/${playerId}/card`)).card,
    arrivals: async (id) => (await req<{ arrivals: Arrival[] }>("GET", `${t(id)}/arrivals`)).arrivals,
    prizes: async (id) => (await req<{ prizes: Prizes }>("GET", `${t(id)}/prizes`)).prizes,
    pushStatus: async () => (await req<{ push: PushStatus }>("GET", "/push")).push,
    registerPush: async (push) => (await req<{ push: PushStatus }>("PUT", "/push", { push })).push,
    unregisterPush: async () => {
      await req("DELETE", "/push");
    },
    putLiveActivity: async (id, activity) => {
      await req("PUT", `${t(id)}/live-activity`, { activity });
    },
    deleteLiveActivity: async (id) => {
      await req("DELETE", `${t(id)}/live-activity`);
    },
    putLiveActivityStart: async (start) => {
      await req("PUT", "/push/live-activity-start", { start });
    },
    deleteLiveActivityStart: async () => {
      await req("DELETE", "/push/live-activity-start");
    },
    setDefaultTime: async (id, round, at) => {
      await req("PUT", `${t(id)}/default-time`, { reminder: { round, at } });
    },
    cancelDefaultTime: async (id, round) => {
      await req("DELETE", `${t(id)}/default-time?round=${round}`);
    },

    confirmLineup: async (id, n, match, side) =>
      (await req<{ round: Round }>("POST", `${t(id)}/rounds/${n}/matches/${match}/lineups/confirm`, { side })).round,
    confirmLineups: async (id, n) => (await req<{ round: Round }>("POST", `${t(id)}/rounds/${n}/lineups/confirm`, {})).round,

    match: async (id, n, match) => (await req<{ match: MatchDetail }>("GET", `${t(id)}/rounds/${n}/matches/${match}`)).match,
    setLineups: (id, n, match, lineups) => req("PUT", `${t(id)}/rounds/${n}/matches/${match}/lineups`, lineups),
    checkLineups: async (id, n, match, lineups) =>
      (await req<{ findings: LineupFindings }>("POST", `${t(id)}/rounds/${n}/matches/${match}/lineups/check`, lineups)).findings,
    resetLineups: (id, n, match) => req("POST", `${t(id)}/rounds/${n}/matches/${match}/lineups/reset`),
    unconfirmLineup: (id, n, match, side) => req("POST", `${t(id)}/rounds/${n}/matches/${match}/lineups/unconfirm`, { side }),
    swapHome: (id, n, match) => req("POST", `${t(id)}/rounds/${n}/matches/${match}/home/swap`),
    decideMatch: (id, n, match, decision, acknowledged = []) =>
      req("PUT", `${t(id)}/rounds/${n}/matches/${match}/decision`, acknowledged.length ? { decision, acknowledged } : { decision }),
    withdrawDecision: (id, n, match) => req("DELETE", `${t(id)}/rounds/${n}/matches/${match}/decision`),
    setMatchScore: (id, n, match, score) => req("PUT", `${t(id)}/rounds/${n}/matches/${match}/score`, { a: score.a, b: score.b }),
    clearMatchScore: (id, n, match) => req("DELETE", `${t(id)}/rounds/${n}/matches/${match}/score`),
    teams: async (id) => (await req<{ teams: EventTeam[] }>("GET", `${t(id)}/teams`)).teams,
    teamDetail: (id, team) => req("GET", `${t(id)}/teams/${team}`),
    withdrawTeam: (id, team, fromRound, acknowledged = []) =>
      req("POST", `${t(id)}/teams/${team}/withdraw`, acknowledged.length ? { from_round: fromRound, acknowledged } : { from_round: fromRound }),
    reinstateTeam: (id, team) => req("POST", `${t(id)}/teams/${team}/reinstate`),
    setTeamRound: (id, team, round, status) => req("PUT", `${t(id)}/teams/${team}/rounds/${round}`, { status }),
    addTeamPlayer: (id, team, player) => req("PUT", `${t(id)}/teams/${team}/players/${player}`),
    removeTeamPlayer: (id, team, player) => req("DELETE", `${t(id)}/teams/${team}/players/${player}`),
    teamStandings: async (id) => (await req<{ standings: TeamStandings }>("GET", `${t(id)}/team-standings`)).standings,
    boardPrizes: async (id, minGames) =>
      (await req<{ board_prizes: BoardPrizes }>("GET", `${t(id)}/board-prizes${minGames === undefined ? "" : `?min_games=${minGames}`}`)).board_prizes,

    team: async (id, round) => (await req<{ team: Team }>("PUT", `${t(id)}/team`, { presence: { round } })).team,
    notes: async (id) => (await req<{ notes: HandoverNote[] }>("GET", `${t(id)}/notes`)).notes,
    createNote: async (id, note) => (await req<{ note: HandoverNote }>("POST", `${t(id)}/notes`, { note })).note,
    updateNote: async (id, noteId, changes) => (await req<{ note: HandoverNote }>("PATCH", `${t(id)}/notes/${noteId}`, { note: changes })).note,
    boardHistory: async (id, n, pairing) =>
      (await req<{ history: BoardHistory }>("GET", `${t(id)}/rounds/${n}/boards/${pairing}/history`)).history,
    undo: async (id, n, pairing, entry) =>
      (await req<{ message: string }>("POST", `${t(id)}/rounds/${n}/boards/${pairing}/history/${entry}/undo`)).message,

    liveBoards: (id) => req("GET", `${t(id)}/live-boards`),
    liveGame: (id, game) => req("GET", `${t(id)}/live-boards/games/${encodeURIComponent(game)}`),
    sendBoardCommand: async (id, command) => (await req<{ command: BoardCommand }>("POST", `${t(id)}/live-boards/commands`, command)).command,
    boardCommand: async (id, commandId) => (await req<{ command: BoardCommand }>("GET", `${t(id)}/live-boards/commands/${commandId}`)).command,
    relayCommand: async (id, cid) => {
      const answer = await req<unknown>("GET", `${t(id)}/commands/${encodeURIComponent(cid)}`);
      const command = relayCommandOf(answer);
      if (!command) throw new ApiError(200, "not_api", tr("api.not_json"));
      return command;
    },
    resend: (request) => {
      if (tournamentOf(request.path) === null || !isWrite(request.method)) throw new Error(`not a tournament's write: ${request.method} ${request.path}`);
      return call(fetchImpl, base, token, request.method, request.path, request.body, { ...options, key: crypto.randomUUID() });
    },
    photo: async (id, incident) => {
      // Not JSON: the JPEG itself, so not through `call`.
      let response: Response;
      try {
        response = await fetchWithin(
          fetchImpl,
          `${base}${PREFIX}${t(id)}/incidents/${incident}/photo`,
          {
            method: "GET",
            headers: { authorization: `Bearer ${token}`, accept: "image/jpeg" },
          },
          CLOUD_TIMEOUT_MS,
        );
      } catch {
        throw new OfflineError();
      }
      if (!response.ok) throw new ApiError(response.status, response.status === 404 ? "not_found" : `http_${response.status}`, tr("api.no_photo"));
      return response.blob();
    },
  };
}
