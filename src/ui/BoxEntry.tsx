// The way into the hall box screen: one button, and the screen over whatever
// was there.

import { useState } from "preact/hooks";
import { t as tr } from "../i18n";
import { BoxScreen } from "./BoxScreen";

export function BoxEntry() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" class="btn block" id="open-hall-box" onClick={() => setOpen(true)}>
        {tr("box.entry")}
      </button>
      {open && <BoxScreen onClose={() => setOpen(false)} />}
    </>
  );
}
