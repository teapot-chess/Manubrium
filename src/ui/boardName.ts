// What a physical board is called on screen.
//
// Alnasl names a board nobody named after the order it was added in: "Board 3"
// is the third board the box ever saw, and stays that wherever it is put. At
// table 1 that read "Table 1 · Board 3", two numbers of which one means
// nothing in the hall. So at a table such a name is left out, and told once,
// on the board's own sheet. A name somebody gave, or a serial number (always
// five digits), stays.

import { t as tr } from "../i18n";

export interface Named {
  table: number | null;
  name: string;
}

const COUNTED = /^(Board|Bord) \d{1,3}$/;

/** A name Alnasl counted out, on a board that has a table to go by. */
export function countedName(b: Named): boolean {
  return b.table !== null && COUNTED.test(b.name.trim());
}

/** The board's title: its table, and its name where that says something. */
export function boardTitle(b: Named): string {
  if (b.table === null) return b.name;
  return countedName(b) ? tr("live.table_only", { n: b.table }) : tr("live.table_n", { n: b.table, name: b.name });
}

/** The board in a question about it: "Remove the board at table 1?" */
export function boardInQuestion(b: Named): string {
  return b.table === null ? b.name : tr("live.the_board_at", { n: b.table });
}

/** "Alnasl calls this board Board 3", where the title leaves that out. */
export function calledLine(b: Named): string | null {
  return countedName(b) ? tr("live.called", { name: b.name }) : null;
}

/** A question that starts with the board, as Dutch ones do, still starts with a capital. */
export function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
