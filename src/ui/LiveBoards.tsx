// Live board control: every board in the hall, as its box (Alnasl) last
// reported it, and the commands the arbiter can send it. The phone asks
// OpenPairings and nothing else; a command waits there until the box calls
// in and fetches it. A board never enters a result: "accept the board's
// result" is the arbiter's own tap, carried out by OpenPairings.
//
// Polled every `poll_seconds` while this screen (or a board's sheet on it)
// is open and the app is in the foreground; leaving the screen stops it.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { BoardCommand, BoardCommandRequest, Board, LiveBoards, LiveBox, LiveGame, LiveTable, Tournament } from "../api";
import { ApiError } from "../api";
import { pushBack } from "../back";
import { completeFen, fenProblem, moveSquares, parseFen, squareName, type FenProblem } from "../fen";
import { t as tr, type Key } from "../i18n";
import { alarmKeys, BUZZ_ALARMS, clearSnooze, snoozeBoard, snoozedUntil, useAlarmBuzz } from "../alarmBuzz";
import { useKeepAwake } from "../awake";
import {
  ago,
  alarmLabel,
  clockNow,
  commandKindLabel,
  commandStateText,
  finishLabel,
  formatAge,
  formatClock,
  guessedRuns,
  health,
  isFeedStale,
  isFinal,
  isTableStale,
  liveErrorText,
  plyName,
  runName,
  stateLabel,
  stateTone,
  type Health,
} from "../liveBoards";
import { textMatches } from "../fold";
import { liveGamePgn } from "../pgn";
import { shareText } from "../platform";
import { fanoutForeground, poll, watchForeground, type Foreground } from "../poll";
import type { LiveBoardTarget } from "../push";
import {
  clearSector,
  filterLiveTables,
  hasLiveAlarm,
  hasLiveMismatch,
  loadSector,
  saveSector,
  sectorScopeTournament,
  sortAlarmsFirst,
  type SectorFilter,
} from "../sector";
import type { Ctx } from "./App";
import { boardInQuestion, boardTitle, calledLine, capital } from "./boardName";
import { describeError, Empty, Loading, Notice, resultLabel, Sheet, TopBar, TryAgain } from "./common";
import { HoldButton } from "./HoldButton";
import { MosaicControls, useKioskMode, useMosaicPaging, type CycleSeconds, type MosaicCols } from "./MosaicControls";
import { SectorBar } from "./SectorBar";
import { useKept, type Kept } from "./kept";
import { ensurePieces, pieceRef, pieceSide } from "./pieces";
import "./liveBoards.css";

const keyOf = (x: { link_id: number | null; board: number | null }) => `${x.link_id}:${x.board}`;

function errorText(e: unknown): string {
  return liveErrorText(e) ?? describeError(e);
}

export function LiveBoardsScreen(props: {
  ctx: Ctx;
  t: Tournament;
  onClose: () => void;
  foreground?: Foreground;
  focusBoard?: LiveBoardTarget | null;
  /** One of the tournament's tabs rather than a screen over it: the way back is the tournament's own. */
  tab?: boolean;
  kept?: Kept;
}) {
  const { ctx, t, kept } = props;
  const scope = sectorScopeTournament(ctx.server.base, t.id);
  const [data, setData] = useKept<LiveBoards | null>(kept, "live.data", () => null);
  const [fetchedAt, setFetchedAt] = useKept<number | null>(kept, "live.at", () => null);
  const [pollMs, setPollMs] = useState(5000);
  const [error, setError] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [mosaic, setMosaic] = useKept(kept, "live.mosaic", () => false);
  const [cols, setCols] = useKept<MosaicCols>(kept, "live.cols", () => "auto");
  const [cycle, setCycle] = useState<CycleSeconds>(0);
  const [filter, setFilter] = useState<SectorFilter>(() => loadSector(scope));
  const [query, setQuery] = useKept(kept, "live.query", () => "");
  const [pinAlarms, setPinAlarms] = useState(true);
  const kiosk = useKioskMode();
  /** Commands this phone sent, as last heard of, by id: kept when they fall off the recent list. */
  const [mine, setMine] = useState<Record<number, BoardCommand>>({});
  const mineRef = useRef(mine);
  mineRef.current = mine;
  const [now, setNow] = useState(Date.now());
  const poller = useRef<{ now(): void } | null>(null);
  const focusedRef = useRef<LiveBoardTarget | null>(null);
  const close = useRef(props.onClose);
  close.current = props.onClose;
  const fg = useMemo(() => fanoutForeground(props.foreground ?? watchForeground), [props.foreground]);

  useEffect(() => {
    setFilter(loadSector(scope));
  }, [scope]);

  const updateFilter = (next: SectorFilter) => {
    setFilter(next);
    saveSector(scope, next);
  };

  const resetFilter = () => {
    setFilter({});
    clearSector(scope);
  };

  useEffect(() => (props.tab ? undefined : pushBack(() => close.current(), "screen")), [props.tab]);
  useKeepAwake();

  // Only buzz for alarms inside the arbiter's sector (table range + box).
  const sectorTables = useMemo(
    () => (data ? filterLiveTables(data.tables, { fromTable: filter.fromTable, toTable: filter.toTable, box: filter.box }) : null),
    [data, filter.fromTable, filter.toTable, filter.box],
  );
  useAlarmBuzz(sectorTables && alarmKeys(sectorTables.map((x) => ({ key: keyOf(x), alarms: x.alarms }))));

  // Push deep-link: open the board named in the notification once tables arrive.
  useEffect(() => {
    const target = props.focusBoard;
    if (!target || !data || focusedRef.current === target) return;
    const match = data.tables.find(
      (x) =>
        (target.linkId === undefined || x.link_id === target.linkId) &&
        (x.board === target.board || x.table === target.board || x.board_no === target.board || x.pairing?.board === target.board),
    );
    if (match) {
      focusedRef.current = target;
      setOpenKey(keyOf(match));
    }
  }, [data, props.focusBoard]);

  useEffect(() => {
    const tick = async () => {
      try {
        const next = await ctx.api.liveBoards(t.id);
        setData(next);
        setFetchedAt(Date.now());
        setPollMs(Math.max(1000, (next.poll_seconds || 5) * 1000));
        setError(null);
        // Ours that left the recent list and are not settled: asked one by one.
        const listed = new Set(next.commands.map((c) => c.id));
        const updates: Record<number, BoardCommand> = {};
        for (const c of next.commands) if (mineRef.current[c.id]) updates[c.id] = c;
        for (const c of Object.values(mineRef.current)) {
          if (listed.has(c.id) || isFinal(c)) continue;
          try {
            updates[c.id] = await ctx.api.boardCommand(t.id, c.id);
          } catch (e) {
            if (e instanceof ApiError && e.status === 404) updates[c.id] = { ...c, state: "expired" };
          }
        }
        if (Object.keys(updates).length) setMine((m) => ({ ...m, ...updates }));
        return next.poll_seconds;
      } catch (e) {
        setError(errorText(e));
        throw e;
      }
    };
    const p = poll(tick, 5, fg);
    poller.current = p;
    return () => {
      p.stop();
      poller.current = null;
    };
  }, [t.id, fg]);

  // The running clocks and the "ago"s move on between two reports, paused while hidden.
  useEffect(() => {
    let active = typeof document === "undefined" || document.visibilityState !== "hidden";
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) clearInterval(timer);
      if (active) timer = setInterval(() => setNow(Date.now()), 1000);
    };
    start();
    const undo = fg((isActive) => {
      active = isActive;
      if (active) {
        setNow(Date.now());
        start();
      } else if (timer) {
        clearInterval(timer);
        timer = null;
      }
    });
    return () => {
      undo();
      if (timer) clearInterval(timer);
    };
  }, [fg]);

  async function send(request: BoardCommandRequest): Promise<BoardCommand> {
    const command = await ctx.api.sendBoardCommand(t.id, request);
    setMine((m) => ({ ...m, [command.id]: command }));
    poller.current?.now();
    return command;
  }

  const boxes = useMemo(() => new Map((data?.boxes ?? []).map((b) => [b.link_id, b])), [data]);
  const open = data?.tables.find((x) => keyOf(x) === openKey) ?? null;
  const feedStale = isFeedStale(fetchedAt, pollMs, now, Boolean(error));

  const tablesInScope = useMemo(
    () => (data ? filterLiveTables(data.tables, { ...filter, alarmsOnly: false }, query) : []),
    [data, filter.fromTable, filter.toTable, filter.box, query],
  );
  const alarmCount = useMemo(() => tablesInScope.filter(hasLiveAlarm).length, [tablesInScope]);
  const filteredTables = useMemo(() => {
    if (!data) return [];
    const base = filterLiveTables(data.tables, filter, query);
    return pinAlarms ? sortAlarmsFirst(base, hasLiveAlarm) : base;
  }, [data, filter, query, pinAlarms]);

  const paging = useMosaicPaging(filteredTables.length, cols, cycle, open !== null, fg);
  const mosaicTables = paging.paginate ? filteredTables.slice(paging.startIdx, paging.endIdx) : filteredTables;
  const gridClass = cols === "auto" ? "live-mosaic-grid" : `live-mosaic-grid cols-${cols}`;

  return (
    <div class={`live-screen ${props.tab ? "in-tab" : ""} ${mosaic ? "is-mosaic" : ""} ${kiosk.kiosk ? "is-kiosk" : ""}`} id="live-boards">
      <TopBar
        title={tr("live.screen_title")}
        subtitle={t.name}
        onBack={props.onClose}
        backLabel={tr("common.back")}
        right={
          data && data.tables.length > 0 ? (
            <button
              type="button"
              id="live-mosaic-toggle"
              class={`btn small ${mosaic ? "primary" : ""}`}
              aria-pressed={mosaic}
              onClick={() => {
                if (mosaic) kiosk.exit();
                setMosaic((m) => !m);
              }}
            >
              {mosaic ? tr("live.list") : tr("live.mosaic")}
            </button>
          ) : undefined
        }
      />
      <main class="content">
        {data && feedStale && fetchedAt !== null && (
          <div class="live-stale-banner" id="live-stale-banner" role="status">
            <span>{tr("live.stale_banner", { age: formatAge(now - fetchedAt) })}</span>
            <button type="button" class="chip" id="live-stale-refresh" onClick={() => poller.current?.now()}>
              {tr("live.refresh_now")}
            </button>
          </div>
        )}
        {error && (
          <Notice kind="error" onClose={() => setError(null)}>
            {error}
          </Notice>
        )}
        {!data && !error && <Loading />}
        {!data && error && <TryAgain id="live-retry" onClick={() => poller.current?.now()} />}
        {data && (
          <>
            {data.boxes.length > 0 && (
              <div class="live-boxes" id="live-boxes">
                {data.boxes.map((b) => {
                  const selected = filter.box === String(b.link_id);
                  return (
                    <button
                      type="button"
                      key={b.link_id}
                      class={`live-box ${b.online ? "online" : "offline"} ${selected ? "selected" : ""}`}
                      id={`live-box-${b.link_id}`}
                      aria-pressed={selected}
                      onClick={() => updateFilter({ ...filter, box: selected ? undefined : String(b.link_id) })}
                    >
                      <span class="dot" aria-hidden="true" />
                      {b.name || tr("live.box_unnamed")} · {b.online ? tr("live.box_online") : tr("live.box_offline", { when: ago(b.last_seen_at, now) ?? tr("live.never") })}
                    </button>
                  );
                })}
              </div>
            )}
            {data.tables.length > 0 && (
              <SectorBar
                idPrefix="live"
                filter={filter}
                onChange={updateFilter}
                onClear={resetFilter}
                query={query}
                onQuery={setQuery}
                showAlarms
                alarmCount={alarmCount}
                pinAlarms={pinAlarms}
                onPinAlarms={setPinAlarms}
                shownCount={filteredTables.length}
                totalCount={data.tables.length}
              />
            )}
            {data.tables.length > 0 && mosaic && (
              <MosaicControls
                idPrefix="live"
                cols={cols}
                onCols={setCols}
                cycle={cycle}
                onCycle={setCycle}
                page={paging.page}
                pages={paging.pages}
                onPage={paging.setPage}
                kiosk={kiosk.kiosk}
                onToggleKiosk={kiosk.toggle}
              />
            )}
            {data.tables.length === 0 && <Empty>{data.boxes.length ? tr("live.no_tables") : tr("live.no_boxes")}</Empty>}
            {data.tables.length > 0 && filteredTables.length === 0 && <Empty>{tr("sector.none_match")}</Empty>}
            {filteredTables.length > 0 && !mosaic && (
              <ul class="list live-list" id="live-tables">
                {filteredTables.map((x) => {
                  const tableStale = feedStale || isTableStale(x, now, fetchedAt);
                  return <TableRow key={keyOf(x)} table={x} box={boxes.get(x.link_id)} now={now} stale={tableStale} onOpen={() => setOpenKey(keyOf(x))} />;
                })}
              </ul>
            )}
            {filteredTables.length > 0 && mosaic && (
              <div class={gridClass} id="live-mosaic">
                {mosaicTables.map((x) => {
                  const tableStale = feedStale || isTableStale(x, now, fetchedAt);
                  return <MosaicCard key={keyOf(x)} table={x} now={now} stale={tableStale} onOpen={() => setOpenKey(keyOf(x))} />;
                })}
              </div>
            )}
            <p class="fine">{tr("live.fine")}</p>
          </>
        )}
      </main>
      {kiosk.kiosk && (
        <button type="button" class="btn kiosk-exit" id="live-kiosk-exit" onClick={kiosk.exit}>
          {tr("mosaic.exit_fullscreen")}
        </button>
      )}
      {open && data && (
        <BoardSheet
          ctx={ctx}
          t={t}
          table={open}
          box={boxes.get(open.link_id)}
          round={data.round}
          now={now}
          stale={feedStale || isTableStale(open, now, fetchedAt)}
          commands={commandsFor(open, data.commands, mine)}
          send={send}
          onClose={() => setOpenKey(null)}
        />
      )}
    </div>
  );
}

/** The commands about one board, newest first: the server's recent list, and ours it no longer lists. */
export function commandsFor(table: LiveTable, recent: BoardCommand[], mine: Record<number, BoardCommand>): BoardCommand[] {
  const about = (c: BoardCommand) => (c.kind === "accept_result" ? !!table.game && c.game === table.game : c.link_id === table.link_id && c.board === table.board);
  const byId = new Map<number, BoardCommand>();
  for (const c of Object.values(mine)) if (about(c)) byId.set(c.id, c);
  for (const c of recent) if (about(c)) byId.set(c.id, c);
  return [...byId.values()].sort((a, b) => b.id - a.id).slice(0, 6);
}

function pairingLine(x: LiveTable): string | null {
  if (!x.pairing) return null;
  return `${x.pairing.label}. ${x.pairing.white ?? "–"} – ${x.pairing.black ?? "–"}`;
}

function TableRow(props: { table: LiveTable; box: LiveBox | undefined; now: number; stale: boolean; onOpen: () => void }) {
  const x = props.table;
  const h = health({ connected: x.connected, stale: props.stale });
  return (
    <li class="row">
      <button type="button" class="row-main live-row" id={`live-table-${x.link_id}-${x.board}`} onClick={props.onOpen}>
        <MiniBoard fen={x.fen} lastMove={x.last_move} flipped={x.flipped} size="small" />
        <span class="live-row-text">
          <span class="row-title">
            {boardTitle(x)}
            <StateBadge state={x.state} />
          </span>
          <span class="row-sub">{pairingLine(x) ?? (x.game ? tr("live.unknown_game") : tr("live.no_pairing"))}</span>
          <HealthLine table={x} box={props.box} now={props.now} health={h} />
          <Chips table={x} />
          <ResultLine table={x} />
        </span>
      </button>
    </li>
  );
}

function MosaicCard(props: { table: LiveTable; now: number; stale: boolean; onOpen: () => void }) {
  const x = props.table;
  const h = health({ connected: x.connected, stale: props.stale });
  const mismatch = hasLiveMismatch(x);
  const wMs = clockNow(x, "white", props.now, props.stale);
  const bMs = clockNow(x, "black", props.now, props.stale);
  const top = x.flipped
    ? { name: x.pairing?.white, ms: wMs, run: !props.stale && x.running === "white" }
    : { name: x.pairing?.black, ms: bMs, run: !props.stale && x.running === "black" };
  const bot = x.flipped
    ? { name: x.pairing?.black, ms: bMs, run: !props.stale && x.running === "black" }
    : { name: x.pairing?.white, ms: wMs, run: !props.stale && x.running === "white" };
  const alarm = x.alarms.length > 0 || x.guessed_plies.length > 0 || mismatch || h === "lost";
  const tone = alarm ? "bad" : h === "stale" ? "warn" : stateTone(x.state);
  return (
    <button
      type="button"
      class={`live-mosaic-card tone-${tone}`}
      id={`live-mosaic-${x.link_id}-${x.board}`}
      onClick={props.onOpen}
    >
      <span class="live-mosaic-head">
        <span class="live-mosaic-title">{x.pairing?.label ? `#${x.pairing.label}` : boardTitle(x)}</span>
        <StateBadge state={x.state} />
      </span>
      <span class="live-mosaic-side">
        <span class="live-mosaic-who">{top.name ?? "–"}</span>
        {top.ms !== null && <span class={`live-mosaic-clk ${top.run ? "running" : ""} ${props.stale ? "frozen" : ""}`}>{formatClock(top.ms)}</span>}
      </span>
      <MiniBoard fen={x.fen} lastMove={x.last_move} flipped={x.flipped} size="mosaic" />
      <span class="live-mosaic-side">
        <span class="live-mosaic-who">{bot.name ?? "–"}</span>
        {bot.ms !== null && <span class={`live-mosaic-clk ${bot.run ? "running" : ""} ${props.stale ? "frozen" : ""}`}>{formatClock(bot.ms)}</span>}
      </span>
      <Chips table={x} health={h} mismatch={mismatch} />
    </button>
  );
}

function StateBadge(props: { state: string }) {
  return <span class={`live-state ${stateTone(props.state)}`}>{stateLabel(props.state)}</span>;
}

function HealthLine(props: { table: LiveTable; box: LiveBox | undefined; now: number; health: Health }) {
  const seen = ago(props.table.last_seen, props.now);
  return (
    <span class={`live-health ${props.health}`}>
      <span class="dot" aria-hidden="true" />
      {tr(`live.health.${props.health}` as Key)}
      {seen && ` · ${tr("live.last_seen", { when: seen })}`}
      {props.box && !props.box.online && ` · ${tr("live.box_down")}`}
    </span>
  );
}

function Chips(props: { table: LiveTable; health?: Health; mismatch?: boolean }) {
  const x = props.table;
  const showHealth = props.health === "lost" || props.health === "stale";
  if (!x.alarms.length && !x.draft && !x.guessed_plies.length && !showHealth && !props.mismatch) return null;
  return (
    <span class="live-chips">
      {props.health === "lost" && <span class="live-chip alarm">{tr("live.health.lost")}</span>}
      {props.health === "stale" && <span class="live-chip">{tr("live.health.stale")}</span>}
      {props.mismatch && <span class="live-chip alarm">{tr("live.mismatch_short")}</span>}
      {x.alarms.map((a) => (
        <span key={a} class="live-chip alarm" title={x.alarm_detail ?? undefined}>
          {alarmLabel(a)}
        </span>
      ))}
      {x.draft && <span class="live-chip draft">{tr("live.draft_waiting")}</span>}
      {x.guessed_plies.length > 0 && <span class="live-chip alarm">{tr("live.guessed_n", { n: x.guessed_plies.length })}</span>}
    </span>
  );
}

function ResultLine(props: { table: LiveTable }) {
  const x = props.table;
  const arbiter = x.pairing?.result ?? null;
  const seen = x.board_result;
  if (!arbiter && !seen) return null;
  const differs = !!arbiter && !!seen && arbiter !== seen;
  return (
    <span class={`live-results ${differs ? "mismatch" : ""}`}>
      {tr("live.arbiter_result", { result: arbiter ? resultLabel(arbiter) : "–" })} · {tr("live.board_result", { result: seen ? resultLabel(seen) : "–" })}
      {differs && ` · ${tr("live.differs")}`}
    </span>
  );
}

/** The position, drawn from a FEN: 64 squares, the last move marked, White at the bottom unless flipped. */
interface MiniBoardProps {
  fen: string | null;
  lastMove: string | null;
  flipped: boolean;
  size?: "small" | "large" | "mosaic";
  diffSquares?: string[];
}

// Drawn again only when what it shows changes: the list redraws every second
// for the clocks, and 64 squares a table add up. The same vnode handed back
// is skipped by Preact. (Not preact/compat's memo: compat rewires onChange
// app-wide.)
export function MiniBoard(props: MiniBoardProps) {
  const diffKey = props.diffSquares?.join(",") ?? "";
  useLayoutEffect(ensurePieces, []);
  return useMemo(() => drawBoard(props), [props.fen, props.lastMove, props.flipped, props.size, diffKey]);
}

function drawBoard(props: MiniBoardProps) {
  const squares = parseFen(props.fen);
  const size = props.size ?? "large";
  if (!squares) {
    return (
      <span class={`mini-board ${size} empty`} role="img" aria-label={tr("live.no_position")}>
        {size === "large" && tr("live.no_position")}
      </span>
    );
  }
  const marked = moveSquares(props.lastMove);
  const diffSet = props.diffSquares?.length ? new Set(props.diffSquares) : null;
  const order = props.flipped ? [...squares.keys()].reverse() : [...squares.keys()];
  const at = (n: number) => ({ x: n % 8, y: Math.floor(n / 8) });
  const isDark = (n: number) => (Math.floor(n / 8) + (n % 8)) % 2 === 1;
  return (
    <span class={`mini-board ${size}`} role="img" aria-label={props.fen ?? ""} data-flipped={props.flipped ? "true" : "false"}>
      <svg viewBox="0 0 8 8" aria-hidden="true">
        {order.map((i, n) => {
          const last = marked && (marked[0] === i || marked[1] === i);
          const diff = diffSet?.has(squareName(i));
          const cls = ["sq", isDark(n) ? "dark" : "light", last ? "last" : "", diff ? "diff" : ""].filter(Boolean).join(" ");
          return <rect key={i} class={cls} data-square={squareName(i)} {...at(n)} width="1" height="1" />;
        })}
        {order.map((i, n) => marked && (marked[0] === i || marked[1] === i) && <rect key={`m${i}`} class="moved" {...at(n)} width="1" height="1" />)}
        {size === "large" &&
          Array.from({ length: 8 }, (_, k) => (
            <g key={`c${k}`}>
              <text class={`coord ${isDark(56 + k) ? "on-dark" : "on-light"}`} x={k + 0.04} y="7.96">
                {squareName(order[56 + k])[0]}
              </text>
              <text class={`coord ${isDark(k * 8 + 7) ? "on-dark" : "on-light"}`} x="7.96" y={k + 0.2} text-anchor="end">
                {squareName(order[k * 8 + 7])[1]}
              </text>
            </g>
          ))}
        {order.map((i, n) => {
          const piece = squares[i];
          return piece && <use key={`p${i}`} class={`pc ${pieceSide(piece)}`} data-on={squareName(i)} href={pieceRef(piece)} {...at(n)} width="1" height="1" />;
        })}
        {diffSet && order.map((i, n) => diffSet.has(squareName(i)) && <rect key={`d${i}`} class="differs" x={at(n).x + 0.05} y={at(n).y + 0.05} width="0.9" height="0.9" />)}
      </svg>
    </span>
  );
}

// ---------------------------------------------------------------------------
// One board's sheet: the position, the clocks, the moves, the commands.

type Panel = "link" | "fen" | "takeback" | "finish" | null;
interface Ask {
  title: string;
  text: string;
  yes: string;
  danger: boolean;
  request: BoardCommandRequest;
}

function BoardSheet(props: {
  ctx: Ctx;
  t: Tournament;
  table: LiveTable;
  box: LiveBox | undefined;
  round: number | null;
  now: number;
  stale: boolean;
  commands: BoardCommand[];
  send: (r: BoardCommandRequest) => Promise<BoardCommand>;
  onClose: () => void;
}) {
  const { ctx, t, table: x } = props;
  const [game, setGame] = useState<LiveGame | null>(null);
  const [gameError, setGameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastFailed, setLastFailed] = useState<BoardCommandRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [shared, setShared] = useState<string | null>(null);
  const [, setSnoozeTick] = useState(0);
  const canCommand = !t.read_only;

  // The moves: when the sheet opens, and again whenever the board has more (or fewer).
  useEffect(() => {
    setGameError(null);
    if (!x.game) {
      setGame(null);
      return;
    }
    let live = true;
    ctx.api.liveGame(t.id, x.game).then(
      (g) => live && setGame(g),
      (e) => {
        if (!live) return;
        setGame(null);
        setGameError(e instanceof ApiError && e.code === "game_not_found" ? tr("live.no_moves") : errorText(e));
      },
    );
    return () => {
      live = false;
    };
  }, [x.game, x.plies]);

  const box = (kind: Exclude<BoardCommandRequest["kind"], "accept_result">, args: Record<string, unknown> = {}): BoardCommandRequest => ({
    kind,
    link_id: x.link_id,
    board: x.board,
    ...(x.game ? { game: x.game } : {}),
    args,
  });

  async function go(request: BoardCommandRequest) {
    setBusy(true);
    setError(null);
    setLastFailed(null);
    try {
      await props.send(request);
      setAsk(null);
      setPanel(null);
    } catch (e) {
      setAsk(null);
      setError(errorText(e));
      setLastFailed(request);
    } finally {
      setBusy(false);
    }
  }

  async function sharePgn(g: LiveGame) {
    const players = `${x.pairing?.white ?? "?"} - ${x.pairing?.black ?? "?"}`;
    const outcome = await shareText(players, liveGamePgn(x, g, t.name));
    setShared(outcome === "copied" ? tr("common.copied") : outcome === "failed" ? tr("common.could_not_share") : null);
  }

  const confirm = (key: string, request: BoardCommandRequest, vars: Record<string, string | number> = {}, danger = true) =>
    setAsk({
      title: capital(tr(`live.ask.${key}.title` as Key, vars)),
      text: tr(`live.ask.${key}.text` as Key, vars),
      yes: tr(`live.ask.${key}.yes` as Key, vars),
      danger,
      request,
    });

  const white = x.pairing?.white ?? tr("live.white");
  const black = x.pairing?.black ?? tr("live.black");
  const canAccept = !!x.board_result && !!x.pairing && x.pairing.result === null && !!x.game;
  const runs = guessedRuns(x.guessed_plies);
  const pending = props.commands.filter((c) => !isFinal(c));
  const boardKey = keyOf(x);
  const snoozeUntil = snoozedUntil(boardKey, props.now);
  const hasBuzzable = x.alarms.some((a) => BUZZ_ALARMS.includes(a));

  return (
    <Sheet title={boardTitle(x)} onClose={props.onClose}>
      <div id="live-sheet">
        <p class="sheet-sub">
          {pairingLine(x) ?? tr("live.no_pairing")}
          <StateBadge state={x.state} />
        </p>
        {calledLine(x) && (
          <p class="fine" id="live-called">
            {calledLine(x)}
          </p>
        )}
        <HealthLine table={x} box={props.box} now={props.now} health={health({ connected: x.connected, stale: props.stale })} />
        {x.alarm_detail && <p class="live-alarm-detail">{x.alarm_detail}</p>}
        <Chips table={x} />
        {(hasBuzzable || snoozeUntil !== null) && (
          <div class="live-snooze-row">
            <button
              type="button"
              class={`chip ${snoozeUntil !== null ? "active" : ""}`}
              id="live-snooze"
              onClick={() => {
                if (snoozeUntil !== null) clearSnooze(boardKey);
                else snoozeBoard(boardKey);
                setSnoozeTick((n) => n + 1);
              }}
            >
              {snoozeUntil !== null
                ? tr("live.snoozed", { m: Math.max(1, Math.ceil((snoozeUntil - props.now) / 60_000)) })
                : tr("live.snooze")}
            </button>
          </div>
        )}

        <div class="live-clock-row">
          <Clock label={x.flipped ? white : black} side={x.flipped ? "white" : "black"} table={x} now={props.now} frozen={props.stale} />
        </div>
        <MiniBoard fen={x.fen} lastMove={x.last_move} flipped={x.flipped} />
        <div class="live-clock-row">
          <Clock label={x.flipped ? black : white} side={x.flipped ? "black" : "white"} table={x} now={props.now} frozen={props.stale} />
        </div>
        {x.running && x.running !== "none" && !props.stale && <p class="fine">{tr("live.clock_approx")}</p>}

        <ResultLine table={x} />

        {error && (
          <Notice
            kind="error"
            onClose={() => {
              setError(null);
              setLastFailed(null);
            }}
          >
            <span>{error}</span>
            {lastFailed && (
              <>
                {" "}
                <button type="button" class="chip" id="live-cmd-retry" disabled={busy} onClick={() => void go(lastFailed)}>
                  {tr("live.retry")}
                </button>
              </>
            )}
          </Notice>
        )}

        {props.commands.length > 0 && (
          <>
            <h3>{tr("live.commands")}</h3>
            <ul class="live-commands" id="live-commands">
              {props.commands.map((c) => (
                <li key={c.id} class={`live-command ${c.state}`} id={`live-command-${c.id}`}>
                  <strong>{commandKindLabel(c.kind)}</strong> <span>{commandStateText(c)}</span>
                </li>
              ))}
            </ul>
          </>
        )}

        {canCommand && (
          <>
            {canAccept && (
              <HoldButton
                class="primary block"
                id="cmd-accept-result"
                disabled={busy}
                onLock={() =>
                  confirm("accept_result", { kind: "accept_result", game: x.game! }, { result: resultLabel(x.board_result!), white, black }, false)
                }
              >
                {tr("live.accept_result", { result: resultLabel(x.board_result!) })}
              </HoldButton>
            )}

            {runs.length > 0 && (
              <>
                <h3>{tr("live.guessed_title")}</h3>
                {runs.map((run) => (
                  <div class="live-guess" key={run[0]} id={`guess-${run[0]}`}>
                    <span>{tr("live.guessed_run", { moves: runName(run) })}</span>
                    <button type="button" class="chip" id={`cmd-confirm-guess-${run[0]}`} disabled={busy} onClick={() => go(box("confirm_guess", { ply: run[0] }))}>
                      {tr("live.confirm_guess")}
                    </button>
                    <button
                      type="button"
                      class="chip danger"
                      id={`cmd-reject-guess-${run[0]}`}
                      disabled={busy}
                      onClick={() => confirm("reject_guess", box("reject_guess", { ply: run[0] }), { moves: runName(run) })}
                    >
                      {tr("live.reject_guess")}
                    </button>
                  </div>
                ))}
              </>
            )}

            {x.draft && (
              <>
                <h3>{tr("live.draft_title")}</h3>
                <p class="fine">{tr("live.draft_text", { from: x.draft.from_ply ? plyName(x.draft.from_ply) : "1.", n: x.draft.plies ?? "?", reason: x.draft.reason ?? "-" })}</p>
                <div class="live-actions">
                  <button type="button" class="btn" id="cmd-accept-draft" disabled={busy} onClick={() => go(box("accept_draft", { draft: x.draft!.id }))}>
                    {tr("live.accept_draft")}
                  </button>
                  <button
                    type="button"
                    class="btn danger"
                    id="cmd-dismiss-draft"
                    disabled={busy}
                    onClick={() => confirm("dismiss_draft", box("dismiss_draft", { draft: x.draft!.id }))}
                  >
                    {tr("live.dismiss_draft")}
                  </button>
                </div>
              </>
            )}
          </>
        )}

        <h3>{tr("live.moves")}</h3>
        <Moves game={game} error={gameError} guessed={x.guessed_plies} hasGame={!!x.game} />
        {game && game.moves.length > 0 && (
          <button type="button" class="btn block" id="live-share-pgn" onClick={() => void sharePgn(game)}>
            {tr("box.share_pgn")}
          </button>
        )}
        {shared && <p class="fine">{shared}</p>}

        {canCommand && (
          <>
            <h3>{tr("live.board_actions")}</h3>
            <div class="live-actions">
              <button type="button" class="btn" id="cmd-flip" disabled={busy} onClick={() => go(box("flip", { flipped: !x.flipped }))}>
                {tr("live.flip")}
              </button>
              <button type="button" class="btn" id="cmd-resync" disabled={busy} onClick={() => go(box("resync"))}>
                {tr("live.resync")}
              </button>
              <button type="button" class="btn" id="cmd-link" disabled={busy} onClick={() => setPanel("link")}>
                {x.game ? tr("live.relink") : tr("live.link")}
              </button>
              {(x.game || x.round !== null) && (
                <button type="button" class="btn danger" id="cmd-unlink" disabled={busy} onClick={() => confirm("unlink", box("unlink"), { name: boardInQuestion(x) })}>
                  {tr("live.unlink")}
                </button>
              )}
              <button type="button" class="btn danger" id="cmd-takeback" disabled={busy} onClick={() => setPanel("takeback")}>
                {tr("live.takeback")}
              </button>
              <button type="button" class="btn danger" id="cmd-set-position" disabled={busy} onClick={() => setPanel("fen")}>
                {tr("live.set_position")}
              </button>
              <button type="button" class="btn danger" id="cmd-finish" disabled={busy} onClick={() => setPanel("finish")}>
                {tr("live.finish")}
              </button>
              <button type="button" class="btn danger" id="cmd-restart" disabled={busy} onClick={() => confirm("restart", box("restart"), { name: boardInQuestion(x) })}>
                {tr("live.restart")}
              </button>
            </div>
            {pending.length > 0 && <p class="fine">{tr("live.pending_hint")}</p>}
          </>
        )}
      </div>

      {panel === "link" && (
        <LinkPanel
          ctx={ctx}
          t={t}
          round={props.round ?? x.round}
          onClose={() => setPanel(null)}
          onPick={(r, b) => confirmLink(r, b)}
        />
      )}
      {panel === "fen" && <FenPanel initial={x.fen ?? ""} onClose={() => setPanel(null)} onSend={(fen) => confirm("set_position", box("set_position", { fen }), { fen })} />}
      {panel === "takeback" && <TakebackPanel onClose={() => setPanel(null)} onSend={(n) => confirm("takeback", box("takeback", { plies: n }), { n: n === 1 ? tr("live.plies_one") : tr("live.plies_other", { n }) })} />}
      {panel === "finish" && (
        <FinishPanel onClose={() => setPanel(null)} onSend={(result) => confirm("finish", box("finish", { result }), { result: finishLabel(result) })} />
      )}

      {ask && (
        <Sheet title={ask.title} onClose={() => setAsk(null)}>
          <div id="live-confirm">
            <p>{ask.text}</p>
            <button type="button" class={`btn block ${ask.danger ? "danger" : "primary"}`} id="live-confirm-yes" disabled={busy} onClick={() => go(ask.request)}>
              {ask.yes}
            </button>
            <button type="button" class="btn block" id="live-confirm-no" onClick={() => setAsk(null)}>
              {tr("common.keep")}
            </button>
          </div>
        </Sheet>
      )}
    </Sheet>
  );

  function confirmLink(round: number, b: Board) {
    const who = `${b.white?.name ?? "–"} – ${b.black?.name ?? "–"}`;
    setPanel(null);
    // Linking is not destructive in itself, but moving a board that plays a game is: asked when it does.
    if (x.game) confirm("link", box("link", { round, board_no: b.board }), { label: b.label, round, who });
    else go(box("link", { round, board_no: b.board }));
  }
}

function Clock(props: { label: string; side: "white" | "black"; table: LiveTable; now: number; frozen: boolean }) {
  const ms = clockNow(props.table, props.side, props.now, props.frozen);
  const running = !props.frozen && props.table.running === props.side;
  return (
    <span class={`live-clock ${props.side} ${running ? "running" : ""} ${props.frozen ? "frozen" : ""}`} id={`live-clock-${props.side}`}>
      <span class="who">{props.label}</span>
      <span class="time">{formatClock(ms)}</span>
    </span>
  );
}

function Moves(props: { game: LiveGame | null; error: string | null; guessed: number[]; hasGame: boolean }) {
  if (!props.hasGame) return <p class="fine">{tr("live.no_game")}</p>;
  if (props.error) return <p class="fine">{props.error}</p>;
  if (!props.game) return <Loading />;
  const g = props.game;
  if (!g.moves.length) return <p class="fine">{tr("live.no_moves_yet")}</p>;
  const guessed = new Set(props.guessed);
  const clocks = Array.isArray(g.move_clocks) ? g.move_clocks : [];
  const pairs: { n: number; plies: [number, string, number | null][] }[] = [];
  g.moves.forEach((san, i) => {
    const ply = i + 1;
    const clk = typeof clocks[i] === "number" ? clocks[i] : null;
    if (ply % 2 === 1) pairs.push({ n: (ply + 1) / 2, plies: [] });
    pairs[pairs.length - 1].plies.push([ply, san, clk]);
  });
  return (
    <>
      {(g.reconstructed || g.guessed) && <p class="fine">{g.guessed ? tr("live.moves_guessed") : tr("live.moves_reconstructed")}</p>}
      <ol class="live-moves" id="live-moves">
        {pairs.map((p) => (
          <li key={p.n}>
            <span class="n">{p.n}.</span>
            {p.plies.map(([ply, san, clk]) => (
              <span key={ply} class={guessed.has(ply) ? "guessed" : ""} data-ply={ply}>
                {san}
                {clk !== null && <span class="move-clk">{formatClock(clk)}</span>}
              </span>
            ))}
          </li>
        ))}
      </ol>
    </>
  );
}

function LinkPanel(props: { ctx: Ctx; t: Tournament; round: number | null; onClose: () => void; onPick: (round: number, b: Board) => void }) {
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const n = props.round;

  useEffect(() => {
    if (!n) return;
    props.ctx.api.round(props.t.id, n).then(
      (r) => setBoards(r.boards.filter((b) => b.board !== null && !b.bye)),
      (e) => setError(describeError(e)),
    );
  }, [n]);

  const shown = boards ? boards.filter((b) => textMatches(query, [b.label, b.board, b.white?.name, b.black?.name])) : null;

  return (
    <Sheet title={n ? tr("live.link_title", { round: n }) : tr("live.link")} onClose={props.onClose}>
      {!n && <Empty>{tr("live.link_no_round")}</Empty>}
      {error && <Notice kind="error">{error}</Notice>}
      {n && !boards && !error && <Loading />}
      {boards && boards.length === 0 && <Empty>{tr("live.link_no_boards")}</Empty>}
      {boards && boards.length > 0 && (
        <>
          <input
            type="search"
            class="link-search"
            id="live-link-search"
            placeholder={tr("sector.search")}
            aria-label={tr("sector.search")}
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          {shown && shown.length === 0 ? (
            <Empty>{tr("sector.none_match")}</Empty>
          ) : (
            <ul class="list compact" id="live-link-boards">
              {(shown ?? []).map((b) => (
                <li key={b.id} class="row">
                  <button type="button" class="row-main" id={`live-link-${b.id}`} onClick={() => props.onPick(n!, b)}>
                    <span class="row-title">
                      {b.label}. {b.white?.name ?? "–"} – {b.black?.name ?? "–"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Sheet>
  );
}

function FenPanel(props: { initial: string; onClose: () => void; onSend: (fen: string) => void }) {
  const [fen, setFen] = useState(props.initial);
  const [problem, setProblem] = useState<FenProblem | null>(null);
  const preview = parseFen(fen);
  function submit(e: Event) {
    e.preventDefault();
    const p = fenProblem(fen);
    setProblem(p);
    if (!p) props.onSend(completeFen(fen));
  }
  return (
    <Sheet title={tr("live.set_position")} onClose={props.onClose} dirty={fen !== props.initial}>
      <form class="form" id="live-fen-form" onSubmit={submit}>
        <label for="live-fen">{tr("live.fen_label")}</label>
        <textarea id="live-fen" rows={3} value={fen} spellcheck={false} autocapitalize="off" onInput={(e) => setFen((e.target as HTMLTextAreaElement).value)} />
        {problem && (
          <p class="live-fen-problem" id="live-fen-problem" role="alert">
            {tr(`live.fen.${problem}` as Key)}
          </p>
        )}
        {preview && <MiniBoard fen={fen} lastMove={null} flipped={false} />}
        <p class="fine">{tr("live.fen_hint")}</p>
        <button type="submit" class="btn danger block" id="live-fen-send">
          {tr("live.fen_send")}
        </button>
      </form>
    </Sheet>
  );
}

function TakebackPanel(props: { onClose: () => void; onSend: (n: number) => void }) {
  const [n, setN] = useState(1);
  return (
    <Sheet title={tr("live.takeback")} onClose={props.onClose}>
      <p class="sheet-sub">{tr("live.takeback_text")}</p>
      <div class="live-stepper">
        <button type="button" class="btn" id="takeback-less" disabled={n <= 1} onClick={() => setN(n - 1)} aria-label={tr("live.fewer")}>
          −
        </button>
        <span id="takeback-n">{n === 1 ? tr("live.plies_one") : tr("live.plies_other", { n })}</span>
        <button type="button" class="btn" id="takeback-more" disabled={n >= 20} onClick={() => setN(n + 1)} aria-label={tr("live.more")}>
          +
        </button>
      </div>
      <button type="button" class="btn danger block" id="takeback-send" onClick={() => props.onSend(n)}>
        {tr("live.takeback")}
      </button>
    </Sheet>
  );
}

const FINISH_RESULTS = ["1-0", "1/2-1/2", "0-1", "*"];

function FinishPanel(props: { onClose: () => void; onSend: (result: string) => void }) {
  return (
    <Sheet title={tr("live.finish")} onClose={props.onClose}>
      <p class="sheet-sub">{tr("live.finish_text")}</p>
      <div class="result-grid live-finish">
        {FINISH_RESULTS.map((r) => (
          <HoldButton key={r} id={`finish-${r.replace(/\W/g, "_")}`} onLock={() => props.onSend(r)}>
            {finishLabel(r)}
          </HoldButton>
        ))}
      </div>
    </Sheet>
  );
}

