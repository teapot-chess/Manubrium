import { useEffect, useState } from "preact/hooks";
import { refOf, type Ref, type Standings, type Tournament } from "../api";
import type { Ctx } from "./App";
import { describeError, Empty, Loading, Notice, ShareButton, TryAgain } from "./common";
import { PlayerSheet } from "./PlayerSheet";
import { PrizeList } from "./PrizeList";
import { formatNumber as format, standingsText } from "../share";
import { t } from "../i18n";
import { useKept, type Kept } from "./kept";

/**
 * Mid-round, points already count the results entered, but tie-breaks only
 * count complete rounds - on the server's Standings page too. Without a word
 * about it, a leader on 2 points with a Buchholz of 0 looks like a bug.
 */
export function tiebreakNote(s: Standings): string | null {
  const through = s.tiebreaks_through;
  const paired = s.rounds_paired;
  if (s.tiebreaks.length === 0 || through === undefined || paired === undefined || through >= paired) return null;
  return through === 0 ? t("standings.tb_none") : t("standings.tb_some", { through });
}

export function StandingsScreen(props: { ctx: Ctx; t: Tournament; kept?: Kept }) {
  const [s, setS] = useKept<Standings | null>(props.kept, "standings.loaded", () => null);
  const [error, setError] = useState<string | null>(null);
  const [player, setPlayer] = useState<Ref | null>(null);
  const [loads, setLoads] = useState(0);

  async function load() {
    setError(null);
    setLoads((n) => n + 1);
    try {
      setS(await props.ctx.api.standings(props.t.id));
    } catch (e) {
      setError(describeError(e));
    }
  }

  useEffect(() => {
    load();
  }, [props.t.id]);

  return (
    <div class="standings">
      {error && <Notice kind="error">{error}</Notice>}
      {error && !s && <TryAgain id="standings-retry" onClick={load} />}
      {!s && !error && <Loading />}
      {s && s.rows.length === 0 && <Empty>{t("standings.none")}</Empty>}
      {s && s.rows.length > 0 && (
        <div class="view-tools">
          <ShareButton id="share-standings" title={t("standings.share_title", { name: props.t.name })} text={() => standingsText(props.t, s)} />
        </div>
      )}
      {s && s.rows.length > 0 && (
        <div class="table-wrap">
          <table id="standings" class="fixed-names">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">{t("standings.player")}</th>
                <th scope="col" class="num">{t("standings.pts")}</th>
                {s.tiebreaks.map((tb) => (
                  <th scope="col" class="num" key={tb.code} title={tb.name}>
                    {tb.code}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.rows.map((r, i) => (
                <tr key={r.player?.id ?? i}>
                  <td>{r.rank ?? ""}</td>
                  <td class="player">
                    {r.player ? (
                      <button type="button" class="link" id={`standings-player-${r.player.id}`} onClick={() => setPlayer(refOf(r.player!))}>
                        {r.player.title && <em>{r.player.title} </em>}
                        {r.player.name}
                      </button>
                    ) : null}
                  </td>
                  <td class="num strong">{r.points}</td>
                  {s.tiebreaks.map((tb) => (
                    <td class="num" key={tb.code}>
                      {format(r.tiebreaks[tb.code])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {s && s.rows.length > 0 && tiebreakNote(s) && (
        <p class="fine" id="standings-tiebreak-note">
          {tiebreakNote(s)}
        </p>
      )}
      {s && s.rows.length > 0 && <PrizeList ctx={props.ctx} t={props.t} reload={loads} onPlayer={setPlayer} />}
      {s && (
        <button type="button" class="btn ghost block" onClick={load}>
          {t("tournaments.refresh")}
        </button>
      )}
      {player !== null && <PlayerSheet ctx={props.ctx} t={props.t} playerId={player} onClose={() => setPlayer(null)} />}
    </div>
  );
}

