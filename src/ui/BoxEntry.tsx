// The way into the hall box screen: one button, and the screen over whatever
// was there.

import { useState } from "preact/hooks";
import type { Tournament } from "../api";
import { t as tr } from "../i18n";
import type { Ctx } from "./App";
import { BoxScreen } from "./BoxScreen";

export function BoxEntry(props: { tournament?: { ctx: Ctx; t: Tournament } }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" class="btn block" id="open-hall-box" onClick={() => setOpen(true)}>
        {tr("box.entry")}
      </button>
      {open && <BoxScreen tournament={props.tournament} onClose={() => setOpen(false)} />}
    </>
  );
}
