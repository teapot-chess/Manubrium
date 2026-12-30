// One board of the hall box: what it shows, what is wrong with it, and every
// tool of the box's own board page that makes sense in a hand. Each tool is
// one request to the box, which checks it as it checks its own buttons.
//
// Anything about a game carries `game_no`, the game on screen: the box
// refuses it when the board has moved on to another in the meantime.

import { useEffect, useState } from "preact/hooks";
import { OfflineError } from "../api";
import { BUZZ_ALARMS, clearSnooze, snoozeBoard, snoozedUntil } from "../alarmBuzz";
import type { BoxAlternatives, BoxBoard, BoxBoardDetail, BoxClient, BoxPairing, BoxState } from "../box";
import { completeFen, fenProblem, parseFen, type FenProblem } from "../fen";
import { textMatches } from "../fold";
import { t as tr, type Key } from "../i18n";
import { ago, finishLabel, formatClock, plyName, runName, stateLabel, stateTone } from "../liveBoards";
import { gamePgn } from "../pgn";
import { shareText } from "../platform";
import { boardInQuestion, boardTitle, calledLine, capital } from "./boardName";
import type { Act } from "./BoxScreen";
import { describeError, Empty, Loading, Notice, resultLabel, Sheet } from "./common";
import { HoldButton } from "./HoldButton";
import { MiniBoard } from "./LiveBoards";

/** The box client words its own "no answer": describeError would speak of the server. */
const say = (e: unknown) => (e instanceof OfflineError ? e.message : describeError(e));

const RESULTS = ["1-0", "1/2-1/2", "0-1", "*"];

type Panel = "link" | "table" | "rename" | "type" | "fen" | "move" | null;

interface Ask {
  /** `box.ask.<key>.title/text/yes` */
  key: string;
  vars?: Record<string, string | number>;
  action: string;
  body?: Record<string, unknown>;
  /** The board's own settings carry no `game_no`. */
  about?: "board";
}

export function BoxBoardSheet(props: {
  client: BoxClient;
  board: BoxBoard;
  state: BoxState;
  now: number;
  stale: boolean;
  snoozeKey: string;
  busy: boolean;
  act: Act;
  note: preact.ComponentChildren;
  onClose: () => void;
}) {
  const { client, board: b, state, act, busy } = props;
  const [detail, setDetail] = useState<BoxBoardDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  /** The move picked in the list (1 is White's first). */
  const [picked, setPicked] = useState<number | null>(null);
  const [alternatives, setAlternatives] = useState<BoxAlternatives | null>(null);
  /** What "the game ended here" took off, for "put them back". */
  const [undo, setUndo] = useState<string | null>(null);
  const [occupied, setOccupied] = useState<{ pairing: BoxPairing; round: number; by: string } | null>(null);
  const [viewMode, setViewMode] = useState<"game" | "sensors">("game");
  const [, setSnoozeTick] = useState(0);
  const may = state.may.change;

  useEffect(() => {
    setViewMode("game");
  }, [b.id]);

  // The moves again whenever the board has something new to show.
  const version = JSON.stringify([b.game_no, b.fen, b.guessed_plies, b.board_no, b.round, b.result, b.draft?.id]);
  useEffect(() => {
    let live = true;
    client.board(b.id).then(
      (d) => {
        if (!live) return;
        setDetail(d);
        setError(null);
      },
      (e) => live && setError(say(e)),
    );
    return () => {
      live = false;
    };
  }, [b.id, version]);

  const game = b.game_no !== null ? { game_no: b.game_no } : {};
  const run = (action: string, body: Record<string, unknown> = {}) => act(() => client.boardAction(b.id, action, { ...game, ...body }));
  const own = (action: string, body: Record<string, unknown> = {}) => act(() => client.boardAction(b.id, action, body));

  const plies = detail?.plies ?? [];
  const tournament = state.tournaments.find((t) => t.id === b.tournament) ?? null;
  const linked = b.board_no !== null;
  const finished = b.game_status === "finished";
  const unacked = b.missing.filter((m) => !m.ack);

  /** What the last share did, when the phone had to copy instead. */
  const [shared, setShared] = useState<string | null>(null);

  async function sharePgn(d: BoxBoardDetail) {
    const players = `${d.white ?? "?"} - ${d.black ?? "?"}`;
    const outcome = await shareText(players, gamePgn(d, tournament?.name ?? null));
    setShared(outcome === "copied" ? tr("common.copied") : outcome === "failed" ? tr("common.could_not_share") : null);
  }

  async function confirmed(a: Ask) {
    await (a.about === "board" ? own(a.action, a.body) : run(a.action, a.body));
    setAsk(null);
  }

  async function endHere(ply: number) {
    const answer = await run("end_here", { keep: ply });
    setAsk(null);
    setPicked(null);
    if (answer?.undo) setUndo(answer.undo);
  }

  async function putBack() {
    if (!undo) return;
    await run("put_back", { undo });
    setUndo(null);
  }

  async function review(ply: number) {
    setError(null);
    try {
      setAlternatives(await client.alternatives(b.id, ply));
    } catch (e) {
      setError(say(e));
    }
  }

  async function link(pairing: BoxPairing, round: number, move: boolean) {
    setPanel(null);
    setOccupied(null);
    // A number another board feeds is asked about first, as on the box.
    let taken: string | null = null;
    await act(async () => {
      try {
        return await client.boardAction(b.id, "link", { board_no: pairing.board, round, ...(move ? { move: true } : {}) });
      } catch (e) {
        const refused = e as { code?: string; by?: string | null };
        if (refused.code !== "occupied") throw e;
        taken = refused.by ?? "?";
        return {};
      }
    });
    if (taken !== null) setOccupied({ pairing, round, by: taken });
  }

  const tool = (id: string, label: Key, onClick: () => void, danger = false) => (
    <button type="button" class={`btn ${danger ? "danger" : ""}`} id={id} disabled={busy} onClick={onClick}>
      {tr(label)}
    </button>
  );
  const confirm = (key: string, action: string, body?: Record<string, unknown>, vars?: Record<string, string | number>, about?: "board") =>
    setAsk({ key, action, body, vars, about });

  const title = boardTitle(b);
  const called = calledLine(b);
  // From the list, which is asked for every few seconds. `detail` is asked for
  // when the game moves on, and an illegal move is just what does not do that:
  // the sensors kept showing the board as it stood before it.
  const rawFen = b.raw_fen ?? null;
  const diffSquares = b.diff_squares ?? [];
  const showSensors = viewMode === "sensors" && rawFen !== null;
  // Out of sync, the squares are marked on the game too, as on the box's page.
  const marked = showSensors || b.state === "out_of_sync" ? diffSquares : [];
  const seen = ago(b.last_seen, props.now);
  const clockCheck = b.clock_check ?? null;
  // An older app reads the count from the notes; here it has a card.
  const notes = b.draw ? b.notes.filter((n) => n !== `${b.draw!.title}. ${b.draw!.text}`) : b.notes;
  const snoozeUntil = snoozedUntil(props.snoozeKey, props.now);
  const hasBuzzable = b.alarms.some((a) => BUZZ_ALARMS.includes(a));

  return (
    <Sheet title={title} onClose={props.onClose}>
      <div id="box-sheet">
        <p class="sheet-sub">
          {linked ? tr("box.feeds", { n: b.board_no!, round: b.round ?? "?" }) : tr("live.no_pairing")}
          <span class={`live-state ${stateTone(b.state)}`}>{stateLabel(b.state)}</span>
        </p>
        {called && (
          <p class="fine" id="box-called">
            {called}
          </p>
        )}
        <p class="fine">
          {b.connected ? tr("live.health.connected") : tr("live.health.lost")}
          {seen && ` · ${tr("live.last_seen", { when: seen })}`}
          {b.serial && ` · ${tr("box.serial", { serial: b.serial })}`}
          {!b.enabled && ` · ${tr("box.switched_off")}`}
          {b.paused && ` · ${tr("live.state.paused")}`}
        </p>
        {clockCheck && (
          <div class="live-chips">
            <span class={`live-chip ${clockCheck === "ok" ? "ok" : "alarm"}`} id="box-clock-check">
              {clockCheck === "ok" ? tr("box.clock_ok") : tr("box.clock_check", { status: clockCheck })}
            </span>
          </div>
        )}
        {(hasBuzzable || snoozeUntil !== null) && (
          <div class="live-snooze-row">
            <button
              type="button"
              class={`chip ${snoozeUntil !== null ? "active" : ""}`}
              id="box-snooze"
              onClick={() => {
                if (snoozeUntil !== null) clearSnooze(props.snoozeKey);
                else snoozeBoard(props.snoozeKey);
                setSnoozeTick((n) => n + 1);
              }}
            >
              {snoozeUntil !== null
                ? tr("live.snoozed", { m: Math.max(1, Math.ceil((snoozeUntil - props.now) / 60_000)) })
                : tr("live.snooze")}
            </button>
          </div>
        )}

        {rawFen !== null && (
          <div class="segmented box-sensor-toggle" id="box-sensor-toggle" role="group">
            <button type="button" id="box-view-game" class={!showSensors ? "active" : ""} aria-pressed={!showSensors} onClick={() => setViewMode("game")}>
              {tr("box.view_game")}
            </button>
            <button type="button" id="box-view-sensors" class={showSensors ? "active" : ""} aria-pressed={showSensors} onClick={() => setViewMode("sensors")}>
              {tr("box.view_sensors", { n: diffSquares.length })}
            </button>
          </div>
        )}
        <Side
          name={b.flipped ? b.white : b.black}
          fallback={b.flipped ? tr("live.white") : tr("live.black")}
          ms={b.flipped ? b.white_ms : b.black_ms}
          running={b.running === (b.flipped ? "white" : "black")}
          frozen={props.stale}
        />
        <MiniBoard
          fen={showSensors ? rawFen : b.fen}
          lastMove={showSensors ? null : b.last_move}
          flipped={b.flipped}
          diffSquares={marked}
        />
        <Side
          name={b.flipped ? b.black : b.white}
          fallback={b.flipped ? tr("live.black") : tr("live.white")}
          ms={b.flipped ? b.black_ms : b.white_ms}
          running={b.running === (b.flipped ? "black" : "white")}
          frozen={props.stale}
        />
        {marked.length > 0 && (
          <p class="fine" id="box-sensors-diff">
            {marked.length === 1 ? tr("box.sensors_diff_one") : tr("box.sensors_diff_other", { n: marked.length })}
          </p>
        )}

        {props.note}
        {error && (
          <Notice kind="error" onClose={() => setError(null)}>
            {error}
          </Notice>
        )}

        {b.draw && (
          <div class={`box-card box-draw ${b.draw.over ? "over" : ""}`} id="box-draw" role={b.draw.over ? "alert" : "status"}>
            <strong>{b.draw.title}</strong>
            <p>{b.draw.text}</p>
            {b.draw.checks.map((check, i) => (
              <p class="fine" key={i}>
                {check}
              </p>
            ))}
          </div>
        )}

        {notes.length > 0 && (
          <ul class="box-checks" id="box-notes">
            {notes.map((n, i) => (
              <li key={i} class="warn">
                <span>{n}</span>
              </li>
            ))}
          </ul>
        )}

        {b.start_wrong && (
          <div class="box-card" id="box-start-wrong">
            <strong>{tr("box.start_wrong")}</strong>
            <ul>
              {b.start_wrong.findings.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
            {may && b.start_wrong.startable && tool("box-start-from-board", "box.start_from_board", () => confirm("start_from_board", "start_from_board"))}
          </div>
        )}

        {b.missing.length > 0 && (
          <div class="box-card" id="box-missing">
            <ul>
              {b.missing.map((m) => (
                <li key={m.square}>{m.text}</li>
              ))}
            </ul>
            {may && (
              <div class="live-actions">
                {unacked.length > 0 && tool("box-missing-ack", "box.missing_ack", () => run("missing_ack"))}
                {tool("box-play-without", "box.play_without", () => confirm("play_without", "play_without"))}
              </div>
            )}
          </div>
        )}

        {b.move_missing && (
          <div class="box-card" id="box-move-missing">
            <strong>{tr("box.move_missing")}</strong>
            <p>{tr("box.move_missing_text")}</p>
            {may && tool("box-moves-complete", "box.moves_complete", () => run("dismiss_missing"))}
          </div>
        )}

        {b.pairing_flag && (
          <div class="box-card" id="box-pairing-changed">
            <strong>{tr("live.alarm.pairing_changed")}</strong>
            {may && (
              <div class="live-actions">
                {b.pairing_flag === "changed" && tool("box-adopt", "box.adopt", () => run("adopt_pairing"))}
                {tool("box-set-aside", "box.set_aside", () => confirm("set_aside", "set_aside"), true)}
              </div>
            )}
          </div>
        )}

        {b.draft && may && (
          <div class="box-card" id="box-draft">
            <strong>{tr("live.draft_title")}</strong>
            <p class="fine">{tr("live.draft_text", { from: b.draft.from_ply ? plyName(b.draft.from_ply) : "1.", n: b.draft.plies ?? "?", reason: b.draft.reason })}</p>
            <div class="live-actions">
              {tool("box-draft-accept", "live.accept_draft", () => run("draft", { do: "accept", draft: b.draft!.id }))}
              {tool("box-draft-dismiss", "live.dismiss_draft", () => confirm("dismiss_draft", "draft", { do: "dismiss", draft: b.draft!.id }), true)}
            </div>
          </div>
        )}

        {b.official && <Notice kind="info">{tr("box.official", { result: resultLabel(b.official) })}</Notice>}
        {b.result && !b.official && <p class="live-results">{tr("live.board_result", { result: resultLabel(b.result) })}</p>}

        {may && linked && b.suggestion && !finished && (
          <HoldButton class="primary block" id="box-suggestion" disabled={busy} onLock={() => run("result", { result: b.suggestion })}>
            {tr("box.accept_suggestion", { result: finishLabel(b.suggestion) })}
          </HoldButton>
        )}

        {undo && may && tool("box-put-back", "box.put_back", putBack)}

        <h3>{tr("live.moves")}</h3>
        {!detail && !error && <Loading />}
        {detail && plies.length === 0 && <p class="fine">{linked ? tr("live.no_moves_yet") : tr("live.no_game")}</p>}
        {detail && plies.length > 0 && (
          <ol class="live-moves" id="box-moves">
            {pairs(plies).map((p) => (
              <li key={p.n}>
                <span class="n">{p.n}.</span>
                {p.moves.map(([ply, san, flags]) => (
                  <button
                    type="button"
                    key={ply}
                    class={`box-ply ${flags.includes("guessed") ? "guessed" : ""} ${b.draw?.plies.includes(ply) ? "same" : ""} ${picked === ply ? "picked" : ""}`}
                    data-ply={ply}
                    disabled={!may}
                    onClick={() => setPicked(picked === ply ? null : ply)}
                  >
                    {san}
                    {b.draw?.plies.includes(ply) && <sup>{b.draw.plies.indexOf(ply) + 1}×</sup>}
                  </button>
                ))}
              </li>
            ))}
          </ol>
        )}
        {may && plies.length > 0 && picked === null && <p class="fine">{tr("box.pick_move")}</p>}
        {detail && plies.length > 0 && (
          <button type="button" class="btn block" id="box-share-pgn" onClick={() => void sharePgn(detail)}>
            {tr("box.share_pgn")}
          </button>
        )}
        {shared && <p class="fine">{shared}</p>}

        {may && picked !== null && picked <= plies.length && (
          <div class="box-card" id="box-picked">
            <strong>
              {plyName(picked)} {plies[picked - 1].san}
            </strong>
            <div class="live-actions">
              {picked < plies.length &&
                tool("box-end-here", "box.end_here", () => confirm("end_here", "end_here", { keep: picked }, { move: `${plyName(picked)} ${plies[picked - 1].san}`, n: plies.length - picked }))}
              {tool("box-change-move", "box.change_move", () => setPanel("move"))}
              {plies[picked - 1].flags.some((f) => f === "guessed" || f === "rewritten") && tool("box-check-move", "box.check_move", () => review(picked))}
            </div>
          </div>
        )}

        {may && linked && (
          <>
            <h3>{tr("box.result")}</h3>
            <div class="result-grid live-finish">
              {RESULTS.map((r) => (
                <HoldButton key={r} id={`box-result-${r.replace(/\W/g, "_")}`} disabled={busy} onLock={() => run("result", { result: r })}>
                  {finishLabel(r)}
                </HoldButton>
              ))}
            </div>

            <h3>{tr("box.game_tools")}</h3>
            <div class="live-actions">
              {tool("box-undo", "box.undo", () => confirm("undo", "undo"), true)}
              {tool("box-resync", "live.resync", () => run("resync"))}
              {tool("box-type", "box.type_moves", () => setPanel("type"))}
              {tool("box-turn-clock", "box.turn_clock", () => run("turn_clock"))}
              {tool("box-set-fen", "live.set_position", () => setPanel("fen"), true)}
              {tool("box-new-game", "box.new_game", () => confirm("new_game", "new_game", { kind: "auto" }), true)}
              {tool("box-pause", b.paused ? "box.resume" : "box.pause", () => run("pause", { paused: !b.paused }))}
              {finished && !b.official && tool("box-reopen", "box.reopen", () => run("reopen"))}
            </div>

            {detail && detail.games.length > 1 && (
              <div id="box-games">
                <h3>{tr("box.games")}</h3>
                <ul class="list compact">
                  {detail.games.map((g) => (
                    <li key={g.game_no} class="row">
                      <span class="row-main static">
                        <span class="row-title">{tr("box.game_n", { n: g.game_no })}</span>
                        <span class="row-sub">
                          {tr("box.game_plies", { n: g.plies })}
                          {g.result ? ` · ${resultLabel(g.result)}` : ""}
                        </span>
                      </span>
                      <button type="button" class="chip" id={`box-send-${g.game_no}`} disabled={busy} onClick={() => confirm("send_this", "send_this", { game: g.game_no }, { n: g.game_no })}>
                        {tr("box.send_this")}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}

        {may && (
          <>
            <h3>{tr("live.board_actions")}</h3>
            <div class="live-actions">
              {tool("box-link", linked ? "live.relink" : "live.link", () => setPanel("link"))}
              {linked && tool("box-unlink", "live.unlink", () => confirm("unlink", "unlink", {}, { name: boardInQuestion(b) }, "board"), true)}
              {tool("box-table", "box.table_number", () => setPanel("table"))}
              {b.table !== null && tool("box-back-to-table", "box.back_to_table", () => own("back_to_table"))}
              {tool("box-flip", "box.flip", () => own("flip"))}
              {tool("box-rename", "box.rename", () => setPanel("rename"))}
              {b.enabled
                ? tool("box-disable", "box.disable", () => confirm("disable", "enable", { on: false }, { name: boardInQuestion(b) }, "board"), true)
                : tool("box-enable", "box.enable", () => own("enable", { on: true }))}
              {b.enabled && tool("box-restart", "live.restart", () => confirm("restart", "restart", {}, { name: boardInQuestion(b) }, "board"), true)}
              {b.driver === "dgt_serial" && tool("box-loop", "box.read_as_loop", () => own("read_as_loop"))}
              {tool("box-delete", "box.delete", () => confirm("delete", "delete", {}, { name: boardInQuestion(b) }, "board"), true)}
            </div>
          </>
        )}
      </div>

      {panel === "link" && <LinkPanel tournament={tournament} onClose={() => setPanel(null)} onPick={(p) => link(p, tournament!.round ?? 1, false)} />}

      {panel === "table" && (
        <FieldPanel
          id="box-table-form"
          title={tr("box.table_number")}
          label={tr("box.table_label")}
          initial={b.table === null ? "" : String(b.table)}
          numeric
          valid={(v) => v === "" || (/^\d{1,4}$/.test(v) && Number(v) >= 1)}
          onClose={() => setPanel(null)}
          onSend={(v) => {
            setPanel(null);
            own("table", { table_no: v === "" ? null : Number(v) });
          }}
        />
      )}
      {panel === "rename" && (
        <FieldPanel
          id="box-rename-form"
          title={tr("box.rename")}
          label={tr("box.name_label")}
          initial={b.name}
          valid={(v) => v.length >= 1 && v.length <= 60}
          onClose={() => setPanel(null)}
          onSend={(v) => {
            setPanel(null);
            own("rename", { name: v });
          }}
        />
      )}
      {panel === "type" && (
        <FieldPanel
          id="box-type-form"
          title={tr("box.type_moves")}
          label={tr("box.type_label")}
          initial=""
          valid={(v) => v !== ""}
          onClose={() => setPanel(null)}
          onSend={(v) => {
            setPanel(null);
            run("type_moves", { moves: v });
          }}
        />
      )}
      {panel === "move" && picked !== null && (
        <FieldPanel
          id="box-move-form"
          title={tr("box.change_move")}
          label={tr("box.change_label", { move: plyName(picked) })}
          initial={plies[picked - 1]?.san ?? ""}
          valid={(v) => v !== ""}
          onClose={() => setPanel(null)}
          onSend={(v) => {
            setPanel(null);
            run("edit_move", { ply: picked, san: v });
            setPicked(null);
          }}
        />
      )}
      {panel === "fen" && (
        <FenPanel
          initial={b.fen ?? ""}
          onClose={() => setPanel(null)}
          onSend={(fen) => {
            setPanel(null);
            confirm("set_fen", "set_fen", { fen }, { fen });
          }}
        />
      )}

      {alternatives && (
        <Sheet title={tr("box.check_move")} onClose={() => setAlternatives(null)}>
          <p class="sheet-sub">{tr("box.alternatives_text", { moves: runName([alternatives.from, alternatives.to]) })}</p>
          <ul class="list compact" id="box-alternatives">
            {alternatives.options.slice(0, 20).map((line, i) => {
              const current = line.join(" ") === alternatives.current.join(" ");
              return (
                <li key={i} class="row">
                  <button
                    type="button"
                    class="row-main"
                    id={`box-alternative-${i}`}
                    disabled={busy}
                    onClick={async () => {
                      await run("choose", { ply: alternatives.ply, moves: line });
                      setAlternatives(null);
                      setPicked(null);
                    }}
                  >
                    <span class="row-title">{line.join(" ")}</span>
                    {current && <span class="row-sub">{tr("box.as_it_stands")}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </Sheet>
      )}

      {occupied && (
        <Sheet title={tr("box.ask.move_board.title", { n: occupied.pairing.board })} onClose={() => setOccupied(null)}>
          <p>{tr("box.ask.move_board.text", { n: occupied.pairing.board, name: occupied.by })}</p>
          <button type="button" class="btn danger block" id="box-move-board-yes" disabled={busy} onClick={() => link(occupied.pairing, occupied.round, true)}>
            {tr("box.ask.move_board.yes")}
          </button>
          <button type="button" class="btn block" onClick={() => setOccupied(null)}>
            {tr("common.keep")}
          </button>
        </Sheet>
      )}

      {ask && (
        <Sheet title={capital(tr(`box.ask.${ask.key}.title` as Key, ask.vars))} onClose={() => setAsk(null)}>
          <div id="box-board-confirm">
            <p>{tr(`box.ask.${ask.key}.text` as Key, ask.vars)}</p>
            <button
              type="button"
              class="btn danger block"
              id="box-board-confirm-yes"
              disabled={busy}
              onClick={() => (ask.action === "end_here" ? endHere(ask.body!.keep as number) : confirmed(ask))}
            >
              {tr(`box.ask.${ask.key}.yes` as Key, ask.vars)}
            </button>
            <button type="button" class="btn block" onClick={() => setAsk(null)}>
              {tr("common.keep")}
            </button>
          </div>
        </Sheet>
      )}
    </Sheet>
  );
}

function pairs(plies: { san: string; flags: string[] }[]) {
  const out: { n: number; moves: [number, string, string[]][] }[] = [];
  plies.forEach((p, i) => {
    if (i % 2 === 0) out.push({ n: i / 2 + 1, moves: [] });
    out[out.length - 1].moves.push([i + 1, p.san, p.flags]);
  });
  return out;
}

// The box counts the clocks; asked every two seconds, they are shown as they came.
function Side(props: { name: string | null; fallback: string; ms: number | null; running: boolean; frozen?: boolean }) {
  const running = !props.frozen && props.running;
  return (
    <div class="live-clock-row">
      <span class={`live-clock ${running ? "running" : ""} ${props.frozen ? "frozen" : ""}`}>
        <span class="who">{props.name ?? props.fallback}</span>
        <span class="time">{formatClock(props.ms)}</span>
      </span>
    </div>
  );
}

function LinkPanel(props: { tournament: BoxState["tournaments"][number] | null; onClose: () => void; onPick: (p: BoxPairing) => void }) {
  const t = props.tournament;
  const [query, setQuery] = useState("");
  const shown = t ? t.pairings.filter((p) => textMatches(query, [p.board, p.label, p.white, p.black])) : [];
  return (
    <Sheet title={t ? tr("live.link_title", { round: t.round ?? 1 }) : tr("live.link")} onClose={props.onClose}>
      {(!t || t.pairings.length === 0) && <Empty>{tr("live.link_no_boards")}</Empty>}
      {t && t.pairings.length > 0 && (
        <>
          <input
            type="search"
            class="link-search"
            id="box-link-search"
            placeholder={tr("sector.search")}
            aria-label={tr("sector.search")}
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          {shown.length === 0 ? (
            <Empty>{tr("sector.none_match")}</Empty>
          ) : (
            <ul class="list compact" id="box-link-boards">
              {shown.map((p) => (
                <li key={p.board} class="row">
                  <button type="button" class="row-main" id={`box-link-${p.board}`} onClick={() => props.onPick(p)}>
                    <span class="row-title">
                      {p.label ?? p.board}. {p.white ?? "–"} – {p.black ?? "–"}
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

function FieldPanel(props: {
  id: string;
  title: string;
  label: string;
  initial: string;
  numeric?: boolean;
  valid: (value: string) => boolean;
  onClose: () => void;
  onSend: (value: string) => void;
}) {
  const [value, setValue] = useState(props.initial);
  const ok = props.valid(value.trim());
  return (
    <Sheet title={props.title} onClose={props.onClose} dirty={value !== props.initial}>
      <form
        class="form"
        id={props.id}
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) props.onSend(value.trim());
        }}
      >
        <label for={`${props.id}-field`}>{props.label}</label>
        <input
          id={`${props.id}-field`}
          value={value}
          inputMode={props.numeric ? "numeric" : undefined}
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="btn primary block" id={`${props.id}-send`} disabled={!ok}>
          {tr("box.save")}
        </button>
      </form>
    </Sheet>
  );
}

function FenPanel(props: { initial: string; onClose: () => void; onSend: (fen: string) => void }) {
  const [fen, setFen] = useState(props.initial);
  const [problem, setProblem] = useState<FenProblem | null>(null);
  return (
    <Sheet title={tr("live.set_position")} onClose={props.onClose} dirty={fen !== props.initial}>
      <form
        class="form"
        id="box-fen-form"
        onSubmit={(e) => {
          e.preventDefault();
          const p = fenProblem(fen);
          setProblem(p);
          if (!p) props.onSend(completeFen(fen));
        }}
      >
        <label for="box-fen">{tr("live.fen_label")}</label>
        <textarea id="box-fen" rows={3} value={fen} spellcheck={false} autocapitalize="off" onInput={(e) => setFen((e.target as HTMLTextAreaElement).value)} />
        {problem && (
          <p class="live-fen-problem" role="alert">
            {tr(`live.fen.${problem}` as Key)}
          </p>
        )}
        {parseFen(fen) && <MiniBoard fen={fen} lastMove={null} flipped={false} />}
        <p class="fine">{tr("live.fen_hint")}</p>
        <button type="submit" class="btn danger block" id="box-fen-send">
          {tr("live.fen_send")}
        </button>
      </form>
    </Sheet>
  );
}
