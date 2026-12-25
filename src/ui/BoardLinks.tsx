// Hall boards (Alnasl): the codes that let a board relay or bridge report
// its games to this tournament. A code is shown once, as a QR code to scan
// from the bridge and as text to copy; nobody can show it again. What the
// boards report is shown beside the pairings and never entered.

import { useEffect, useState } from "preact/hooks";
import QRCode from "qrcode";
import type { BoardLink, LiveBox, Tournament } from "../api";
import { copyText } from "../share";
import type { Ctx } from "./App";
import { describeError, Empty, Loading, Notice, Sheet } from "./common";
import { t as tr, dateLocale } from "../i18n";
import { LiveBoardsScreen } from "./LiveBoards";
import { BoxEntry } from "./BoxEntry";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(dateLocale(), { dateStyle: "short", timeStyle: "short" }) : null);

export function BoardLinks(props: { ctx: Ctx; t: Tournament; boardsTab?: boolean }) {
  const { ctx, t } = props;
  const [links, setLinks] = useState<BoardLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState("");
  const [making, setMaking] = useState(false);
  const [fresh, setFresh] = useState<{ link: BoardLink; code: string } | null>(null);
  const [revoking, setRevoking] = useState<BoardLink | null>(null);
  const [live, setLive] = useState(false);
  /** The boxes reporting this tournament's boards; null until asked. */
  const [boxes, setBoxes] = useState<LiveBox[] | null>(null);

  // The codes listed are the tournament's and its group's. A box connected
  // with an account's code is not among them, and reports all the same: the
  // live boards say which boxes are there.
  const load = () => {
    Promise.resolve()
      .then(() => ctx.api.liveBoards(t.id))
      .then(
        (l) => setBoxes(l.boxes ?? []),
        // A server from before live boards: the codes are all there is.
        () => setBoxes([]),
      );
    return ctx.api.boardLinks(t.id).then(
      (l) => {
        setLinks(l);
        setError(null);
      },
      (e) => setError(describeError(e)),
    );
  };

  useEffect(() => {
    load();
  }, [t.id]);

  async function create(e: Event) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const made = await ctx.api.createBoardLink(t.id, label.trim() || undefined);
      setMaking(false);
      setLabel("");
      setFresh(made);
      await load();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(link: BoardLink) {
    setBusy(true);
    setError(null);
    try {
      await ctx.api.revokeBoardLink(t.id, link.id);
      setRevoking(null);
      await load();
    } catch (err) {
      setRevoking(null);
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  // Reporting boxes whose code is not one of those listed.
  const others = (boxes ?? []).filter((b) => !links?.some((l) => l.id === b.link_id));

  return (
    <section id="board-links-section">
      {!props.boardsTab && (
        <button type="button" class="btn primary block" id="open-live-boards" onClick={() => setLive(true)}>
          {tr("live.open")}
        </button>
      )}
      {live && <LiveBoardsScreen ctx={ctx} t={t} onClose={() => setLive(false)} />}
      {error && (
        <Notice kind="error" onClose={() => setError(null)}>
          {error}
        </Notice>
      )}
      {!links && !error && <Loading />}
      {links && links.length === 0 && boxes && boxes.length === 0 && <Empty>{tr("boards.none")}</Empty>}
      {links && others.length > 0 && (
        <ul class="list compact" id="board-boxes">
          {others.map((b) => (
            <li key={b.link_id} class="row">
              <span class="row-main static">
                <span class="row-title">{b.name}</span>
                <span class="row-sub">
                  {[tr("boards.other_code"), b.last_seen_at ? tr("boards.last_heard", { when: when(b.last_seen_at) ?? "" }) : null].filter(Boolean).join(" · ")}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {links && links.length > 0 && (
        <ul class="list compact" id="board-links">
          {links.map((l) => (
            <li key={l.id} class="row">
              <span class="row-main static">
                <span class="row-title">
                  {l.label || tr("boards.default_label")}
                  <span class="tag">{l.kind === "tournament" || l.kind === "group" ? tr(`boards.kind.${l.kind}`) : l.kind}</span>
                </span>
                <span class="row-sub">
                  {[l.reach, l.last_seen_at ? tr("boards.last_heard", { when: when(l.last_seen_at) ?? "" }) : tr("boards.not_heard")].filter(Boolean).join(" · ")}
                </span>
              </span>
              {!t.read_only && (
                <button type="button" class="chip danger" id={`revoke-link-${l.id}`} onClick={() => setRevoking(l)}>
                  {tr("boards.revoke")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!t.read_only && (
        <button type="button" class="btn block" id="new-board-link" onClick={() => setMaking(true)}>
          {tr("boards.connect")}
        </button>
      )}
      <p class="fine">{tr("boards.fine")}</p>
      <BoxEntry tournament={{ ctx, t }} />

      {making && (
        <Sheet title={tr("boards.connect")} onClose={() => setMaking(false)}>
          <form class="form" id="board-link-form" onSubmit={create}>
            <label for="board-link-label">{tr("boards.name_label")}</label>
            <input id="board-link-label" value={label} maxLength={60} placeholder={tr("boards.name_placeholder")} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} />
            <button type="submit" class="btn primary block" id="board-link-create" disabled={busy}>
              {busy ? tr("boards.making") : tr("boards.make")}
            </button>
          </form>
        </Sheet>
      )}

      {fresh && <FreshCode code={fresh.code} link={fresh.link} onClose={() => setFresh(null)} />}

      {revoking && (
        <Sheet title={tr("boards.revoke_title", { name: revoking.label || tr("boards.these") })} onClose={() => setRevoking(null)}>
          <p>{tr("boards.revoke_text")}</p>
          <div class="sheet-actions">
            <button type="button" class="btn danger block" id="revoke-confirm" disabled={busy} onClick={() => revoke(revoking)}>
              {tr("boards.revoke")}
            </button>
            <button type="button" class="btn block" onClick={() => setRevoking(null)}>
              {tr("common.keep")}
            </button>
          </div>
        </Sheet>
      )}
    </section>
  );
}

// The code, once: as a QR code for the bridge to scan, and as text to copy.
function FreshCode(props: { code: string; link: BoardLink; onClose: () => void }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    QRCode.toString(props.code, { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#24211c", light: "#ffffff" } }).then(
      setSvg,
      () => setSvg(null),
    );
  }, [props.code]);

  return (
    // Sticky: a tap beside it would throw away a code nobody can show again.
    <Sheet title={props.link.label || tr("boards.default_label")} onClose={props.onClose} sticky>
      <p class="sheet-sub">{tr("boards.scan_hint")}</p>
      {/* The SVG is the qrcode library's own output for our own string. */}
      {svg && <div class="qr" id="board-link-qr" role="img" aria-label={tr("boards.qr_alt")} dangerouslySetInnerHTML={{ __html: svg }} />}
      <code class="code-once" id="board-link-code">
        {props.code}
      </code>
      <button
        type="button"
        class="btn block"
        id="board-link-copy"
        onClick={async () => setCopied((await copyText(props.code)) === "copied" ? tr("boards.copied") : tr("boards.copy_failed"))}
      >
        {copied ?? tr("boards.copy_code")}
      </button>
      <Notice kind="info">{tr("boards.shown_once")}</Notice>
      <button type="button" class="btn primary block" onClick={props.onClose}>
        {tr("common.done")}
      </button>
    </Sheet>
  );
}
