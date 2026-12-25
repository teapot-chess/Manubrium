import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { OfflineError, type Tournament, type TournamentLine } from "../api";
import type { LiveBoardTarget } from "../push";
import { watchForeground, type Foreground } from "../poll";
import type { Ctx } from "./App";
import { describeError, Loading, Notice, TopBar, TryAgain } from "./common";
import { t as tr } from "../i18n";
import { RoundScreen } from "./RoundScreen";
import { StandingsScreen } from "./StandingsScreen";
import { PlayersScreen } from "./PlayersScreen";
import { MoreScreen } from "./MoreScreen";
import { TeamsScreen } from "./TeamsScreen";
import { TeamStandingsScreen } from "./TeamStandings";
import { RelayBanner, RelayCommands } from "./RelayCommands";
import { LiveBoardsScreen } from "./LiveBoards";
import { writableWhenRelayed } from "../relay";
import { hallRoutes } from "../hall";
import { restoreScroll } from "../scroll";
import type { Kept } from "./kept";

/** A relayed tournament is read again this often while open: the banner's "last heard" stays true, the pass fresh. */
const RELAY_REFRESH_MS = 2 * 60_000;

type Tab = "round" | "boards" | "teams" | "standings" | "players" | "more";

/** The tab bar's drawings, in the stroke of the app's other icons. */
const ICONS: Record<Tab, ComponentChildren> = {
  round: <path d="M5 6h14M5 12h14M5 18h9" />,
  boards: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 12h16M12 4v16" />
    </>
  ),
  teams: <path d="M5 4h14v7c0 5-4 8-7 9-3-1-7-4-7-9z" />,
  standings: <path d="M5 20v-7h4v7M10 20V5h4v15M15 20V10h4v10" />,
  players: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M3 20c0-4 2.7-6 6-6s6 2 6 6M16 5a3.5 3.5 0 0 1 0 6.5M18 14.5c2 .8 3 2.7 3 5.5" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="19" cy="12" r="1.2" />
    </>
  ),
};

/** Tournaments a hall box has reported to, for as long as the app runs: their Boards tab is there from the start. */
const withBoards = new Set<string>();

export function TournamentView(props: {
  ctx: Ctx;
  line: TournamentLine;
  onBack: () => void;
  initialLiveBoard?: LiveBoardTarget | null;
  onClearLiveBoard?: () => void;
  foreground?: Foreground;
}) {
  const { ctx, line } = props;
  const [t, setT] = useState<Tournament | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("round");
  // Opened from what the cloud last said, because the cloud cannot be reached now.
  const [asLastSeen, setAsLastSeen] = useState(false);
  // What the tabs remember, and how far down each of them was.
  const kept = useRef<Kept>(new Map()).current;
  const scrolled = useRef<Partial<Record<Tab, number>>>({}).current;
  function go(next: Tab) {
    if (next === tab) {
      // The tab already open: to the top, as everywhere else on a phone.
      if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    scrolled[tab] = window.scrollY;
    setTab(next);
  }
  useLayoutEffect(() => restoreScroll(scrolled[tab] ?? 0), [tab]);
  const boardsKey = `${ctx.server.base}#${line.id}`;
  const [hasBoards, setHasBoards] = useState(() => withBoards.has(boardsKey));
  const [deepLinkBoard, setDeepLinkBoard] = useState<LiveBoardTarget | null>(props.initialLiveBoard ?? null);

  useEffect(() => {
    if (props.initialLiveBoard) setDeepLinkBoard(props.initialLiveBoard);
  }, [props.initialLiveBoard]);

  // Only the newest read may land: the relay timer, a pairing and an answered
  // command all reload, and a slow older answer must not undo a newer one.
  const asked = useRef(0);

  async function load() {
    const mine = ++asked.current;
    try {
      // A relayed tournament is locked here but not on its laptop, which
      // takes every write the app makes (src/relay.ts).
      const fresh = await ctx.api.tournament(line.id);
      if (mine !== asked.current) return;
      setT(writableWhenRelayed(fresh));
      setAsLastSeen(false);
      setError(null);
    } catch (e) {
      if (mine !== asked.current) return;
      // No cloud, but a relayed tournament whose laptop this phone may reach
      // in the hall (src/hall.ts): open it as it was last shown, and let
      // the round, standings and writes take the hall path.
      const snapshot = e instanceof OfflineError ? (hallRoutes.snapshot(ctx.server.base, line.id) as Tournament | null) : null;
      if (snapshot && !t) {
        setT(writableWhenRelayed(snapshot));
        setAsLastSeen(true);
        return;
      }
      // Offline with a record already open is the round screen's business
      // (it says so, and the outbox carries on); anything else is shown.
      if (!(e instanceof OfflineError && t)) setError(describeError(e));
    }
  }

  useEffect(() => {
    load();
  }, [line.id]);

  // Live boards get a tab where a box has ever reported some. Everywhere
  // else the way to connect one is under More.
  const mayEnter = t?.can.includes("results") ?? false;
  useEffect(() => {
    if (!mayEnter || hasBoards) return;
    let gone = false;
    Promise.resolve()
      .then(() => ctx.api.liveBoards(line.id))
      .then(
        (l) => {
          if (gone || (l.boxes.length === 0 && l.tables.length === 0)) return;
          withBoards.add(boardsKey);
          setHasBoards(true);
        },
        () => undefined,
      );
    return () => {
      gone = true;
    };
  }, [mayEnter, hasBoards, line.id]);

  const relayed = !!t?.relay;
  useEffect(() => {
    if (!relayed) return;
    const fg = props.foreground ?? watchForeground;
    let active = typeof document === "undefined" || document.visibilityState !== "hidden";
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) clearInterval(timer);
      if (active) timer = setInterval(() => void load(), RELAY_REFRESH_MS);
    };
    start();
    const undo = fg((isActive) => {
      if (isActive === active) return;
      active = isActive;
      if (active) {
        void load();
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
  }, [relayed, line.id, props.foreground]);

  const can = (c: string) => t?.can.includes(c as never) ?? false;
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: "round", label: tr("tabs.round"), show: true },
    { id: "boards", label: tr("tabs.boards"), show: mayEnter && hasBoards },
    { id: "teams", label: tr("tabs.teams"), show: t?.team ?? false },
    { id: "standings", label: tr("tabs.standings"), show: can("standings") },
    { id: "players", label: tr("tabs.players"), show: can("players") },
    { id: "more", label: tr("tabs.more"), show: true },
  ];

  const above = (
    <>
        {error && !t && <Notice kind="error">{error}</Notice>}
        {error && t && (
          <Notice kind="error" onClose={() => setError(null)}>
            {error}
          </Notice>
        )}
        {error && !t && (
          <TryAgain
            id="tournament-retry"
            onClick={() => {
              setError(null);
              load();
            }}
          />
        )}
        {t && asLastSeen && (
          <Notice kind="info">
            <span id="tournament-kept">{tr("tournament.offline_snapshot")}</span>
          </Notice>
        )}
        {t && <RelayBanner t={t} base={ctx.server.base} site={ctx.server.label} />}
        {t && <RelayCommands ctx={ctx} t={t} onAnswered={() => void load()} />}
        {t?.read_only && (
          <Notice kind="info">
            {t.handed_off && !t.archived
              ? tr("tournament.handed_off")
              : tr("tournament.archived")}{" "}
            {tr("tournament.read_only_tail")}
          </Notice>
        )}
    </>
  );

  return (
    <div class="screen with-tabs">
      {t && tab === "round" ? (
        <RoundScreen ctx={ctx} t={t} reloadTournament={load} foreground={props.foreground} onBack={props.onBack} above={above} kept={kept} />
      ) : t && tab === "boards" ? (
        <LiveBoardsScreen ctx={ctx} t={t} foreground={props.foreground} onClose={props.onBack} kept={kept} tab />
      ) : (
        <>
          <TopBar title={t?.name ?? line.name} subtitle={ctx.server.label} onBack={props.onBack} backLabel={tr("tournaments.title")} />
          <main class="content">
            {above}
            {!t && !error && <Loading />}
            {t && tab === "teams" && <TeamsScreen ctx={ctx} t={t} />}
            {t && tab === "standings" && (t.team ? <TeamStandingsScreen ctx={ctx} t={t} /> : <StandingsScreen ctx={ctx} t={t} kept={kept} />)}
            {t && tab === "players" && <PlayersScreen ctx={ctx} t={t} kept={kept} />}
            {t && tab === "more" && <MoreScreen ctx={ctx} t={t} reloadTournament={load} kept={kept} boardsTab={hasBoards} />}
          </main>
        </>
      )}
      <nav class="tabs" aria-label={tr("tournament.nav_aria")}>
        {tabs
          .filter((x) => x.show)
          .map((x) => (
            <button
              type="button"
              key={x.id}
              id={`tab-${x.id}`}
              class={tab === x.id ? "active" : ""}
              aria-current={tab === x.id ? "page" : undefined}
              onClick={() => go(x.id)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {ICONS[x.id]}
              </svg>
              <span>{x.label}</span>
            </button>
          ))}
      </nav>
      {t && deepLinkBoard && (
        <LiveBoardsScreen
          ctx={ctx}
          t={t}
          focusBoard={deepLinkBoard}
          foreground={props.foreground}
          onClose={() => {
            setDeepLinkBoard(null);
            props.onClearLiveBoard?.();
          }}
        />
      )}
    </div>
  );
}
