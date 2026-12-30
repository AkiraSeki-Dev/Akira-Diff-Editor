import type { PointerEvent as ReactPointerEvent } from "react";

interface ResizeOpts {
  min: number;
  max: number;
  get: () => number;
  set: (w: number) => void;
}

/**
 * Drag a vertical divider to resize a pane. Tracks the window-level
 * pointermove/pointerup so the drag keeps working when the cursor
 * leaves the divider (e.g. over the diff pane).
 *
 * Uses pointer capture on the divider itself so pointerup is
 * guaranteed to be delivered even when the button is released outside
 * the window — without it a lost release leaves body.resizing-col
 * stuck (pointer-events: none on everything) and the divider dead.
 */
export function startColResize(
  e: ReactPointerEvent,
  opts: ResizeOpts
): void {
  e.preventDefault();
  const startX = e.clientX;
  const startW = opts.get();
  // Highlight only THIS resizer while dragging — a body-level class lit
  // up every divider in the window at once.
  const el = e.currentTarget as HTMLElement;
  document.body.classList.add("resizing-col");
  el.classList.add("active");
  try {
    el.setPointerCapture(e.pointerId);
  } catch {
    /* capture unsupported — window listeners still cover most cases */
  }
  const move = (ev: PointerEvent) => {
    opts.set(
      Math.min(opts.max, Math.max(opts.min, startW + ev.clientX - startX))
    );
  };
  const up = () => {
    document.body.classList.remove("resizing-col");
    el.classList.remove("active");
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    window.removeEventListener("blur", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  // Alt-Tabbing mid-drag also ends it, so the state can't strand.
  window.addEventListener("blur", up);
}
