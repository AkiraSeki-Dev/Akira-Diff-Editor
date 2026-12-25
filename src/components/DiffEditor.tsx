import { useEffect, useRef } from "react";
import {
  Annotation,
  EditorState,
  StateField,
  type Extension,
  type Range,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  type ViewUpdate,
  keymap,
  WidgetType,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { searchKeymap } from "@codemirror/search";
import type { CharRange } from "../lib/worddiff";

/**
 * The working-copy right pane: a real CodeMirror 6 editor whose document is
 * the new file. GitHub Desktop's right pane is a real editor, so instead of
 * one <input> per line this one gives true cursor/selection/paste behaviour.
 *
 * Row-lock with the left pane and the gutter: the editor's doc lines are the
 * new file's lines in order, and a pure-delete position (an aligned row with
 * no new line) is painted as a 20px gap — as padding on the adjacent real
 * line, NOT as a separate element between lines — so every rendered row
 * lines up 1:1 with the left pane's rows and one scrollbar worth of pixels
 * keeps the columns in step.
 *
 * Why padding, not a block line widget: a widget between two lines has its
 * own document position at the newline, and a click at the end of the upper
 * line that drifts a few px into the widget band becomes a micro-drag whose
 * selection spans the newline — the next keystroke then *replaces* that
 * newline and joins two lines. With the gap as the upper line's own
 * padding, the whole band belongs to that line: any click in it resolves to
 * one unambiguous position on that line, so nothing a single keystroke
 * replaces can ever contain a newline.
 *
 * The decoration set (add-line tints, word marks, gap padding, the
 * "no newline at end of file" note, the hunk-jump flash) is rebuilt from the
 * shared aligned model whenever it changes; user edits flow back through
 * `onDoc` and the model regrows on the parent's next render.
 */

type AlnRow = {
  o: number | null;
  n: number | null;
  note?: string;
  noteSide?: "l" | "r" | "b";
};

interface DecoSpec {
  aligned: AlnRow[];
  wordN: Map<number, CharRange[]>;
  /** The word under the right-click — painted in the solid tick green. */
  wordSel: { line: number; range: [number, number] } | null;
  addSet: Set<number>;
  flash: number | null;
}

const decoChange = Annotation.define<DecoSpec>();

/** One pure-delete row = one 20px gap. */
const GAP_PX = (k: number) => `${k * 20}px`;

/**
 * Build the right pane's decoration set from the aligned model. Doc line k
 * is the k-th aligned row that has a new line (invariant: the non-null n
 * values are exactly 1..newLen in row order), so we walk the model keeping a
 * doc-line counter. Rows without a new line become gap padding on the
 * adjacent real line: a run of deletions *before* the first line pads line 1
 * on top, a run *between* lines pads the upper line on the bottom, and a run
 * *after* the last line pads the last line on the bottom.
 */
function buildDeco(state: EditorState, spec: DecoSpec): DecorationSet {
  const { aligned, wordN, wordSel, addSet, flash } = spec;
  const decos: Range<Decoration>[] = [];
  let docL = 0;
  let gap = 0; // pure-delete rows seen since the last real line
  for (const row of aligned) {
    if (row.n == null) {
      gap++;
      continue;
    }
    if (docL >= state.doc.lines) break;
    docL++;
    const line = state.doc.line(docL);
    if (gap > 0) {
      const pad = GAP_PX(gap);
      const attrs = {
        style: `--gap: ${pad}; ` +
          (docL === 1 ? `padding-top: ${pad};` : `padding-bottom: ${pad};`),
      };
      const gapCls = docL === 1 ? "cm-gapt" : "cm-gapb";
      const target = docL === 1 ? line.from : state.doc.line(docL - 1).from;
      decos.push(
        Decoration.line({ class: gapCls, attributes: attrs }).range(target)
      );
      gap = 0;
    }
    const cls =
      (addSet.has(docL) ? "cm-add" : "") + (flash === docL ? " cm-flash" : "");
    if (cls) decos.push(Decoration.line({ class: cls.trim() }).range(line.from));
    const ranges = wordN.get(docL);
    if (ranges) {
      const max = line.length - 1; // exclude the trailing newline
      for (const [s, e] of ranges) {
        const a = line.from + Math.min(Math.max(s, 0), max);
        const b = line.from + Math.min(Math.max(e, 0), max);
        if (b > a) {
          const sel =
            wordSel != null &&
            wordSel.line === docL &&
            wordSel.range[0] === s &&
            wordSel.range[1] === e;
          decos.push(
            Decoration.mark({ class: sel ? "cm-word cm-word-sel" : "cm-word" }).range(
              a,
              b
            )
          );
        }
      }
    }
    if (row.note && (row.noteSide === "r" || row.noteSide === "b"))
      decos.push(
        Decoration.widget({ widget: new NoteWidget(row.note), side: 1 }).range(
          line.to
        )
      );
  }
  if (gap > 0 && docL > 0) {
    // Deletions after the last real line: pad the last line on the bottom.
    const pad = GAP_PX(gap);
    decos.push(
      Decoration.line({
        class: "cm-gapb",
        attributes: { style: `--gap: ${pad}; padding-bottom: ${pad};` },
      }).range(state.doc.line(docL).from)
    );
  }
  return Decoration.set(decos, true);
}

const decoField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    const spec = tr.annotation(decoChange);
    if (spec) deco = buildDeco(tr.state, spec);
    return deco;
  },
});

/** "⊘ No newline at end of file" marker after the line's text. */
class NoteWidget extends WidgetType {
  constructor(private text: string) {
    super();
  }
  eq(other: NoteWidget) {
    return this.text === other.text;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-note";
    s.textContent = `⊘ ${this.text}`;
    return s;
  }
  ignoreEvent() {
    return true;
  }
}

const baseExtensions: Extension[] = [
  history(),
  EditorState.tabSize.of(4),
  EditorView.editable.of(true),
  keymap.of([
    ...searchKeymap,
    ...defaultKeymap,
    ...historyKeymap,
    indentWithTab,
  ]),
  decoField,
  // A bare StateField doesn't render — wire its value into the view's
  // decoration source so the set actually paints.
  EditorView.decorations.from(decoField),
];

interface Props {
  /** The new file at load time — the editor's initial doc. Remount (key) to reset. */
  text: string;
  aligned: AlnRow[];
  wordN: Map<number, CharRange[]>;
  wordSel: { line: number; range: [number, number] } | null;
  addSet: Set<number>;
  flash: number | null;
  /** Fires on every user edit with the full new text. */
  onDoc: (text: string) => void;
  /** Fires on every edit transaction (for the edited-line dots). */
  onEdited?: (u: ViewUpdate) => void;
  /** Fired with the EditorView once, null on unmount. */
  onView: (view: EditorView | null) => void;
  /** Fired when the editor's scroller scrolls (native wheel/keyboard). */
  onScroll: () => void;
}

export default function DiffEditor({
  text,
  aligned,
  wordN,
  wordSel,
  addSet,
  flash,
  onDoc,
  onEdited,
  onView,
  onScroll,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Latest callbacks without re-creating the view (mount is one-shot;
  // doc resets come through a remount via the parent's key).
  const cbRef = useRef({ onDoc, onEdited, onScroll });
  cbRef.current = { onDoc, onEdited, onScroll };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: text,
        extensions: [
          ...baseExtensions,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) {
              cbRef.current.onDoc(u.state.doc.toString());
              cbRef.current.onEdited?.(u);
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    const scroll = () => cbRef.current.onScroll();
    view.scrollDOM.addEventListener("scroll", scroll);
    onView(view);
    return () => {
      view.scrollDOM.removeEventListener("scroll", scroll);
      view.destroy();
      viewRef.current = null;
      onView(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Rebuild the decorations when the model, ranges, word selection, or
  // flash change.
  useEffect(() => {
    const v = viewRef.current;
    if (!v) return;
    v.dispatch({
      annotations: decoChange.of({ aligned, wordN, wordSel, addSet, flash }),
    });
  }, [aligned, wordN, wordSel, addSet, flash]);

  return <div className="diff-cm-host" ref={hostRef} />;
}
