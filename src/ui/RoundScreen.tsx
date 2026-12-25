// Home: the round. Tap a board, tap a result. Results queue (they work
// without a signal); clearing, pairing, publishing, hand edits and the word
// on a Lite phone's result are online only.

import type { ComponentChildren } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { ApiError, OfflineError, refOf, sameRow, type Ref, type Board, type MatchSide, type Round, type Tournament } from "../api";
import type { Queued } from "../queue";
import { native, onResume, scanQr, storage, takePhoto } from "../platform";
import type { Ctx } from "./App";
import { describeError, Empty, Loading, Notice, Pane, resultLabel, ShareButton, Sheet, TopBar } from "./common";
import { t as tr } from "../i18n";
import { boardReportLabel, boardReportShort } from "../alnasl";
import { pairingsText } from "../share";
import { byeLabel } from "../byes";
import { refusalText } from "../queue";
import { pollDelay } from "../relay";
import { BoardEditSheet, FinishEdits, PoolPanel } from "./PairingEdits";
import { currentRound } from "../currentRound";
import { boardIn, boardOf, matchIn, parseScan, slipTarget } from "../scan";
import { DefaultTimeChip } from "./DefaultTime";
import { PlayerSheet } from "./PlayerSheet";
import { RoundPush } from "./Notifications";
import { ConflictNotice, NotesSheet, PinnedNotes, TeamFaces, useTeam } from "./Team";
import { HistorySheet } from "./History";
import { layoutOf, matchView } from "../matches";
import { ColourDot, LineupsBar, LineupSheet, MatchList } from "./Matches";
import { MatchSheet } from "./MatchSheet";
import { HoldButton } from "./HoldButton";
import { ago } from "../liveBoards";
import { watchForeground, type Foreground } from "../poll";
import { loadCachedRound, saveCachedRound } from "../roundCache";
import { filterRoundBoards, loadSector, saveSector, sectorScopeTournament, type SectorFilter } from "../sector";
import { SectorBar } from "./SectorBar";
import { useKept, type Kept } from "./kept";
import { useWide } from "../wide";
import { loadPhoneSettings, savePhoneSettings } from "../phoneSettings";

const MAIN_RESULTS = ["1-0", "1/2-1/2", "0-1"];
const publishLabels = (): string[] => [0, 1, 2, 3].map((n) => tr(`round.publish.${n}` as "round.publish.0"));
/** The incident kinds the app offers; the contract's incident.kind must know every one. */
export const incidentKinds = (): [string, string][] => [
  ["illegal_move", tr("incident.kind.illegal_move")],
  ["clock", tr("incident.kind.clock")],
  ["device", tr("incident.kind.device")],
  ["complaint", tr("incident.kind.complaint")],
  ["time_added", tr("incident.kind.time_added")],
  ["game_rewound", tr("incident.kind.game_rewound")],
  ["arbiter_call", tr("incident.kind.arbiter_call")],
  ["other", tr("incident.kind.other")],
];

/** Which boards the list shows: all, the ones without a result, or the ones the arbiter has to look at. */
type Show = "all" | "open" | "check";

/** How long "Board 17: 1-0" and its way to the next board stay up. */
const ENTERED_MS = 9000;

export function RoundScreen(props: {
  ctx: Ctx;
  t: Tournament;
  reloadTournament: () => Promise<void>;
  foreground?: Foreground;
  /** Where the arrow in the header goes; without it there is no arrow. */
  onBack?: () => void;
  /** What the tournament has to say above any of its tabs. */
  above?: ComponentChildren;
  /** What this screen remembers while another tab is on screen. */
  kept?: Kept;
}) {
  const { ctx, t, kept } = props;
  // The last paired round bounds the arrows; the round the server calls
  // current is where the screen opens. They differ in a round robin, where
  // every round is paired at once and the hall is still playing round 1.
  const latest = t.paired_rounds;
  const place = kept?.get("round.place") as { number: number; current: number; latest: number } | undefined;
  const [current, setCurrent] = useState(place?.latest === latest ? place.current : latest);
  const [number, setNumber] = useState(place?.number ?? latest);
  kept?.set("round.place", { number, current, latest });
  useEffect(() => {
    let gone = false;
    currentRound((n) => ctx.api.round(t.id, n), latest).then((c) => {
      if (!gone) setCurrent(c);
    });
    return () => {
      gone = true;
    };
  }, [ctx.api, t.id, latest]);
  // The tournament record is reloaded from outside (an organiser pairs round
  // 1, someone undoes the last round): the round on screen follows the
  // current round when it was on it or on none, and never points past the
  // last paired round.
  const seenCurrent = useRef(place ? Math.min(place.current, place.latest) : latest);
  useEffect(() => {
    const before = seenCurrent.current;
    const target = Math.min(current, latest);
    seenCurrent.current = target;
    setNumber((n) => (n < 1 || n === before || n > latest ? target : n));
  }, [current, latest]);
  const [loaded, setRound] = useKept<Round | null>(kept, "round.loaded", () => null);
  // Never the boards of another round under this round's header, not even
  // for the frame before the effect below clears them.
  const round = loaded && loaded.number === number ? loaded : null;
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [desk, setDesk] = useState(false);
  const [editing, setEditing] = useState<Board | null>(null);
  const [history, setHistory] = useState<Board | null>(null);
  // By uid where the round gave one: the round may have come from the laptop.
  const [player, setPlayerRef] = useState<Ref | null>(null);
  const setPlayer = (id: Ref | null) => setPlayerRef(id === null ? null : typeof id === "number" ? playerRefIn(round, id) : id);
  // A team's line-up, open: by match and side, so a refreshed round is what the sheet shows.
  const [lineupOf, setLineupOf] = useState<{ match: number; side: MatchSide } | null>(null);
  // A team match open in full, by id, so a refreshed round is what the sheet draws behind it.
  const [matchOpen, setMatchOpen] = useState<number | null>(null);
  const [show, setShow] = useKept<Show>(kept, "round.show", () => "all");
  const [picking, setPicking] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  // Pinned notes put away on this phone: still under Notes, no longer in the way.
  const [notesHidden, setNotesHidden] = useKept<number[]>(kept, "round.notesHidden", () => []);
  // The result just entered, and the board that could be next.
  const [entered, setEntered] = useState<{ title: string; result: string; next: Board | null } | null>(null);
  const [goOn, setGoOn] = useState(false);
  useEffect(() => {
    void loadPhoneSettings(storage).then((s) => setGoOn(s.nextBoard));
  }, []);
  useEffect(() => {
    if (!entered) return;
    const timer = setTimeout(() => setEntered(null), ENTERED_MS);
    return () => clearTimeout(timer);
  }, [entered]);
  const wide = useWide();
  const team = useTeam(ctx, t, number, t.can.includes("results"), kept);
  // A scanned slip for a round not on screen: opened once that round is.
  const [scanned, setScanned] = useState<{ round: number; pairing: Ref } | null>(null);
  // A scanned team match slip, likewise: opened once its round is on screen.
  const [scannedMatch, setScannedMatch] = useState<{ round: number; match: number; uid: string | null; byId: boolean } | null>(null);
  const deskRole = t.can.includes("pair");

  const base = ctx.server.base;
  const sectorScope = sectorScopeTournament(base, t.id);
  const [sector, setSector] = useState<SectorFilter>(() => loadSector(sectorScope));
  const [query, setQuery] = useKept(kept, "round.query", () => "");
  const [finding, setFinding] = useKept(kept, "round.finding", () => false);
  useEffect(() => {
    setSector(loadSector(sectorScope));
  }, [sectorScope]);
  const rangeFilter: SectorFilter = { fromTable: sector.fromTable, toTable: sector.toTable };
  const updateRange = (next: SectorFilter) => {
    const merged: SectorFilter = { ...sector, fromTable: next.fromTable, toTable: next.toTable };
    setSector(merged);
    saveSector(sectorScope, merged);
  };
  const clearRange = () => {
    const merged: SectorFilter = { ...sector, fromTable: undefined, toTable: undefined };
    setSector(merged);
    saveSector(sectorScope, merged);
  };

  // Only the newest request may land: on a slow link round 2's answer can
  // arrive after the arbiter moved on to round 3, and must not be drawn
  // under a "Round 3" header.
  const requests = useRef(0);
  const reloadTournament = useRef(props.reloadTournament);
  reloadTournament.current = props.reloadTournament;

  // Nothing is read or kept once the screen is gone: the server may have been
  // removed in the meantime, and its rounds with it. Sending what waited can
  // finish that late and ask for the round again.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      requests.current++;
    };
  }, []);

  const load = useCallback(async () => {
    if (number < 1 || left.current) return;
    const mine = ++requests.current;
    // Saved before this read was asked for, so the answer holds them.
    const caughtUp = ctx.outbox
      .recentlySaved(ctx.server.base, t.id)
      .filter((q) => q.entry.round === number)
      .map((q) => q.entry.cid);
    try {
      const answer = await ctx.api.round(t.id, number);
      if (mine !== requests.current) return;
      if (answer.number === number) {
        ctx.outbox.settle(caughtUp);
        saveCachedRound(base, t.id, answer);
      }
      setRound(answer);
      setCachedAt(null);
      setOffline(false);
      setError(null);
    } catch (e) {
      if (mine !== requests.current) return;
      if (e instanceof OfflineError) {
        setOffline(true);
        setRound((prev) => {
          if (prev && prev.number === number) return prev;
          const cached = loadCachedRound(base, t.id, number);
          if (cached) {
            setCachedAt(cached.cachedAt);
            return cached.round;
          }
          return prev;
        });
      } else setError(describeError(e));
    }
  }, [ctx.api, base, t.id, number]);

  // A new round number starts empty: the boards of the one before are not
  // this round's, and a sheet open on one of them is not either. Coming back
  // from another tab is not a new round: what was on screen is drawn again.
  const drawn = useRef(`${t.id}#${number}`);
  useEffect(() => {
    if (drawn.current === `${t.id}#${number}`) return;
    drawn.current = `${t.id}#${number}`;
    requests.current++;
    setRound(null);
    setCachedAt(null);
    setBoard(null);
    setEditing(null);
    setHistory(null);
    setLineupOf(null);
    setMatchOpen(null);
    setEntered(null);
    setShow("all");
  }, [number, t.id]);

  // A relayed tournament answers `pending` until its laptop decides: ask
  // again soon, then less often (src/relay.ts), and at once on resume.
  const pendingAsks = useRef(0);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<() => Promise<void>>(async () => undefined);

  const flush = useCallback(async () => {
    const outcome = await ctx.outbox.flush(base, t.id, (entries) => ctx.api.sync(t.id, entries)).catch((e) => {
      // A revoked device gets the same sentence from every call; the useful
      // one is what to do about it.
      setError(e instanceof ApiError && (e.status === 401 || e.status === 403) ? tr("queue.reconnect") : describeError(e));
      return null;
    });
    if (outcome) {
      if (outcome.offline) setOffline(true);
      else if (outcome.saved > 0 || outcome.refused > 0 || outcome.pending > 0) setOffline(false);
      if (outcome.saved > 0 || outcome.refused > 0) await load();
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      pendingTimer.current = null;
      if (outcome.pending > 0 && !outcome.offline) {
        const delay = pollDelay(pendingAsks.current++) * 1000;
        pendingTimer.current = setTimeout(() => void flushRef.current(), delay);
      } else pendingAsks.current = 0;
    }
    ctx.bump();
  }, [ctx, base, t.id, load]);
  flushRef.current = flush;
  useEffect(() => () => {
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
  }, []);

  useEffect(() => {
    load();
    flush();
  }, [load]);

  useEffect(() => {
    const refresh = () => {
      reloadTournament.current();
      pendingAsks.current = 0;
      flush();
      load();
    };
    const undo = onResume(refresh);
    // Other phones and the desk enter results too, and the desk pairs and
    // unpairs rounds; look again now and then while the app is in front.
    const fg = props.foreground ?? watchForeground;
    let active = typeof document === "undefined" || document.visibilityState !== "hidden";
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) clearInterval(timer);
      if (active) {
        timer = setInterval(() => {
          reloadTournament.current();
          if (ctx.outbox.count(base, t.id) > 0) flush();
          else load();
        }, 20_000);
      }
    };
    start();
    const undoFg = fg((isActive) => {
      if (isActive === active) return;
      active = isActive;
      if (active) {
        refresh();
        start();
      } else if (timer) {
        clearInterval(timer);
        timer = null;
      }
    });
    return () => {
      undo();
      undoFg();
      if (timer) clearInterval(timer);
    };
  }, [flush, load, props.foreground]);

  useEffect(() => {
    if (!scanned || !round || round.number !== scanned.round) return;
    setScanned(null);
    const b = boardIn(round, scanned.pairing);
    if (b && !b.bye && !b.vacant && !b.empty) setBoard(b);
    else setError(tr("scan.board_gone"));
  }, [scanned, round]);

  // A team match slip: the match comes into view, marked for a moment, and
  // its first board still without a result opens - the desk's scanner puts
  // the cursor there too. A match with every result in only comes into view.
  useEffect(() => {
    if (!scannedMatch || !round || round.number !== scannedMatch.round) return;
    setScannedMatch(null);
    const m = matchIn(round, scannedMatch);
    const card = m ? matchView(round)?.cards.find((c) => c.match.id === m.id) : undefined;
    if (!m || !card) return setError(tr("scan.match_gone", { n: round.number }));
    setShow("all");
    requestAnimationFrame(() => {
      const el = document.getElementById(`match-${m.id}`);
      if (!el) return;
      el.scrollIntoView?.({ block: "start", behavior: "smooth" });
      el.classList.add("scanned");
      setTimeout(() => el.classList.remove("scanned"), 1800);
    });
    const open = card.rows.map((r) => r.board).find((b) => !b.bye && !b.vacant && !b.empty && !shownResult(b));
    if (open && !boardDisabled(open)) setBoard(open);
    else setInfo(tr("scan.match_done", { n: m.number ?? "–" }));
  }, [scannedMatch, round]);

  // A result slip opens its board; a place card opens the player's board in
  // the round on screen, or the player when they have none in it; a team
  // match slip's link opens its match (above).
  async function scan() {
    const text = await scanQr();
    // Cancelled (or no camera): nothing was scanned, so nothing is "not a slip".
    if (text === null) return;
    const code = slipTarget(parseScan(text), t);
    if (code.kind === "refused") return setError(tr(`scan.${code.reason}`));
    setError(null);
    if (code.kind === "player") {
      const b = round ? boardOf(round, code.player) : null;
      if (b) setBoard(b);
      else setPlayer(code.player);
      return;
    }
    if (code.round < 1 || code.round > latest) return setError(tr("scan.round_not_paired", { n: code.round }));
    if (code.kind === "match") setScannedMatch({ round: code.round, match: code.match, uid: code.uid, byId: code.byId });
    else setScanned({ round: code.round, pairing: code.pairing });
    if (code.round !== number) setNumber(code.round);
  }

  async function enter(b: Board, result: string, fromSheet = false) {
    if (!round) return setBoard(null);
    const next = nextOpen(b);
    const title = boardTitle(b);
    try {
      await ctx.outbox.addResult(base, t.id, {
        round: round.number,
        pairing: refOf(b),
        board: b.board,
        white: b.white ? refOf(b.white) : null,
        black: b.black ? refOf(b.black) : null,
        result,
        expected: b.result,
      }, b.label);
    } catch (e) {
      // Not queued: say so and leave the sheet open, rather than a board
      // that shows no result and an arbiter who assumes it was entered.
      setError(describeError(e));
      return;
    }
    setEntered({ title, result, next });
    setBoard(fromSheet && goOn ? next : null);
    ctx.bump();
    flush();
  }

  async function clear(b: Board) {
    setBoard(null);
    try {
      await ctx.api.clear(t.id, number, refOf(b), b.result);
      setInfo(tr("round.board_cleared", { label: b.label }));
    } catch (e) {
      setError(describeError(e));
    }
    load();
  }

  // The arbiter's word on a result a Lite phone entered: it stands, or the
  // board is cleared. Both name what the board showed, so a result changed
  // meanwhile is refused rather than confirmed unseen.
  async function verdict(b: Board, confirm: boolean) {
    setBoard(null);
    try {
      if (confirm) await ctx.api.confirmResult(t.id, number, refOf(b), b.result);
      else await ctx.api.rejectResult(t.id, number, refOf(b), b.result);
      setInfo(
        confirm
          ? tr("round.board_confirmed", { label: b.label, result: resultLabel(b.result) })
          : tr("round.board_rejected", { label: b.label }),
      );
    } catch (e) {
      setError(describeError(e));
    }
    load();
  }

  async function edited(message: string) {
    setEditing(null);
    setInfo(message);
    await load();
  }

  // Every incident belongs to a board: the server has nowhere to put one
  // without, and refused the round-level ones as "Board ?".
  async function incident(b: Board, type: string, note: string, photo: string | null) {
    if (!round) return;
    try {
      await ctx.outbox.addIncident(
        base,
        t.id,
        {
          round: round.number,
          pairing: refOf(b),
          board: b.board,
          type,
          note,
          ...(photo ? { photo } : {}),
        },
        b.label,
      );
    } catch (e) {
      setError(describeError(e));
      return;
    }
    ctx.bump();
    flush();
    setInfo(tr("round.board_incident_queued", { label: b.label }));
  }

  if (latest < 1) {
    return (
      <>
        <TopBar title={t.name} subtitle={ctx.server.label} onBack={props.onBack} backLabel={tr("tournaments.title")} />
        <main class="content">
          {props.above}
          <NothingPaired ctx={ctx} t={t} onPaired={props.reloadTournament} />
        </main>
      </>
    );
  }

  const queued = ctx.outbox.list(base, t.id).filter((q) => q.entry.round === number);
  // By the board's id in the round on screen: an entry names its board by
  // uid (or, queued by an older version, by the cloud's id).
  const waitingFor = new Map<number, Queued>();
  for (const q of queued) {
    if ((q.state !== "waiting" && q.state !== "pending") || q.entry.kind !== "result") continue;
    const pairing = q.entry.pairing;
    const b = round?.boards.find((x) => sameRow(pairing, x));
    if (b) waitingFor.set(b.id, q);
  }
  // Saved by the server, but the round on screen was read before: shown as
  // saved until a newer read lands (see Outbox.recentlySaved), so a result
  // does not vanish and come back while the round is fetched again.
  const savedFor = new Map<number, string>();
  for (const q of ctx.outbox.recentlySaved(base, t.id)) {
    if (q.entry.kind !== "result" || q.entry.round !== number) continue;
    const pairing = q.entry.pairing;
    const b = round?.boards.find((x) => sameRow(pairing, x));
    if (b && !waitingFor.has(b.id)) savedFor.set(b.id, q.entry.result);
  }
  const refused = queued.filter((q) => q.state === "refused");
  const unsent = queued.filter((q) => q.state === "waiting" && q.entry.kind === "result").length;

  // What a board shows: this phone's waiting result before the server's own.
  const shownResult = (b: Board): string => {
    const pending = waitingFor.get(b.id);
    return pending && pending.entry.kind === "result" ? pending.entry.result : (savedFor.get(b.id) ?? b.result);
  };
  const stillOpen = (b: Board): boolean => !b.bye && !shownResult(b);
  // Somebody has to look at these: a result from a phone nobody confirmed, or
  // one the board in the hall disagrees with.
  const canEnter = t.can.includes("results");
  const wantsCheck = (b: Board): boolean => canEnter && !waitingFor.has(b.id) && (b.phone?.state === "unconfirmed" || !!b.board_report?.mismatch);

  // A team event's round as matches; null for every other round, and for a
  // server that does not send them, which leaves the flat list below.
  const view = round ? matchView(round) : null;
  const canConfirm = t.can.includes("publish") && !t.read_only;
  const lineupCard = lineupOf && view ? view.cards.find((c) => c.match.id === lineupOf.match) : undefined;
  const openCard = matchOpen !== null && view ? view.cards.find((c) => c.match.id === matchOpen) : undefined;
  const matchOf = (b: Board) => {
    for (const card of view?.cards ?? []) {
      const row = card.rows.find((r) => r.board.id === b.id);
      if (row) return { card, row };
    }
    return null;
  };
  // "Match 2, board 3" where the board is one of a match; "Board 7" anywhere else.
  const boardTitle = (b: Board): string => {
    const found = matchOf(b);
    return found ? tr("match.board_title", { match: found.card.match.number ?? "–", board: found.row.number }) : tr("round.board", { label: b.label });
  };

  const boardDisabled = (b: Board): boolean => t.read_only || ((b.bye || !!b.vacant || !!b.empty) && !deskRole);
  const openBoard = (b: Board) => (b.bye || b.vacant || b.empty ? setEditing(b) : setBoard(b));

  // The round the server answered a line-up with, drawn at once.
  function lineupsChanged(answer: Round, message: string) {
    setLineupOf(null);
    setInfo(message);
    if (answer.number === number) {
      requests.current++;
      saveCachedRound(base, t.id, answer);
      setCachedAt(null);
      setRound(answer);
    }
  }

  // The round a change to a match answered with, drawn behind its sheet at once.
  function matchChanged(answer: Round) {
    if (answer.number !== number) return;
    requests.current++;
    saveCachedRound(base, t.id, answer);
    setCachedAt(null);
    setRound(answer);
  }

  const hasRange = rangeFilter.fromTable !== undefined || rangeFilter.toTable !== undefined;
  const hasSector = hasRange || query.trim() !== "";
  const inSector = (b: Board) => !hasSector || filterRoundBoards([b], rangeFilter, query).length > 0;
  const inShow = (b: Board) => show === "all" || (show === "open" ? stillOpen(b) : wantsCheck(b));
  const listed = (b: Board) => inSector(b) && inShow(b);
  const everyBoard = round?.boards ?? [];
  const playable = everyBoard.filter((b) => !b.bye);
  const openInRound = playable.filter(stillOpen).length;
  // The chips count what the table range and the search leave: an arbiter with tables 101 to 140 counts those.
  const mineOnly = everyBoard.filter(inSector);
  const openCount = mineOnly.filter(stillOpen).length;
  const checkCount = mineOnly.filter(wantsCheck).length;
  const shownCount = everyBoard.filter(listed).length;
  const hiddenBoard = show !== "all" || hasSector ? (b: Board) => !listed(b) : undefined;

  // The next board without a result, in the order of the list and round to
  // its start; within the table range, but not within the search that found
  // this one.
  function nextOpen(after: Board): Board | null {
    const order = view ? [...view.cards.flatMap((c) => c.rows.map((r) => r.board)), ...view.loose] : everyBoard;
    const at = order.findIndex((b) => b.id === after.id);
    const ok = (b: Board) => b.id !== after.id && stillOpen(b) && !b.vacant && !b.empty && !boardDisabled(b) && filterRoundBoards([b], rangeFilter).length > 0;
    return [...order.slice(at + 1), ...order.slice(0, at + 1)].find(ok) ?? null;
  }

  // Beside the list the sheet stays up for minutes, so it follows the round;
  // over the list it is a question about what the arbiter tapped.
  const onBoard = board && wide ? (everyBoard.find((b) => b.id === board.id) ?? board) : board;

  const boardItem = (b: Board) => {
    const pending = waitingFor.get(b.id);
    const shown = shownResult(b);
    const mismatch = !!b.board_report?.mismatch;
    const unconfirmed = !pending && b.phone?.state === "unconfirmed";
    const report = shown ? (mismatch ? boardReportLabel(b.board_report) : null) : boardReportShort(b.board_report);
    return (
      <li key={b.id}>
        <button
          type="button"
          class={[
            "board line",
            shown ? "done" : "",
            pending ? "pending" : "",
            unconfirmed ? "from-phone" : "",
            mismatch && !pending ? "mismatch" : "",
            wide && onBoard?.id === b.id ? "selected" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          id={`board-${b.id}`}
          disabled={boardDisabled(b)}
          onClick={() => openBoard(b)}
        >
          <span class="board-no">{b.label}</span>
          <span class="players">
            <Name p={b.white} colour="w" />
            {b.bye ? <span class="bye">{tr("round.bye")}</span> : <Name p={b.black} colour="b" />}
          </span>
          <span class="result">
            {shown ? <span>{resultLabel(shown)}</span> : !report && "–"}
            {pending && <span class="state">{tr(pending.state === "pending" ? "round.waiting_desk" : "round.waiting")}</span>}
            {report && (
              <span class="state" id={`board-report-${b.id}`} title={tr(mismatch ? "round.board_report_mismatch" : "round.board_report_title")}>
                {report}
              </span>
            )}
            {unconfirmed && !report && <span class="state">{tr("round.check")}</span>}
            {!pending && !report && b.phone?.state === "confirmed" && <span class="state">{tr("round.checked")}</span>}
          </span>
        </button>
      </li>
    );
  };

  const resultSheet = (b: Board, r: Round) => (
    <ResultSheet
      // Another board, or another result on this one, starts afresh: a hold
      // begun on what the board said before does not carry over.
      key={`${b.id}:${wide ? b.result : ""}`}
      pane={wide}
      board={b}
      title={boardTitle(b)}
      codes={r.results}
      canIncident={t.can.includes("incidents")}
      canEdit={deskRole}
      justEntered={goOn && entered ? tr("round.entered", { board: entered.title, result: resultLabel(entered.result) }) : null}
      goOn={goOn}
      onGoOn={(on) => {
        setGoOn(on);
        void loadPhoneSettings(storage).then((s) => savePhoneSettings(storage, { ...s, nextBoard: on }));
      }}
      onResult={(code) => enter(b, code, true)}
      onClear={() => clear(b)}
      onConfirm={() => verdict(b, true)}
      onReject={() => verdict(b, false)}
      onEdit={() => {
        setBoard(null);
        setEditing(b);
      }}
      onHistory={() => {
        setBoard(null);
        setHistory(b);
      }}
      onIncident={(type, note, photo) => {
        setBoard(null);
        incident(b, type, note, photo);
      }}
      onPlayer={(id) => setPlayer(id)}
      onClose={() => setBoard(null)}
    />
  );

  const chip = (id: Show, label: string, tone = "", said?: string) => (
    <button
      type="button"
      class={`chip ${show === id ? "active" : tone}`}
      id={`filter-${id}`}
      aria-pressed={show === id}
      aria-label={said}
      onClick={() => setShow(show === id ? "all" : id)}
    >
      {label}
    </button>
  );
  const range = `${rangeFilter.fromTable ?? 1}-${rangeFilter.toTable ?? "…"}`;
  const closeFinding = () => {
    setFinding(false);
    setQuery("");
  };
  const next = t.next_round;
  const canPairNext = deskRole && !t.read_only && round !== null && number === latest && openInRound === 0 && playable.length > 0 && !!next && !next.blocker;

  return (
    <>
      <div class="round-top">
        <header class="topbar">
          {props.onBack && (
            <button type="button" class="icon-btn" onClick={props.onBack} aria-label={tr("tournaments.title")}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
          )}
          <button type="button" class="topbar-text round-pick" id="round-pick" aria-haspopup="dialog" aria-label={tr("round.pick_aria", { n: number })} onClick={() => setPicking(true)}>
            <span class="round-name">
              <strong>{tr("round.title", { n: number })}</strong>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 9l6 6 6-6" />
              </svg>
            </span>
            <span class="round-where" id="round-in">
              {round && playable.length > 0
                ? `${openInRound === 0 ? tr("round.all_in") : tr("round.in", { n: playable.length - openInRound, total: playable.length })} · ${t.name}`
                : t.name}
            </span>
          </button>
          {team.team && <TeamFaces team={team.team} onOpen={() => setNotesOpen(true)} />}
          {everyBoard.length > 0 && (
            <button
              type="button"
              class={`icon-btn ${finding || hasSector ? "on" : ""}`}
              id="round-find"
              aria-label={tr("round.find")}
              aria-expanded={finding}
              onClick={() => (finding ? closeFinding() : setFinding(true))}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="11" cy="11" r="6" />
                <path d="M20 20l-4.5-4.5" />
              </svg>
            </button>
          )}
          {native && canEnter && !t.read_only && (
            <button type="button" class="icon-btn" id="scan-slip" aria-label={tr("scan.button")} onClick={() => void scan()}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M4 12h16" />
              </svg>
            </button>
          )}
        </header>
        <div class="round-bar" aria-hidden="true">
          <i style={{ width: `${playable.length ? (100 * (playable.length - openInRound)) / playable.length : 0}%` }} />
        </div>
        {finding && everyBoard.length > 0 && (
          <SectorBar
            idPrefix="round"
            filter={rangeFilter}
            onChange={updateRange}
            onClear={clearRange}
            query={query}
            onQuery={setQuery}
            shownCount={shownCount}
            totalCount={everyBoard.length}
          />
        )}
        {round && (
          <div class="round-chips" id="round-chips" role="group" aria-label={tr("round.which_boards")}>
            {canPairNext && (
              <button type="button" class="chip go" id="chip-pair" onClick={() => setDesk(true)}>
                {tr("round.pair_n", { n: next.number })}
              </button>
            )}
            {everyBoard.length > 0 && chip("all", tr("round.all_n", { n: mineOnly.length }))}
            {(openCount > 0 || show === "open") && chip("open", tr("round.open_n", { n: openCount }))}
            {(checkCount > 0 || show === "check") && chip("check", tr("round.check_n", { n: checkCount }), "warn", tr("round.check_aria", { n: checkCount }))}
            {hasRange && !finding && (
              <button type="button" class="chip active" id="round-range" onClick={() => setFinding(true)}>
                {tr("round.tables", { range })}
              </button>
            )}
            {number === current && canEnter && !t.read_only && (
              <DefaultTimeChip ctx={ctx} t={t} round={round} onForfeit={(b, code) => enter(b, code)} onPlayer={setPlayer} />
            )}
            {team.team && (
              <button type="button" class={`chip ${team.notes.length > 0 ? "warn" : ""}`} id="notes-open" onClick={() => setNotesOpen(true)}>
                {team.notes.length > 0 ? tr("notes.chip_n", { n: team.notes.length }) : tr("notes.chip")}
              </button>
            )}
          </div>
        )}
      </div>

      <main class={`content round-content ${wide ? "is-wide" : ""}`}>
      <div class="round">
      {props.above}
      <PinnedNotes ctx={ctx} t={t} state={team} hidden={notesHidden} onHide={(id) => setNotesHidden([...notesHidden, id])} onError={setError} />

      {offline && (
        <Notice kind="info">
          {tr("round.offline", { now: unsent ? tr("round.offline_now", { n: unsent }) : "" })}
          {cachedAt !== null && ` ${tr("round.cached_offline", { when: ago(new Date(cachedAt).toISOString()) ?? tr("live.ago.now") })}`}
        </Notice>
      )}
      {error && (
        <Notice kind="error" onClose={() => setError(null)}>
          {error}
        </Notice>
      )}
      {info && (
        <Notice kind="ok" onClose={() => setInfo(null)}>
          {info}
        </Notice>
      )}
      {refused.map((q) =>
        q.reason === "conflict" && q.entry.kind === "result" ? (
          <ConflictNotice
            key={q.entry.cid}
            q={q}
            board={round?.boards.find((b) => sameRow(q.entry.pairing, b))}
            onKeep={() => ctx.outbox.dismiss(q.entry.cid).then(() => {
              ctx.bump();
              void load();
            })}
            onMine={(expected) =>
              ctx.outbox.useMine(q.entry.cid, expected).then(() => {
                ctx.bump();
                void flush();
              })
            }
          />
        ) : (
          <Notice key={q.entry.cid} kind="error" onClose={() => ctx.outbox.dismiss(q.entry.cid).then(ctx.bump)}>
            {tr("more.not_accepted", { reason: refusalText(q) })}
          </Notice>
        ),
      )}

      {round && deskRole && <FinishEdits ctx={ctx} t={t} round={round} onDone={edited} />}

      {!round && !error && <Loading />}
      {round && round.boards.length === 0 && <Empty>{tr("round.no_boards")}</Empty>}
      {round && everyBoard.length > 0 && shownCount === 0 && (
        <Empty>{hasSector && mineOnly.length === 0 ? tr("sector.none_match") : show === "check" ? tr("round.none_check") : tr("round.none_open")}</Empty>
      )}
      {round && view && (
        <>
          <LineupsBar ctx={ctx} t={t} round={round} view={view} canConfirm={canConfirm} onDone={lineupsChanged} />
          <MatchList
            t={t}
            view={view}
            layout={layoutOf(t)}
            waitingFor={waitingFor}
            savedFor={savedFor}
            disabled={boardDisabled}
            hidden={hiddenBoard}
            canConfirm={canConfirm}
            onBoard={openBoard}
            onLineup={(card, side) => setLineupOf({ match: card.match.id, side })}
            onMatch={(card) => setMatchOpen(card.match.id)}
            report={(b) => <BoardReportLine board={b} />}
          />
          {view.loose.some(listed) && (
            <>
              <h3 class="sub" id="loose-boards">
                {tr("match.loose")}
              </h3>
              <ul class="boards lines" id="boards">
                {view.loose.filter(listed).map(boardItem)}
              </ul>
            </>
          )}
        </>
      )}
      {round && !view && (
        <ul class="boards lines" id="boards">
          {round.boards.filter(listed).map(boardItem)}
        </ul>
      )}

      {round?.byes.length ? (
        <p class="byes">
          {tr("round.not_playing", { list: round.byes.map((b) => `${b.player.name} (${byeLabel(b.type)})`).join(", ") })}
        </p>
      ) : null}

      {round && deskRole && !t.read_only && <PoolPanel ctx={ctx} t={t} round={round} onDone={edited} />}

      {round && round.boards.length > 0 && <RoundPush ctx={ctx} t={t} round={round} />}

      <div class="round-actions">
        {t.can.includes("incidents") && (
          <IncidentButton boards={round ? round.boards.filter((b) => !b.bye && !b.empty) : []} onLog={(b, type, note, photo) => incident(b, type, note, photo)} />
        )}
        {(t.can.includes("pair") || t.can.includes("publish")) && (
          <button type="button" class="btn block" id="desk-actions" onClick={() => setDesk(true)}>
            {tr("round.pair_publish")}
          </button>
        )}
      </div>

      </div>

      {wide && round && everyBoard.length > 0 && (
        <aside class="round-pane" id="round-pane">
          {onBoard ? resultSheet(onBoard, round) : <p class="empty">{tr("round.pane_empty")}</p>}
        </aside>
      )}
      </main>

      {entered && (
        <div class="entered" id="entered" role="status">
          <span>{tr("round.entered", { board: entered.title, result: resultLabel(entered.result) })}</span>
          {entered.next && !board && (
            <button type="button" class="chip" id="next-board" onClick={() => setBoard(entered.next)}>
              {tr("round.next_board", { label: entered.next.label })}
            </button>
          )}
        </div>
      )}

      {onBoard && round && !wide && resultSheet(onBoard, round)}

      {picking && (
        <RoundsSheet
          t={t}
          number={number}
          round={round}
          onPick={(n) => {
            setPicking(false);
            setNumber(n);
          }}
          onClose={() => setPicking(false)}
        />
      )}

      {notesOpen && <NotesSheet ctx={ctx} t={t} round={number} state={team} onClose={() => setNotesOpen(false)} />}

      {history && round && (
        <HistorySheet
          ctx={ctx}
          t={t}
          round={round.number}
          board={history}
          onClose={() => setHistory(null)}
          onUndone={(message) => {
            setHistory(null);
            setInfo(message);
            void load();
          }}
        />
      )}

      {player !== null && <PlayerSheet ctx={ctx} t={t} playerId={player} onClose={() => setPlayer(null)} />}

      {lineupOf && lineupCard && round && (
        <LineupSheet
          ctx={ctx}
          t={t}
          round={round}
          card={lineupCard}
          side={lineupOf.side}
          canConfirm={canConfirm}
          onClose={() => setLineupOf(null)}
          onDone={lineupsChanged}
          onOpenMatch={() => {
            setLineupOf(null);
            setMatchOpen(lineupCard.match.id);
          }}
        />
      )}

      {openCard && round && (
        <MatchSheet
          ctx={ctx}
          t={t}
          round={round}
          card={openCard}
          layout={layoutOf(t)}
          canConfirm={canConfirm}
          onClose={() => setMatchOpen(null)}
          onRound={matchChanged}
        />
      )}

      {editing && round && (
        <BoardEditSheet ctx={ctx} t={t} round={round} board={editing} onClose={() => setEditing(null)} onDone={edited} />
      )}

      {desk && round && (
        <DeskSheet
          ctx={ctx}
          t={t}
          round={round}
          onClose={() => setDesk(false)}
          onChanged={async (message, goTo) => {
            setDesk(false);
            setInfo(message);
            await props.reloadTournament();
            if (goTo !== undefined) setNumber(goTo);
            else load();
          }}
        />
      )}
    </>
  );
}

/** Every round of the tournament so far, to go to one; and the one on screen, to share. */
function RoundsSheet(props: { t: Tournament; number: number; round: Round | null; onPick: (n: number) => void; onClose: () => void }) {
  const { t, number, round } = props;
  const rounds = Array.from({ length: t.paired_rounds }, (_, i) => t.paired_rounds - i);
  return (
    <Sheet title={tr("round.pick_title")} onClose={props.onClose}>
      <ul class="list compact" id="round-list">
        {rounds.map((n) => {
          const info = t.rounds.find((r) => r.number === n);
          const level = n === number && round ? round.publish_level : info?.publish_level;
          return (
            <li key={n} class={`row ${n === number ? "current" : ""}`}>
              <button type="button" class="row-main" id={`round-go-${n}`} aria-current={n === number ? "true" : undefined} onClick={() => props.onPick(n)}>
                <span class="row-title">{tr("round.title", { n })}</span>
                <span class="row-sub">
                  {[info && (info.missing_results > 0 ? tr("round.open_n", { n: info.missing_results }) : tr("round.all_in")), level !== undefined && publishLabels()[level]].filter(Boolean).join(" · ")}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {round && round.boards.length > 0 && (
        <div class="view-tools">
          <ShareButton id="share-round" title={tr("round.share_title", { name: t.name, n: round.number })} text={() => pairingsText(t, round)} />
        </div>
      )}
    </Sheet>
  );
}

// One player of a board: colour, name, score. The score has its own column,
// so the longest name in the tournament cuts itself short and nothing else.
function Name(props: { p: Board["white"]; colour: "w" | "b" }) {
  return (
    <span class="side">
      <ColourDot colour={props.colour} />
      <span class="name">
        {props.p?.title && <em>{props.p.title} </em>}
        {props.p?.name ?? "–"}
      </span>
      <small class="board-score">{props.p?.score}</small>
    </span>
  );
}

// The hall board's word (Alnasl), small, beside the pairing: red when it
// disagrees with the result entered. Only ever shown - never entered,
// never offered as a choice.
function BoardReportLine(props: { board: Board }) {
  const report = props.board.board_report;
  const label = boardReportLabel(report);
  if (!report || !label) return null;
  return (
    <span
      class={`board-report ${report.mismatch ? "mismatch" : ""}`}
      id={`board-report-${props.board.id}`}
      title={report.mismatch ? tr("round.board_report_mismatch") : tr("round.board_report_title")}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M4 12h16M12 4v16" />
      </svg>
      {label}
      {report.mismatch && ` · ${tr("round.differs")}`}
    </span>
  );
}

function ResultSheet(props: {
  /** Beside the list instead of over it. */
  pane: boolean;
  /** "Board 17: 1-0", when this board opened by itself after that one. */
  justEntered: string | null;
  /** Whether the next open board follows by itself, and the switch for it. */
  goOn: boolean;
  onGoOn: (on: boolean) => void;
  board: Board;
  /** What the sheet is called: "Board 7", or "Match 2, board 3" in a team event. */
  title: string;
  codes: string[];
  canIncident: boolean;
  canEdit: boolean;
  onResult: (r: string) => void;
  onClear: () => void;
  onConfirm: () => void;
  onReject: () => void;
  onEdit: () => void;
  onHistory: () => void;
  onIncident: (type: string, note: string, photo: string | null) => void;
  onPlayer: (id: number) => void;
  onClose: () => void;
}) {
  const { board } = props;
  const [more, setMore] = useState(false);
  const [incident, setIncident] = useState(false);
  const [incidentDirty, setIncidentDirty] = useState(false);
  // A stray tap on a full board used to cost a walk to it: both ask first.
  const [asking, setAsking] = useState<"clear" | "reject" | null>(null);
  const others = props.codes.filter((c) => !MAIN_RESULTS.includes(c));
  const Frame = props.pane ? Pane : Sheet;

  if (asking) {
    const clearing = asking === "clear";
    return (
      <Frame title={tr(clearing ? "round.clear_title" : "round.reject_title", { label: board.label })} onClose={props.onClose}>
        <p>{tr(clearing ? "round.clear_text" : "round.reject_text", { result: resultLabel(board.result) })}</p>
        <div class="sheet-actions">
          <button
            type="button"
            class="btn danger block"
            id={clearing ? "clear-confirm" : "reject-confirm"}
            onClick={clearing ? props.onClear : props.onReject}
          >
            {tr(clearing ? "round.clear_yes" : "round.reject_yes")}
          </button>
          <button type="button" class="btn block" id="ask-keep" onClick={() => setAsking(null)}>
            {tr("common.keep")}
          </button>
        </div>
      </Frame>
    );
  }

  if (incident) {
    return (
      <Sheet title={tr("round.board_incident", { label: board.label })} onClose={props.pane ? () => setIncident(false) : props.onClose} dirty={incidentDirty}>
        <IncidentForm onLog={props.onIncident} onDirty={setIncidentDirty} />
      </Sheet>
    );
  }

  return (
    <Frame title={props.title} onClose={props.onClose}>
      {props.justEntered && (
        <p class="just-entered" id="just-entered">
          {props.justEntered}
        </p>
      )}
      {/* Who is White: the result buttons below read White first, whatever side of a match card the player sat on. */}
      <p class="sheet-sub result-names">
        <ColourDot colour="w" />
        {board.white ? (
          <button type="button" class="link" id="result-white" onClick={() => props.onPlayer(board.white!.id)}>
            {board.white.name}
          </button>
        ) : null}{" "}
        –{" "}
        <ColourDot colour="b" />
        {board.black ? (
          <button type="button" class="link" id="result-black" onClick={() => props.onPlayer(board.black!.id)}>
            {board.black.name}
          </button>
        ) : null}
      </p>
      {board.phone?.state === "unconfirmed" && (
        <div class="phone-check" id="phone-check">
          <p>
            <strong>{resultLabel(board.result)}</strong>{" "}
            {tr("round.phone_entered", { by: board.phone.by ?? "" })}
          </p>
          <div class="two-btn">
            <button type="button" class="btn danger" id="reject-result" onClick={() => setAsking("reject")}>
              {tr("round.reject")}
            </button>
            <HoldButton id="confirm-result" class="primary" onLock={props.onConfirm}>
              {tr("round.confirm")}
            </HoldButton>
          </div>
        </div>
      )}
      <div class="result-grid">
        {MAIN_RESULTS.filter((c) => props.codes.includes(c)).map((c) => (
          <HoldButton key={c} id={`result-${c.replace(/\W/g, "_")}`} class={`big ${board.result === c ? "primary" : ""}`} onLock={() => props.onResult(c)}>
            {resultLabel(c)}
          </HoldButton>
        ))}
      </div>
      <p class="fine hold-tip" id="hold-tip">
        {tr("hold.tip")}
      </p>
      {more ? (
        <div class="result-grid small">
          {others.map((c) => (
            <HoldButton key={c} id={`result-${c.replace(/\W/g, "_")}`} class={board.result === c ? "primary" : ""} onLock={() => props.onResult(c)}>
              {resultLabel(c)}
            </HoldButton>
          ))}
        </div>
      ) : (
        others.length > 0 && (
          <button type="button" class="btn ghost block" onClick={() => setMore(true)}>
            {tr("round.more_results")}
          </button>
        )
      )}
      <label class="check go-on">
        <input type="checkbox" id="go-on" checked={props.goOn} onChange={(e) => props.onGoOn((e.target as HTMLInputElement).checked)} /> {tr("round.next_switch")}
      </label>
      <div class="sheet-actions">
        {board.clearable && (
          <button type="button" class="btn danger block" id="clear-result" onClick={() => setAsking("clear")}>
            {tr("round.clear")}
          </button>
        )}
        {props.canIncident && (
          <button type="button" class="btn block" onClick={() => setIncident(true)}>
            {tr("round.log_incident")}
          </button>
        )}
        {!board.bye && (
          <button type="button" class="btn ghost block" id="board-history" onClick={props.onHistory}>
            {tr("history.button")}
          </button>
        )}
        {props.canEdit && (
          <button type="button" class="btn ghost block" id="edit-pairing" onClick={props.onEdit}>
            {tr("round.change_pairing")}
          </button>
        )}
      </div>
    </Frame>
  );
}

function IncidentButton(props: { boards: Board[]; onLog: (b: Board, type: string, note: string, photo: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  return (
    <>
      <button type="button" class="btn block" id="log-incident" onClick={() => setOpen(true)}>
        {tr("round.log_incident")}
      </button>
      {open && (
        <Sheet title={tr("round.incident")} onClose={() => setOpen(false)} dirty={dirty}>
          <IncidentForm
            boards={props.boards}
            onDirty={setDirty}
            onLog={(type, note, photo, b) => {
              if (!b) return;
              setOpen(false);
              props.onLog(b, type, note, photo);
            }}
          />
        </Sheet>
      )}
    </>
  );
}

/**
 * The incident dialog. Opened from a board, it is about that board; opened
 * from the round (`boards` given), it asks which one first.
 */
export function IncidentForm(props: {
  boards?: Board[];
  onLog: (type: string, note: string, photo: string | null, board?: Board) => void;
  /** Whether there is a note or a photo that closing would lose. */
  onDirty?: (dirty: boolean) => void;
}) {
  const [type, setType] = useState("arbiter_call");
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [boardId, setBoardId] = useState("");
  const onDirty = props.onDirty;
  useEffect(() => {
    onDirty?.(note.trim() !== "" || photo !== null);
  }, [note, photo]);
  const chosen = props.boards?.find((b) => String(b.id) === boardId);
  const ready = !props.boards || !!chosen;
  return (
    <form
      class="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) props.onLog(type, note.trim(), photo, chosen);
      }}
    >
      {props.boards && (
        <>
          <label for="incident-board">{tr("round.board_label")}</label>
          <select id="incident-board" required value={boardId} onChange={(e) => setBoardId((e.target as HTMLSelectElement).value)}>
            <option value="">{tr("round.which_board")}</option>
            {props.boards.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {b.label}: {b.white?.name ?? "-"} - {b.black?.name ?? "-"}
              </option>
            ))}
          </select>
        </>
      )}
      <label for="incident-type">{tr("round.what")}</label>
      <select id="incident-type" value={type} onChange={(e) => setType((e.target as HTMLSelectElement).value)}>
        {incidentKinds().map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <label for="incident-note">{tr("round.note")}</label>
      <textarea id="incident-note" rows={3} maxLength={280} value={note} onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)} />
      {photo ? (
        <div class="photo-preview">
          <img src={`data:image/jpeg;base64,${photo}`} alt={tr("round.photo_alt")} />
          <button type="button" class="btn ghost" id="incident-photo-drop" onClick={() => setPhoto(null)}>
            {tr("round.remove_photo")}
          </button>
        </div>
      ) : (
        <button type="button" class="btn block" id="incident-photo" onClick={async () => setPhoto(await takePhoto())}>
          {tr("round.take_photo")}
        </button>
      )}
      <button type="submit" class="btn primary block" disabled={!ready}>
        {tr("round.log_it")}
      </button>
    </form>
  );
}

function NothingPaired(props: { ctx: Ctx; t: Tournament; onPaired: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div class="round">
      <Empty>{tr("round.none_paired")}</Empty>
      <button
        type="button"
        class="btn block"
        id="round-refresh"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await props.onPaired();
          } finally {
            setBusy(false);
          }
        }}
      >
        {tr("round.refresh")}
      </button>
      {props.t.can.includes("pair") && <PairButton ctx={props.ctx} t={props.t} onPaired={() => props.onPaired()} />}
    </div>
  );
}

function PairButton(props: { ctx: Ctx; t: Tournament; onPaired: (n: number) => void }) {
  const { ctx, t } = props;
  const next = t.next_round;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acks, setAcks] = useState<string[]>([]);

  if (!next) return null;
  if (next.blocker === "all_rounds_paired") return <p class="fine">{tr("round.all_paired")}</p>;
  if (next.blocker) {
    return (
      <Notice kind="info">
        {next.blocker === "setup_incomplete"
          ? tr("round.blocker_setup")
          : next.blocker === "read_only"
            ? tr("round.blocker_read_only")
            : tr("round.blocker_desk")}
      </Notice>
    );
  }

  const toConfirm = next.warnings.filter((w) => w.confirm);
  const ready = toConfirm.every((w) => acks.includes(w.id));

  async function pair() {
    setBusy(true);
    setError(null);
    try {
      const round = await ctx.api.pair(t.id, acks);
      props.onPaired(round.number);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="pair">
      {next.warnings.map((w) => (
        <label key={w.id} class="warning">
          {w.confirm && (
            <input
              type="checkbox"
              checked={acks.includes(w.id)}
              onChange={(e) =>
                setAcks((e.target as HTMLInputElement).checked ? [...acks, w.id] : acks.filter((a) => a !== w.id))
              }
            />
          )}
          <span>{w.message}</span>
        </label>
      ))}
      {error && <Notice kind="error">{error}</Notice>}
      <button type="button" class="btn primary block" id="pair-next" disabled={busy || !ready} onClick={pair}>
        {busy ? tr("round.pairing") : tr("round.pair_n", { n: next.number })}
      </button>
    </div>
  );
}

function DeskSheet(props: {
  ctx: Ctx;
  t: Tournament;
  round: Round;
  onClose: () => void;
  onChanged: (message: string, goTo?: number) => void;
}) {
  const { ctx, t, round } = props;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={tr("more.round", { round: round.number })} onClose={props.onClose}>
      {t.can.includes("publish") && (
        <>
          <h3>{tr("round.public")}</h3>
          <div class="segmented" role="radiogroup" aria-label={tr("round.published_aria")}>
            {publishLabels().map((label, level) => (
              <button
                type="button"
                key={level}
                role="radio"
                aria-checked={round.publish_level === level}
                class={round.publish_level === level ? "active" : ""}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await ctx.api.publish(t.id, round.number, level as 0 | 1 | 2 | 3);
                    props.onChanged(tr("round.published_msg", { n: round.number, label: label.toLowerCase() }));
                  })
                }
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}

      {/* Pairing the next round and undoing one are about the last paired
          round, not the current one (`round.latest`): in a round robin
          those are different rounds, and only the last can be undone. */}
      {t.can.includes("pair") && round.number === t.paired_rounds && (
        <>
          <h3>{tr("round.next_round")}</h3>
          <PairButton ctx={ctx} t={t} onPaired={(n) => props.onChanged(tr("round.paired_msg", { n }), n)} />
          {confirmUndo ? (
            <div class="confirm">
              <p>{tr("round.unpair_q", { n: round.number })}</p>
              <button
                type="button"
                class="btn danger block"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await ctx.api.unpair(t.id, round.number);
                    props.onChanged(tr("round.unpaired_msg", { n: round.number }), round.number - 1);
                  })
                }
              >
                {tr("round.unpair_btn", { n: round.number })}
              </button>
              <button type="button" class="btn block" id="unpair-keep" disabled={busy} onClick={() => setConfirmUndo(false)}>
                {tr("common.keep")}
              </button>
            </div>
          ) : (
            <button type="button" class="btn ghost block" onClick={() => setConfirmUndo(true)}>
              {tr("round.undo_btn", { n: round.number })}
            </button>
          )}
        </>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </Sheet>
  );
}

/** A player of the round by uid, where the round names one; else the id as it came. */
function playerRefIn(round: Round | null, id: number): Ref {
  for (const b of round?.boards ?? []) for (const p of [b.white, b.black]) if (p && p.id === id) return refOf(p);
  for (const p of [...(round?.byes ?? []).map((x) => x.player), ...(round?.pool ?? []).map((x) => x.player)]) if (p.id === id) return refOf(p);
  return id;
}
