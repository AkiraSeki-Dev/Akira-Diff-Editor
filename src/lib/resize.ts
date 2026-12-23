import type { MouseEvent as ReactMouseEvent } from "react";

interface ResizeOpts {
  min: number;
  max: number;
  get: () => number;
  set: (w: number) => void;
}

/**
 * Drag a vertical divider to resize a pane. Tracks the window-level
 * mousemove/mouseup so the drag keeps working when the cursor leaves
 * the divider (e.g. over the diff pane).
 */
export function startColResize(e: ReactMouseEvent, opts: ResizeOpts): void {
  e.preventDefault();
  const startX = e.clientX;
  const startW = opts.get();
  document.body.classList.add("resizing-col");
  const move = (ev: MouseEvent) => {
    opts.set(
      Math.min(opts.max, Math.max(opts.min, startW + ev.clientX - startX))
    );
  };
  const up = () => {
    document.body.classList.remove("resizing-col");
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
}
