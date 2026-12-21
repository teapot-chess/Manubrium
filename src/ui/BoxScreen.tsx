// The hall box, from the phone: scan the code on the box's Setup page, give
// the PIN, and do the hall's work walking between the tables - number the
// boards by touching them, link them, follow the round, repair a game
// (BoxBoard.tsx). It talks to the box and to nothing else (src/box.ts).
//
// The boxes signed in to are kept (BoxList.tsx), so that the PIN is typed
// once and not every club evening.
//
// Polled every two seconds while this screen is open and the app is in the
// foreground: a touched board has to light up while the piece is still in
// the arbiter's hand.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { OfflineError, type Tournament } from "../api";
import { pushBack } from "../back";
import {
  BoxError,
  boxClient,
  boxStore,
  byTable,
  NoBoxApi,
  readBoxAddress,
  type BoxAddress,
  type BoxAnswer,
  type BoxBoard,
  type BoxClient,
  type BoxPorts,
  type BoxState,
  type BoxTournament,
  type Boxes,
  type SavedBox,
} from "../box";
import { buzz } from "../haptics";
import { alarmKeys, useAlarmBuzz } from "../alarmBuzz";
import { useKeepAwake } from "../awake";
import { t as tr, type Key } from "../i18n";
import { ago, formatAge, formatClock, isFeedStale, stateLabel, stateTone } from "../liveBoards";
import { native, scanQr, vaultOnly } from "../platform";
import { fanoutForeground, poll, watchForeground, type Foreground } from "../poll";
import { clearSector, filterBoxBoards, hasBoxAlarm, loadSector, saveSector, sectorScopeBox, sortAlarmsFirst, type SectorFilter } from "../sector";
import type { Ctx } from "./App";
import { BoxBoardSheet } from "./BoxBoard";
import { BoxList } from "./BoxList";
import { describeError, Empty, Loading, Notice, resultLabel, Sheet, TopBar } from "./common";
import { MiniBoard } from "./LiveBoards";
import { MosaicControls, useKioskMode, useMosaicPaging, type CycleSeconds, type MosaicCols } from "./MosaicControls";
import { SectorBar } from "./SectorBar";
import "./liveBoards.css";
import "./box.css";

// Looked up at the call, not at import: this screen is imported by screens that never open it.
const store = boxStore({ get: (key) => vaultOnly.get(key), set: (key, value) => vaultOnly.set(key, value) });

/** The box client words its own "no answer": describeError would speak of the server. */
const say = (e: unknown) => (e instanceof OfflineError ? e.message : describeError(e));

export interface BoxScreenProps {
  onClose: () => void;
  /** Opened from a tournament: its board code can be handed to the box. */
  tournament?: { ctx: Ctx; t: Tournament };
  /** A scanned or pasted address from another screen. */
  initial?: string;
  foreground?: Foreground;
}

type Stage =
  | { at: "loading" }
  | { at: "list" }
  | { at: "address" }
  | { at: "pin"; address: BoxAddress; name: string }
  | { at: "no_api"; page: string }
  | { at: "hall"; box: SavedBox };

export function BoxScreen(props: BoxScreenProps) {
  const [stage, setStage] = useState<Stage>({ at: "loading" });
  const [known, setKnown] = useState<Boxes>({ boxes: [], last: null });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mosaic, setMosaic] = useState(false);
  const kiosk = useKioskMode();
  const close = useRef(props.onClose);
  close.current = props.onClose;

  useEffect(() => {
    if (stage.at !== "hall") {
      setMosaic(false);
      kiosk.exit();
    }
  }, [stage.at]);

  useEffect(() => pushBack(() => close.current(), "screen"), []);

  /** The saved boxes as they are now; a vault that cannot be read says so. */
  async function reload(): Promise<Boxes> {
    try {
      const held = await store.all();
      setKnown(held);
      return held;
    } catch {
      setError(tr("box.err.vault"));
      return { boxes: [], last: null };
    }
  }

  useEffect(() => {
    void (async () => {
      const held = await reload();
      const preferred = held.last
        ? held.boxes.find((b) => b.base === held.last && b.token)
        : held.boxes.length === 1 && held.boxes[0].token
          ? held.boxes[0]
          : undefined;
      if (props.initial) {
        setStage({ at: "address" });
        await connect(props.initial);
      } else if (preferred) {
        // The last used box, or the only box this phone knows: straight in.
        setStage({ at: "list" });
        await openSaved(preferred);
      } else {
        setStage({ at: held.boxes.length ? "list" : "address" });
      }
    })();
  }, []);

  async function enter(box: SavedBox) {
    await store.used(box.base).catch(() => undefined);
    setStage({ at: "hall", box });
  }

  /** Signed in: kept for next time, under the arbiter's own name for it if it has one. */
  async function remember(base: string, token: string, name: string) {
    const held = await store.all().catch(() => null);
    const before = held?.boxes.find((b) => b.base === base);
    const label = before && before.label !== before.boxName ? before.label : name;
    const box = { base, label, boxName: name, token };
    // A vault that refuses leaves this visit working and nothing behind.
    await store.save(box).catch(() => setError(tr("box.err.vault")));
    await reload();
    setStage({ at: "hall", box });
  }

  // What answers at the address is asked first, without the token: another
  // network's device on the same address is not handed it.
  async function reach(address: BoxAddress, saved: SavedBox | undefined) {
    setBusy(true);
    try {
      const info = await boxClient(address.base, null).info();
      if (address.code && info.sign_in === "code") await remember(address.base, await boxClient(address.base, null).signIn({ code: address.code }), info.name);
      else if (saved?.token && info.name === saved.boxName) await enter(saved);
      else if (info.sign_in === "pin") setStage({ at: "pin", address, name: info.name });
      else {
        setStage({ at: "address" });
        setError(tr("box.needs_code"));
      }
    } catch (e) {
      if (e instanceof NoBoxApi) setStage({ at: "no_api", page: address.page });
      else setError(say(e));
    } finally {
      setBusy(false);
    }
  }

  async function connect(text: string) {
    setError(null);
    const address = readBoxAddress(text);
    if ("problem" in address) {
      setError(tr(`box.address.${address.problem}` as Key));
      return;
    }
    const held = await store.all().catch(() => null);
    await reach(address, held?.boxes.find((b) => b.base === address.base));
  }

  async function openSaved(box: SavedBox) {
    setError(null);
    await reach({ base: box.base, page: box.base }, box);
  }

  async function signIn(address: BoxAddress, name: string, pin: string) {
    setError(null);
    setBusy(true);
    try {
      await remember(address.base, await boxClient(address.base, null).signIn({ pin }), name);
    } catch (e) {
      setError(say(e));
    } finally {
      setBusy(false);
    }
  }

  /** The box refused the token: the entry stays, and the way back in is asked. */
  async function refused(box: SavedBox) {
    await store.dropToken(box.base).catch(() => undefined);
    await reload();
    setStage({ at: "list" });
    await reach({ base: box.base, page: box.base }, undefined);
    setError(tr("box.err.signed_out"));
  }

  async function forget(box: SavedBox) {
    setError(null);
    // The box is told when it can be reached; the token goes either way.
    if (box.token) void boxClient(box.base, box.token).signOut().catch(() => undefined);
    try {
      await store.forget(box.base);
    } catch {
      setError(tr("box.err.vault"));
    }
    const held = await reload();
    setStage({ at: held.boxes.length ? "list" : "address" });
  }

  async function rename(box: SavedBox, label: string) {
    await store.rename(box.base, label).catch(() => setError(tr("box.err.vault")));
    await reload();
  }

  const toList = () => {
    setError(null);
    setStage({ at: known.boxes.length ? "list" : "address" });
  };

  return (
    <div class={`live-screen ${stage.at === "hall" && mosaic ? "is-mosaic" : ""} ${stage.at === "hall" && kiosk.kiosk ? "is-kiosk" : ""}`} id="box-screen">
      <TopBar
        title={stage.at === "hall" ? stage.box.label : tr("box.title")}
        subtitle={stage.at === "hall" ? stage.box.base : undefined}
        onBack={props.onClose}
        backLabel={tr("common.back")}
        right={
          stage.at === "hall" ? (
            <button
              type="button"
              id="box-mosaic-toggle"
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
        {error && (
          <Notice kind="error" onClose={() => setError(null)}>
            {error}
          </Notice>
        )}
        {stage.at === "loading" && <Loading />}
        {stage.at === "list" && (
          <BoxList
            boxes={known.boxes}
            busy={busy}
            onOpen={openSaved}
            onRename={rename}
            onForget={forget}
            onAdd={() => {
              setError(null);
              setStage({ at: "address" });
            }}
          />
        )}
        {stage.at === "address" && (
          <>
            <AddressForm busy={busy} onGo={connect} />
            {known.boxes.length > 0 && (
              <button type="button" class="btn ghost block" id="box-saved" onClick={toList}>
                {tr("box.saved")}
              </button>
            )}
          </>
        )}
        {stage.at === "pin" && <PinForm name={stage.name} busy={busy} onGo={(pin) => signIn(stage.address, stage.name, pin)} onOther={toList} />}
        {stage.at === "no_api" && (
          <div id="box-no-api">
            <Notice kind="info">{tr("box.no_api")}</Notice>
            <a class="btn primary block" id="box-open-web" href={stage.page} target="_blank" rel="noopener">
              {tr("box.open_web")}
            </a>
            <button type="button" class="btn block" id="box-other" onClick={toList}>
              {tr("box.other")}
            </button>
          </div>
        )}
        {stage.at === "hall" && (
          <Hall
            key={stage.box.base + stage.box.token}
            box={stage.box}
            tournament={props.tournament}
            foreground={props.foreground}
            mosaic={mosaic}
            kiosk={kiosk.kiosk}
            onToggleKiosk={kiosk.toggle}
            onExitKiosk={kiosk.exit}
            onSignedOut={() => refused(stage.box)}
            onSwitch={() => {
              setError(null);
              setStage({ at: "list" });
            }}
          />
        )}
      </main>
    </div>
  );
}

function AddressForm(props: { busy: boolean; onGo: (text: string) => void }) {
  const [text, setText] = useState("");

  async function scan() {
    const seen = await scanQr();
    if (seen) props.onGo(seen);
  }

  return (
    <>
      <p>{tr("box.intro")}</p>
      {native && (
        <button type="button" class="btn primary block" id="box-scan" onClick={scan} disabled={props.busy}>
          {tr("box.scan")}
        </button>
      )}
      <form
        class="form"
        id="box-address-form"
        onSubmit={(e) => {
          e.preventDefault();
          props.onGo(text);
        }}
      >
        <label for="box-address">{tr("box.address_label")}</label>
        <input id="box-address" value={text} placeholder="192.168.1.20" autocomplete="off" autocapitalize="off" spellcheck={false} onInput={(e) => setText((e.target as HTMLInputElement).value)} />
        <button type="submit" class={`btn block ${native ? "" : "primary"}`} id="box-connect" disabled={props.busy || !text.trim()}>
          {props.busy ? tr("box.connecting") : tr("box.connect")}
        </button>
      </form>
      <p class="fine">{tr("box.fine")}</p>
    </>
  );
}

function PinForm(props: { name: string; busy: boolean; onGo: (pin: string) => void; onOther: () => void }) {
  const [pin, setPin] = useState("");
  return (
    <form
      class="form"
      id="box-pin-form"
      onSubmit={(e) => {
        e.preventDefault();
        props.onGo(pin);
      }}
    >
      <label for="box-pin">{tr("box.pin_label", { name: props.name })}</label>
      <input id="box-pin" type="password" value={pin} autocomplete="off" maxLength={64} onInput={(e) => setPin((e.target as HTMLInputElement).value)} />
      <p class="fine">{tr("box.pin_where")}</p>
      <button type="submit" class="btn primary block" id="box-pin-go" disabled={props.busy || !pin}>
        {props.busy ? tr("box.connecting") : tr("box.sign_in")}
      </button>
      <button type="button" class="btn ghost block" onClick={props.onOther}>
        {tr("box.other")}
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// The hall.

interface Ask {
  title: string;
  text: string;
  yes: string;
  danger: boolean;
  run: () => Promise<BoxAnswer>;
}

/** One action: runs it, says what the box said, asks the box again. */
export type Act = (run: () => Promise<BoxAnswer>) => Promise<BoxAnswer | null>;

function Hall(props: {
  box: SavedBox;
  tournament?: { ctx: Ctx; t: Tournament };
  foreground?: Foreground;
  mosaic: boolean;
  kiosk: boolean;
  onToggleKiosk: () => void;
  onExitKiosk: () => void;
  onSignedOut: () => void;
  onSwitch: () => void;
}) {
  const scope = sectorScopeBox(props.box.base);
  const [client] = useState<BoxClient>(() => boxClient(props.box.base, props.box.token));
  const [state, setState] = useState<BoxState | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  /** Why the last poll failed; the last good answer stays on screen. */
  const [lost, setLost] = useState<string | null>(null);
  const [note, setNote] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [panel, setPanel] = useState<"tools" | null>(null);
  const [filter, setFilter] = useState<SectorFilter>(() => loadSector(scope));
  const [query, setQuery] = useState("");
  const [pinAlarms, setPinAlarms] = useState(true);
  const [cols, setCols] = useState<MosaicCols>("auto");
  const [cycle, setCycle] = useState<CycleSeconds>(0);
  const poller = useRef<{ now(): void } | null>(null);
  const leave = useRef(props.onSignedOut);
  leave.current = props.onSignedOut;
  const fg = useMemo(() => fanoutForeground(props.foreground ?? watchForeground), [props.foreground]);
  useKeepAwake();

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

  const sectorBoards = useMemo(
    () => (state ? filterBoxBoards(state.boards, { fromTable: filter.fromTable, toTable: filter.toTable }) : null),
    [state, filter.fromTable, filter.toTable],
  );
  useAlarmBuzz(sectorBoards && alarmKeys(sectorBoards.map((x) => ({ key: `${props.box.base}:${x.id}`, alarms: x.alarms }))));

  const signedOut = (e: unknown) => e instanceof BoxError && e.status === 401;

  useEffect(() => {
    const tick = async () => {
      try {
        setState(await client.state());
        setFetchedAt(Date.now());
        setLost(null);
        return 2;
      } catch (e) {
        if (signedOut(e)) leave.current();
        else setLost(say(e));
        throw e;
      }
    };
    const p = poll(tick, 2, fg);
    poller.current = p;
    return () => {
      p.stop();
      poller.current = null;
    };
  }, [client, fg]);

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

  const act: Act = async (run) => {
    setBusy(true);
    setNote(null);
    try {
      const answer = await run();
      setAsk(null);
      if (answer.message) setNote({ kind: "ok", text: answer.message });
      poller.current?.now();
      return answer;
    } catch (e) {
      setAsk(null);
      if (signedOut(e)) leave.current();
      else setNote({ kind: "error", text: say(e) });
      poller.current?.now();
      return null;
    } finally {
      setBusy(false);
    }
  };

  const boards = useMemo(() => (state ? byTable(state.boards) : []), [state]);
  const boardsInScope = useMemo(() => filterBoxBoards(boards, { ...filter, alarmsOnly: false }, query), [boards, filter.fromTable, filter.toTable, query]);
  const alarmCount = useMemo(() => boardsInScope.filter(hasBoxAlarm).length, [boardsInScope]);
  const displayed = useMemo(() => {
    const filtered = filterBoxBoards(boards, filter, query);
    return pinAlarms ? sortAlarmsFirst(filtered, hasBoxAlarm) : filtered;
  }, [boards, filter, query, pinAlarms]);
  const open = state?.boards.find((b) => b.id === openId) ?? null;
  const paging = useMosaicPaging(displayed.length, cols, cycle, open !== null, fg);
  const mosaicBoards = paging.paginate ? displayed.slice(paging.startIdx, paging.endIdx) : displayed;
  const gridClass = cols === "auto" ? "live-mosaic-grid" : `live-mosaic-grid cols-${cols}`;

  if (!state)
    return (
      <>
        {lost ? <Notice kind="error">{lost}</Notice> : <Loading />}
        {lost && (
          <button type="button" class="btn block" id="box-switch" onClick={props.onSwitch}>
            {tr("box.saved")}
          </button>
        )}
      </>
    );

  const may = state.may.change;
  const touched = state.last_touch && state.last_touch.ms_ago < 6000 ? state.last_touch.board_id : null;
  const feedStale = isFeedStale(fetchedAt, 2000, now, Boolean(lost));

  const noteView = note && (
    <Notice kind={note.kind} onClose={() => setNote(null)}>
      {note.text}
    </Notice>
  );

  return (
    <>
      {feedStale && fetchedAt !== null && (
        <div class="live-stale-banner" id="box-stale-banner" role="status">
          <span>{tr("live.stale_banner", { age: formatAge(now - fetchedAt) })}</span>
          <button type="button" class="chip" id="box-stale-refresh" onClick={() => poller.current?.now()}>
            {tr("live.refresh_now")}
          </button>
        </div>
      )}
      {lost && <Notice kind="error">{lost}</Notice>}
      {!open && noteView}
      {!may && <Notice kind="info">{tr("box.look_only")}</Notice>}

      <Walk state={state} client={client} act={act} busy={busy} />

      {state.tournaments.map((t) => (
        <TournamentCard key={t.id} t={t} client={client} may={may} busy={busy} act={act} ask={setAsk} onBoard={setOpenId} />
      ))}

      <h2>{tr("box.boards")}</h2>
      {boards.length === 0 && <Empty>{tr("box.no_boards")}</Empty>}
      {boards.length > 0 && (
        <>
          <SectorBar
            idPrefix="box"
            filter={filter}
            onChange={updateFilter}
            onClear={resetFilter}
            query={query}
            onQuery={setQuery}
            showAlarms
            alarmCount={alarmCount}
            pinAlarms={pinAlarms}
            onPinAlarms={setPinAlarms}
            shownCount={displayed.length}
            totalCount={boards.length}
          />
          {props.mosaic && (
            <MosaicControls
              idPrefix="box"
              cols={cols}
              onCols={setCols}
              cycle={cycle}
              onCycle={setCycle}
              page={paging.page}
              pages={paging.pages}
              onPage={paging.setPage}
              kiosk={props.kiosk}
              onToggleKiosk={props.onToggleKiosk}
            />
          )}
          {displayed.length === 0 && <Empty>{tr("sector.none_match")}</Empty>}
          {displayed.length > 0 && !props.mosaic && (
            <ul class="list live-list" id="box-boards">
              {displayed.map((b) => (
                <BoardRow key={b.id} board={b} touched={touched === b.id} now={now} onOpen={() => setOpenId(b.id)} />
              ))}
            </ul>
          )}
          {displayed.length > 0 && props.mosaic && (
            <div class={gridClass} id="box-mosaic">
              {mosaicBoards.map((b) => (
                <BoxMosaicCard key={b.id} board={b} touched={touched === b.id} stale={feedStale} onOpen={() => setOpenId(b.id)} />
              ))}
            </div>
          )}
          <p class="fine">{tr("box.which_board")}</p>
        </>
      )}

      {props.kiosk && (
        <button type="button" class="btn kiosk-exit" id="box-kiosk-exit" onClick={props.onExitKiosk}>
          {tr("mosaic.exit_fullscreen")}
        </button>
      )}

      {may && (
        <button type="button" class="btn block" id="box-tools" onClick={() => setPanel("tools")}>
          {tr("box.tools")}
        </button>
      )}
      <button type="button" class="btn ghost block" id="box-switch" onClick={props.onSwitch}>
        {tr("box.saved")}
      </button>

      {open && (
        <BoxBoardSheet
          client={client}
          board={open}
          state={state}
          now={now}
          stale={feedStale}
          snoozeKey={`${props.box.base}:${open.id}`}
          busy={busy}
          act={act}
          note={noteView || null}
          onClose={() => {
            setOpenId(null);
            setNote(null);
          }}
        />
      )}

      {panel === "tools" && (
        <ToolsSheet client={client} state={state} tournament={props.tournament} busy={busy} act={act} note={noteView || null} onClose={() => setPanel(null)} />
      )}

      {ask && (
        <Sheet title={ask.title} onClose={() => setAsk(null)}>
          <div id="box-confirm">
            <p>{ask.text}</p>
            <button type="button" class={`btn block ${ask.danger ? "danger" : "primary"}`} id="box-confirm-yes" disabled={busy} onClick={() => act(ask.run)}>
              {ask.yes}
            </button>
            <button type="button" class="btn block" id="box-confirm-no" onClick={() => setAsk(null)}>
              {tr("common.keep")}
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
}

export function boardTitle(b: BoxBoard): string {
  return b.table !== null ? tr("live.table_n", { n: b.table, name: b.name }) : b.name;
}

function ClockCheckChip(props: { status: string | null | undefined }) {
  if (!props.status) return null;
  if (props.status === "ok") return <span class="live-chip ok">{tr("box.clock_ok")}</span>;
  return <span class="live-chip alarm">{tr("box.clock_check", { status: props.status })}</span>;
}

function BoardRow(props: { board: BoxBoard; touched: boolean; now: number; onOpen: () => void }) {
  const b = props.board;
  const players = b.white || b.black ? `${b.white ?? "–"} – ${b.black ?? "–"}` : null;
  const seen = ago(b.last_seen, props.now);
  return (
    <li class={`row ${props.touched ? "box-touched" : ""}`}>
      <button type="button" class="row-main live-row" id={`box-board-${b.id}`} onClick={props.onOpen}>
        <MiniBoard fen={b.fen} lastMove={b.last_move} flipped={b.flipped} size="small" />
        <span class="live-row-text">
          <span class="row-title">
            {boardTitle(b)}
            <span class={`live-state ${stateTone(b.state)}`}>{stateLabel(b.state)}</span>
          </span>
          <span class="row-sub">
            {b.board_no !== null ? tr("box.feeds", { n: b.board_no, round: b.round ?? "?" }) : tr("live.no_pairing")}
            {players && ` · ${players}`}
            {seen && ` · ${tr("live.last_seen", { when: seen })}`}
          </span>
          {props.touched && <span class="live-chip draft">{tr("box.touched")}</span>}
          {!b.enabled && <span class="row-sub">{tr("box.switched_off")}</span>}
          <span class="live-chips">
            {b.alarm_detail && <span class="live-chip alarm">{b.alarm_detail}</span>}
            {b.move_missing && <span class="live-chip alarm">{tr("box.move_missing")}</span>}
            {b.pairing_flag && <span class="live-chip alarm">{tr("live.alarm.pairing_changed")}</span>}
            {b.start_wrong && <span class="live-chip alarm">{tr("live.alarm.setup")}</span>}
            {b.missing.some((m) => !m.ack) && <span class="live-chip alarm">{tr("live.alarm.pieces_unseen")}</span>}
            {b.draft && <span class="live-chip draft">{tr("live.draft_waiting")}</span>}
            <ClockCheckChip status={b.clock_check} />
          </span>
          {b.result && <span class="live-results">{tr("live.board_result", { result: resultLabel(b.result) })}</span>}
        </span>
      </button>
    </li>
  );
}

function BoxMosaicCard(props: { board: BoxBoard; touched: boolean; stale: boolean; onOpen: () => void }) {
  const b = props.board;
  const top = b.flipped
    ? { name: b.white, ms: b.white_ms, run: !props.stale && b.running === "white" }
    : { name: b.black, ms: b.black_ms, run: !props.stale && b.running === "black" };
  const bot = b.flipped
    ? { name: b.black, ms: b.black_ms, run: !props.stale && b.running === "black" }
    : { name: b.white, ms: b.white_ms, run: !props.stale && b.running === "white" };
  const bad = hasBoxAlarm(b) || !b.connected || Boolean(b.clock_check && b.clock_check !== "ok");
  const tone = bad ? "bad" : props.stale ? "warn" : stateTone(b.state);
  return (
    <button
      type="button"
      class={`live-mosaic-card tone-${tone} ${props.touched ? "box-touched" : ""}`}
      id={`box-mosaic-${b.id}`}
      onClick={props.onOpen}
    >
      <span class="live-mosaic-head">
        <span class="live-mosaic-title">{boardTitle(b)}</span>
        <span class={`live-state ${stateTone(b.state)}`}>{stateLabel(b.state)}</span>
      </span>
      <span class="live-mosaic-side">
        <span class="live-mosaic-who">{top.name ?? "–"}</span>
        {top.ms !== null && <span class={`live-mosaic-clk ${top.run ? "running" : ""} ${props.stale ? "frozen" : ""}`}>{formatClock(top.ms)}</span>}
      </span>
      <MiniBoard fen={b.fen} lastMove={b.last_move} flipped={b.flipped} size="mosaic" />
      <span class="live-mosaic-side">
        <span class="live-mosaic-who">{bot.name ?? "–"}</span>
        {bot.ms !== null && <span class={`live-mosaic-clk ${bot.run ? "running" : ""} ${props.stale ? "frozen" : ""}`}>{formatClock(bot.ms)}</span>}
      </span>
      <span class="live-chips">
        {!b.connected && <span class="live-chip alarm">{tr("live.health.lost")}</span>}
        {props.touched && <span class="live-chip draft">{tr("box.touched")}</span>}
        {b.alarm_detail && <span class="live-chip alarm">{b.alarm_detail}</span>}
        {b.move_missing && <span class="live-chip alarm">{tr("box.move_missing")}</span>}
        {b.pairing_flag && <span class="live-chip alarm">{tr("live.alarm.pairing_changed")}</span>}
        {b.start_wrong && <span class="live-chip alarm">{tr("live.alarm.setup")}</span>}
        {b.missing.some((m) => !m.ack) && <span class="live-chip alarm">{tr("live.alarm.pieces_unseen")}</span>}
        {b.draft && <span class="live-chip draft">{tr("live.draft_waiting")}</span>}
        <ClockCheckChip status={b.clock_check} />
      </span>
    </button>
  );
}

// Numbering by touch. The run is on the box: closing this screen, or losing
// the network between two tables, loses nothing.
function Walk(props: { state: BoxState; client: BoxClient; busy: boolean; act: Act }) {
  const walk = props.state.walk;
  const [first, setFirst] = useState("1");
  const [starting, setStarting] = useState(false);
  const count = walk?.done.length ?? 0;
  const seen = useRef(count);

  // A board got its number: felt, because the arbiter is looking at the table.
  useEffect(() => {
    if (count > seen.current) buzz("lock");
    seen.current = count;
  }, [count]);

  const step = (what: "undo" | "skip" | "stop") => props.act(() => props.client.hallAction("walk", { do: what }));
  const from = Number(first);
  const valid = Number.isInteger(from) && from >= 1 && from <= 9999;

  if (walk)
    return (
      <section class="box-walk" id="box-walk">
        <h2>{tr("box.walk_title")}</h2>
        <p class="box-walk-next">
          <span>{tr("box.walk_next")}</span>
          <strong id="box-walk-next">{walk.next}</strong>
        </p>
        <p>{tr("box.walk_hint", { n: walk.next })}</p>
        {walk.done[0] && (
          <p class="box-walk-last" id="box-walk-last">
            {tr("box.walk_got", { name: walk.done[0].name, n: walk.done[0].table })}
            {walk.done[0].serial && ` · ${tr("box.serial", { serial: walk.done[0].serial })}`}
          </p>
        )}
        <p class="fine">{tr("box.walk_count", { done: walk.done.length, total: walk.total })}</p>
        {props.state.may.change && (
          <div class="live-actions">
            <button type="button" class="btn" id="box-walk-undo" disabled={props.busy} onClick={() => step("undo")}>
              {tr("box.walk_undo")}
            </button>
            <button type="button" class="btn" id="box-walk-skip" disabled={props.busy} onClick={() => step("skip")}>
              {tr("box.walk_skip")}
            </button>
            <button type="button" class="btn danger" id="box-walk-stop" disabled={props.busy} onClick={() => step("stop")}>
              {tr("box.walk_stop")}
            </button>
          </div>
        )}
      </section>
    );

  if (!props.state.may.change || props.state.boards.length === 0) return null;

  return (
    <>
      <button type="button" class="btn primary block" id="box-walk-open" onClick={() => setStarting(true)}>
        {tr("box.walk_open")}
      </button>
      {starting && (
        <Sheet title={tr("box.walk_title")} onClose={() => setStarting(false)}>
          <p class="sheet-sub">{tr("box.walk_text")}</p>
          <form
            class="form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!valid) return;
              await props.act(() => props.client.hallAction("walk", { do: "start", first: from }));
              setStarting(false);
            }}
          >
            <label for="box-walk-first">{tr("box.first_table")}</label>
            <input id="box-walk-first" inputMode="numeric" value={first} onInput={(e) => setFirst((e.target as HTMLInputElement).value)} />
            <button type="submit" class="btn primary block" id="box-walk-start" disabled={props.busy || !valid}>
              {tr("box.walk_start")}
            </button>
          </form>
        </Sheet>
      )}
    </>
  );
}

// The round: whether the hall is ready for it, and what changed.
function TournamentCard(props: {
  t: BoxTournament;
  client: BoxClient;
  may: boolean;
  busy: boolean;
  act: Act;
  ask: (a: Ask) => void;
  onBoard: (id: number) => void;
}) {
  const { t, client } = props;
  const round = t.round ?? 1;
  const behind = t.remote_round !== null && t.remote_round !== t.round;
  const adoptable = t.changes.filter((c) => c.adoptable).length;
  const todo = t.checks.filter((c) => c.level !== "ok");
  const id = `box-t-${t.id}`;

  return (
    <section class="box-card" id={id}>
      <h2>{t.name || tr("box.own_tournament")}</h2>
      <p class="box-round">{tr("box.round", { n: round })}</p>

      {todo.length === 0 && t.checks.length > 0 && <p class="fine">{t.checks[0].text}</p>}
      {todo.length > 0 && (
        <ul class="box-checks" id={`${id}-checks`}>
          {todo.map((c, i) => (
            <li key={i} class={c.tone}>
              {c.board_id !== null ? (
                <button type="button" onClick={() => props.onBoard(c.board_id!)}>
                  {c.text}
                </button>
              ) : (
                <span>{c.text}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {t.changes.length > 0 && (
        <ul class="box-checks" id={`${id}-changes`}>
          {t.changes.map((c) => (
            <li key={c.board_no} class="warn">
              <span>
                {tr("box.changed", {
                  n: c.board_no,
                  was: c.was.map((x) => x ?? "–").join(" – "),
                  now: c.now ? c.now.map((x) => x ?? "–").join(" – ") : tr("box.pairing_gone"),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}

      {props.may && (
        <div class="live-actions">
          {adoptable > 0 && (
            <button
              type="button"
              class="btn primary"
              id={`${id}-adopt`}
              disabled={props.busy}
              onClick={() =>
                props.ask({
                  title: tr("box.ask.adopt_all.title"),
                  text: tr("box.ask.adopt_all.text", { n: adoptable }),
                  yes: tr("box.adopt_all"),
                  danger: false,
                  run: () => client.tournamentAction(t.id, "adopt_all_pairings"),
                })
              }
            >
              {tr("box.adopt_all")}
            </button>
          )}
          {behind && (
            <button type="button" class="btn primary" id={`${id}-follow`} disabled={props.busy} onClick={() => props.act(() => client.tournamentAction(t.id, "follow"))}>
              {tr("box.follow", { n: t.remote_round! })}
            </button>
          )}
          <button
            type="button"
            class="btn"
            id={`${id}-next`}
            disabled={props.busy}
            onClick={() =>
              props.ask({
                title: tr("box.ask.next.title", { n: round + 1 }),
                text: tr("box.ask.next.text", { n: round + 1 }),
                yes: tr("box.start_round", { n: round + 1 }),
                danger: false,
                run: () => client.tournamentAction(t.id, "start_round", { round: round + 1 }),
              })
            }
          >
            {tr("box.start_round", { n: round + 1 })}
          </button>
          {round > 1 && (
            <button
              type="button"
              class="btn"
              id={`${id}-previous`}
              disabled={props.busy}
              onClick={() =>
                props.ask({
                  title: tr("box.ask.next.title", { n: round - 1 }),
                  text: tr("box.ask.next.text", { n: round - 1 }),
                  yes: tr("box.start_round", { n: round - 1 }),
                  danger: true,
                  run: () => client.tournamentAction(t.id, "start_round", { round: round - 1 }),
                })
              }
            >
              {tr("box.start_round", { n: round - 1 })}
            </button>
          )}
          {t.linked && (
            <button type="button" class="btn" id={`${id}-refresh`} disabled={props.busy} onClick={() => props.act(() => client.tournamentAction(t.id, "refresh"))}>
              {tr("box.refresh")}
            </button>
          )}
          <button
            type="button"
            class="btn"
            id={`${id}-no-clock`}
            aria-pressed={t.no_clock}
            disabled={props.busy}
            onClick={() => props.act(() => client.tournamentAction(t.id, "no_clock", { on: !t.no_clock }))}
          >
            {t.no_clock ? tr("box.clock_again") : tr("box.no_clock")}
          </button>
        </div>
      )}
    </section>
  );
}

// The hall as a whole: numbering without walking, swapping, ports, tables
// of a tournament, and the code that links the box to OpenPairings.
function ToolsSheet(props: {
  client: BoxClient;
  state: BoxState;
  tournament?: { ctx: Ctx; t: Tournament };
  busy: boolean;
  act: Act;
  note: preact.ComponentChildren;
  onClose: () => void;
}) {
  const { client, state, act } = props;
  const boards = byTable(state.boards);
  const [first, setFirst] = useState("1");
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [swapQuery, setSwapQuery] = useState("");
  const [range, setRange] = useState({ tournament: String(state.tournaments[0]?.id ?? ""), from: "", to: "" });
  const [code, setCode] = useState("");
  const [ports, setPorts] = useState<BoxPorts | null>(null);
  const [portError, setPortError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const number = (s: string) => (/^\d{1,4}$/.test(s.trim()) && Number(s) >= 1 ? Number(s) : null);

  useEffect(() => {
    if (!state.may.add_boards) return;
    client.ports().then(setPorts, (e) => setPortError(say(e)));
  }, []);

  async function sendCode(value: string) {
    const done = await act(() => client.hallAction("add_code", { code: value }));
    // A secret: not left in the field.
    if (done) setCode("");
  }

  async function scanCode() {
    const seen = await scanQr();
    if (seen) await sendCode(seen.trim());
  }

  // A code for the tournament on screen, made on OpenPairings and handed to
  // the box: nothing to copy from one screen to another.
  async function linkThisTournament() {
    const here = props.tournament!;
    setMaking(true);
    await act(async () => {
      const made = await here.ctx.api.createBoardLink(here.t.id, tr("box.code_label"));
      return client.hallAction("add_code", { code: made.code });
    });
    setMaking(false);
  }

  return (
    <Sheet title={tr("box.tools")} onClose={props.onClose}>
      <div id="box-tools-sheet">
        {props.note}

        <h3>{tr("box.openpairings")}</h3>
        {props.tournament && !props.tournament.t.read_only && props.tournament.t.can.includes("settings") && (
          <button type="button" class="btn primary block" id="box-link-tournament" disabled={props.busy || making} onClick={linkThisTournament}>
            {tr("box.link_tournament", { name: props.tournament.t.name })}
          </button>
        )}
        <form
          class="form"
          id="box-code-form"
          onSubmit={(e) => {
            e.preventDefault();
            sendCode(code.trim());
          }}
        >
          <label for="box-code">{tr("box.code_field")}</label>
          <input id="box-code" type="password" autocomplete="off" value={code} onInput={(e) => setCode((e.target as HTMLInputElement).value)} />
          <button type="submit" class="btn block" id="box-code-send" disabled={props.busy || !code.trim()}>
            {tr("box.code_send")}
          </button>
        </form>
        {native && (
          <button type="button" class="btn block" id="box-code-scan" disabled={props.busy} onClick={scanCode}>
            {tr("box.code_scan")}
          </button>
        )}

        <h3>{tr("box.numbering")}</h3>
        <form
          class="form"
          onSubmit={(e) => {
            e.preventDefault();
            const n = number(first);
            if (n) act(() => client.hallAction("number_in_order", { first: n, tournament: state.tournaments[0]?.id }));
          }}
        >
          <label for="box-first">{tr("box.first_table")}</label>
          <input id="box-first" inputMode="numeric" value={first} onInput={(e) => setFirst((e.target as HTMLInputElement).value)} />
          <p class="fine">{tr("box.in_order_text")}</p>
          <button type="submit" class="btn block" id="box-in-order" disabled={props.busy || !number(first)}>
            {tr("box.in_order")}
          </button>
        </form>
        <button type="button" class="btn block" id="box-clear-remaps" disabled={props.busy} onClick={() => act(() => client.hallAction("clear_remaps"))}>
          {tr("box.clear_remaps")}
        </button>

        {boards.length > 1 && (
          <>
            <h3>{tr("box.swap_title")}</h3>
            <input
              type="search"
              class="link-search"
              id="box-swap-search"
              placeholder={tr("box.swap_search")}
              aria-label={tr("box.swap_search")}
              value={swapQuery}
              onInput={(e) => setSwapQuery((e.target as HTMLInputElement).value)}
            />
            <div class="form two">
              {[
                ["box-swap-a", a, setA] as const,
                ["box-swap-b", b, setB] as const,
              ].map(([id, value, set]) => {
                const q = swapQuery.trim().toLowerCase();
                const opts = q
                  ? boards.filter(
                      (x) =>
                        String(x.id) === value ||
                        [x.table, x.board_no, x.name, x.serial, x.white, x.black].some(
                          (f) => f !== null && f !== undefined && String(f).toLowerCase().includes(q),
                        ),
                    )
                  : boards;
                return (
                  <select key={id} id={id} aria-label={tr("box.swap_title")} value={value} onChange={(e) => set((e.target as HTMLSelectElement).value)}>
                    <option value="">–</option>
                    {opts.map((x) => (
                      <option key={x.id} value={String(x.id)}>
                        {boardTitle(x)}
                      </option>
                    ))}
                  </select>
                );
              })}
            </div>
            <button type="button" class="btn block" id="box-swap" disabled={props.busy || !a || !b || a === b} onClick={() => act(() => client.hallAction("swap", { a: Number(a), b: Number(b) }))}>
              {tr("box.swap")}
            </button>
          </>
        )}

        {state.tournaments.length > 0 && (
          <>
            <h3>{tr("box.range_title")}</h3>
            <form
              class="form"
              onSubmit={(e) => {
                e.preventDefault();
                const from = number(range.from);
                const to = number(range.to);
                act(() => client.tournamentAction(Number(range.tournament), "assign_tables", { from, to: to ?? from }));
              }}
            >
              <select id="box-range-t" aria-label={tr("box.range_title")} value={range.tournament} onChange={(e) => setRange({ ...range, tournament: (e.target as HTMLSelectElement).value })}>
                {state.tournaments.map((t) => (
                  <option key={t.id} value={String(t.id)}>
                    {t.name || tr("box.own_tournament")}
                  </option>
                ))}
              </select>
              <div class="two">
                <input id="box-range-from" inputMode="numeric" placeholder={tr("box.from")} aria-label={tr("box.from")} value={range.from} onInput={(e) => setRange({ ...range, from: (e.target as HTMLInputElement).value })} />
                <input id="box-range-to" inputMode="numeric" placeholder={tr("box.to")} aria-label={tr("box.to")} value={range.to} onInput={(e) => setRange({ ...range, to: (e.target as HTMLInputElement).value })} />
              </div>
              <p class="fine">{tr("box.range_text")}</p>
              <button type="submit" class="btn block" id="box-range" disabled={props.busy || (range.from.trim() !== "" && !number(range.from))}>
                {tr("box.range_set")}
              </button>
            </form>
          </>
        )}

        {state.may.add_boards && (
          <>
            <h3>{tr("box.add_title")}</h3>
            {portError && <Notice kind="error">{portError}</Notice>}
            {!ports && !portError && <Loading />}
            {ports && ports.ports.length === 0 && <p class="fine">{ports.serial ? tr("box.no_ports") : tr("box.no_serial")}</p>}
            {ports && ports.ports.length > 0 && (
              <ul class="list compact" id="box-ports">
                {ports.ports.map((p) => (
                  <li key={p.port} class="row">
                    <span class="row-main static">
                      <span class="row-title">{p.port}</span>
                      <span class="row-sub">{p.used_by ? tr("box.port_used", { name: p.used_by }) : p.description}</span>
                    </span>
                    {!p.used_by && (
                      <button
                        type="button"
                        class="chip"
                        disabled={props.busy}
                        onClick={async () => {
                          await act(() => client.hallAction("add_board", { port: p.port }));
                          client.ports().then(setPorts, () => undefined);
                        }}
                      >
                        {tr("box.add")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <p class="fine">{tr("box.web_only")}</p>
      </div>
    </Sheet>
  );
}
