import { useEffect, useRef, useState } from "preact/hooks";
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

/** A relayed tournament is read again this often while open: the banner's "last heard" stays true, the pass fresh. */
const RELAY_REFRESH_MS = 2 * 60_000;

type Tab = "round" | "teams" | "standings" | "players" | "more";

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
  const [kept, setKept] = useState(false);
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
      setKept(false);
      setError(null);
    } catch (e) {
      if (mine !== asked.current) return;
      // No cloud, but a relayed tournament whose laptop this phone may reach
      // in the hall (src/hall.ts): open it as it was last shown, and let
      // the round, standings and writes take the hall path.
      const snapshot = e instanceof OfflineError ? (hallRoutes.snapshot(ctx.server.base, line.id) as Tournament | null) : null;
      if (snapshot && !t) {
        setT(writableWhenRelayed(snapshot));
        setKept(true);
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
    { id: "teams", label: tr("tabs.teams"), show: t?.team ?? false },
    { id: "standings", label: tr("tabs.standings"), show: can("standings") },
    { id: "players", label: tr("tabs.players"), show: can("players") },
    { id: "more", label: tr("tabs.more"), show: true },
  ];

  return (
    <div class="screen with-tabs">
      <TopBar title={t?.name ?? line.name} subtitle={ctx.server.label} onBack={props.onBack} backLabel={tr("tournaments.title")} />
      <main class="content">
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
        {t && kept && (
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
        {!t && !error && <Loading />}
        {t && tab === "round" && <RoundScreen ctx={ctx} t={t} reloadTournament={load} />}
        {t && tab === "teams" && <TeamsScreen ctx={ctx} t={t} />}
        {t && tab === "standings" && (t.team ? <TeamStandingsScreen ctx={ctx} t={t} /> : <StandingsScreen ctx={ctx} t={t} />)}
        {t && tab === "players" && <PlayersScreen ctx={ctx} t={t} />}
        {t && tab === "more" && <MoreScreen ctx={ctx} t={t} reloadTournament={load} />}
      </main>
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
              onClick={() => setTab(x.id)}
            >
              {x.label}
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
