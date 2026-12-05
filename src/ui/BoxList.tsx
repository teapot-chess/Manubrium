// The boxes this phone has signed in to: pick one, rename it, forget it.
// Forgetting takes its token out of the vault.

import { useState } from "preact/hooks";
import type { SavedBox } from "../box";
import { t as tr } from "../i18n";
import { Sheet } from "./common";

export function BoxList(props: {
  boxes: SavedBox[];
  busy: boolean;
  onOpen: (box: SavedBox) => void;
  onRename: (box: SavedBox, label: string) => void;
  onForget: (box: SavedBox) => void;
  onAdd: () => void;
}) {
  const [editing, setEditing] = useState<{ box: SavedBox; label: string } | null>(null);
  const [forgetting, setForgetting] = useState<SavedBox | null>(null);
  const label = editing?.label.trim() ?? "";

  return (
    <>
      <h2>{tr("box.saved")}</h2>
      <ul class="list" id="box-list">
        {props.boxes.map((b, i) => (
          <li key={b.base} class="row">
            <button type="button" class="row-main" id={`box-open-${i}`} disabled={props.busy} onClick={() => props.onOpen(b)}>
              <span class="row-title">{b.label}</span>
              <span class="row-sub">
                {b.base}
                {!b.token && ` · ${tr("box.needs_sign_in")}`}
              </span>
            </button>
            <button type="button" class="chip" id={`box-edit-${i}`} onClick={() => setEditing({ box: b, label: b.label })}>
              {tr("box.rename")}
            </button>
            <button type="button" class="chip danger" id={`box-forget-${i}`} onClick={() => setForgetting(b)}>
              {tr("box.forget")}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" class="btn primary block" id="box-add" onClick={props.onAdd}>
        {tr("box.add_box")}
      </button>
      <p class="fine">{tr("box.saved_fine")}</p>

      {editing && (
        <Sheet title={tr("box.rename")} onClose={() => setEditing(null)} dirty={editing.label !== editing.box.label}>
          <form
            class="form"
            id="box-label-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!label) return;
              props.onRename(editing.box, label);
              setEditing(null);
            }}
          >
            <label for="box-label">{tr("box.label_label")}</label>
            <input id="box-label" value={editing.label} maxLength={60} autocomplete="off" onInput={(e) => setEditing({ ...editing, label: (e.target as HTMLInputElement).value })} />
            <button type="submit" class="btn primary block" disabled={!label}>
              {tr("box.save")}
            </button>
          </form>
        </Sheet>
      )}

      {forgetting && (
        <Sheet title={tr("box.forget_title", { name: forgetting.label })} onClose={() => setForgetting(null)}>
          <p>{tr("box.forget_text")}</p>
          <button
            type="button"
            class="btn danger block"
            id="box-forget-yes"
            onClick={() => {
              props.onForget(forgetting);
              setForgetting(null);
            }}
          >
            {tr("box.forget")}
          </button>
          <button type="button" class="btn block" onClick={() => setForgetting(null)}>
            {tr("common.keep")}
          </button>
        </Sheet>
      )}
    </>
  );
}
