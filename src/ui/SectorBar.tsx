// Compact persistent sector filter bar: From / To table range, Clear,
// optional "Alarms only" & "Alarms first" toggles, and optional quick search.

import { useEffect, useState } from "preact/hooks";
import { t as tr } from "../i18n";
import { isSectorActive, parseTableInput, type SectorFilter } from "../sector";
import "./liveBoards.css";

export function SectorBar(props: {
  idPrefix: string;
  filter: SectorFilter;
  onChange: (next: SectorFilter) => void;
  onClear: () => void;
  query?: string;
  onQuery?: (q: string) => void;
  showAlarms?: boolean;
  alarmCount?: number;
  pinAlarms?: boolean;
  onPinAlarms?: (pin: boolean) => void;
  shownCount?: number;
  totalCount?: number;
}) {
  const { idPrefix, filter } = props;
  const [fromText, setFromText] = useState(filter.fromTable !== undefined ? String(filter.fromTable) : "");
  const [toText, setToText] = useState(filter.toTable !== undefined ? String(filter.toTable) : "");

  // Keep text inputs aligned if the filter is cleared or updated externally.
  useEffect(() => {
    const want = filter.fromTable !== undefined ? String(filter.fromTable) : "";
    if (parseTableInput(fromText) !== filter.fromTable) setFromText(want);
  }, [filter.fromTable]);

  useEffect(() => {
    const want = filter.toTable !== undefined ? String(filter.toTable) : "";
    if (parseTableInput(toText) !== filter.toTable) setToText(want);
  }, [filter.toTable]);

  const active = isSectorActive(filter) || Boolean(props.query?.trim());

  return (
    <div class="sector-bar" id={`${idPrefix}-sector-bar`}>
      <div class="sector-row">
        <div class="sector-range">
          <input
            type="text"
            inputMode="numeric"
            class="sector-num"
            id={`${idPrefix}-from`}
            placeholder={tr("sector.from")}
            aria-label={tr("sector.from_aria")}
            value={fromText}
            onInput={(e) => {
              const v = (e.target as HTMLInputElement).value;
              setFromText(v);
              props.onChange({ ...filter, fromTable: parseTableInput(v) });
            }}
          />
          <span class="sector-dash" aria-hidden="true">
            –
          </span>
          <input
            type="text"
            inputMode="numeric"
            class="sector-num"
            id={`${idPrefix}-to`}
            placeholder={tr("sector.to")}
            aria-label={tr("sector.to_aria")}
            value={toText}
            onInput={(e) => {
              const v = (e.target as HTMLInputElement).value;
              setToText(v);
              props.onChange({ ...filter, toTable: parseTableInput(v) });
            }}
          />
        </div>
        {props.onQuery && (
          <input
            type="search"
            class="sector-search"
            id={`${idPrefix}-search`}
            placeholder={tr("sector.search")}
            aria-label={tr("sector.search")}
            value={props.query ?? ""}
            onInput={(e) => props.onQuery!((e.target as HTMLInputElement).value)}
          />
        )}
      </div>
      <div class="sector-chips">
        {props.showAlarms && (
          <button
            type="button"
            class={`chip ${filter.alarmsOnly ? "active" : ""}`}
            id={`${idPrefix}-alarms-only`}
            aria-pressed={Boolean(filter.alarmsOnly)}
            onClick={() => props.onChange({ ...filter, alarmsOnly: !filter.alarmsOnly })}
          >
            {props.alarmCount !== undefined && props.alarmCount > 0
              ? tr("sector.alarms_only_n", { n: props.alarmCount })
              : tr("sector.alarms_only")}
          </button>
        )}
        {props.onPinAlarms && (props.alarmCount ?? 0) > 0 && (
          <button
            type="button"
            class={`chip ${props.pinAlarms ? "active" : ""}`}
            id={`${idPrefix}-pin-alarms`}
            aria-pressed={Boolean(props.pinAlarms)}
            onClick={() => props.onPinAlarms!(!props.pinAlarms)}
          >
            {tr("sector.pin_alarms")}
          </button>
        )}
        {active && (
          <button
            type="button"
            class="chip"
            id={`${idPrefix}-clear`}
            onClick={() => {
              setFromText("");
              setToText("");
              props.onQuery?.("");
              props.onClear();
            }}
          >
            {tr("sector.clear")}
          </button>
        )}
        {active && props.shownCount !== undefined && props.totalCount !== undefined && (
          <span class="sector-count" id={`${idPrefix}-count`}>
            {tr("sector.showing", { shown: props.shownCount, total: props.totalCount })}
          </span>
        )}
      </div>
    </div>
  );
}
