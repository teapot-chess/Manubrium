// A heading that opens: More is a page of these, so what is in it can be
// read without walking past all of it first.

import type { ComponentChildren } from "preact";
import { useKept, type Kept } from "./kept";

export function Fold(props: {
  id: string;
  title: string;
  /** What is worth knowing without opening it: "3 waiting". */
  note?: string | null;
  tone?: "warn";
  open?: boolean;
  kept?: Kept;
  children: ComponentChildren;
}) {
  const [open, setOpen] = useKept(props.kept, `fold.${props.id}`, () => props.open ?? false);
  return (
    <details class="fold" id={`fold-${props.id}`} open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <h2>{props.title}</h2>
        {props.note && <span class={`fold-note ${props.tone ?? ""}`}>{props.note}</span>}
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 5l7 7-7 7" />
        </svg>
      </summary>
      <div class="fold-body">{props.children}</div>
    </details>
  );
}
