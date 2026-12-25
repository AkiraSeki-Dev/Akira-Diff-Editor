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
 * no new line) is painted as a 20px spacer bar via a block line widget, so
 * every rendered row lines up 1:1 with the left pane's rows and one scrollbar
 * worth of pixels keeps the columns in step.
 *
 * The decoration set (add-line tints, word marks, spacer bars, the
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

/**
 * Build the right pane's decoration set from the aligned model. Doc line k
 * is the k-th aligned row that has a new line (invariant: the non-null n
 * values are exactly 1..newLen in row order), so we walk the model keeping a
 * doc-line counter; rows without a new line become spacer bars.
 */
function buildDeco(state: EditorState, spec: DecoSpec): DecorationSet {
  const { aligned, wordN, wordSel, addSet, flash } = spec;
  const decos: Range<Decoration>[] = [];
  let docL = 0;
  for (const row of aligned) {
    if (row.n == null) {
      if (docL >= state.doc.lines) break;
      const pos = docL === 0 ? 0 : state.doc.line(docL).to;
      decos.push(
        Decoration.widget(
          { widget: new SpacerWidget(), block: true, side: 1 },
        ).range(pos)
      );
      continue;
    }
    docL++;
    if (docL > state.doc.lines) break;
    const line = state.doc.line(docL);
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

/** 20px empty bar where the new side has no line (a pure delete). */
class SpacerWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const d = document.createElement("div");
    d.className = "cm-spacer";
    return d;
  }
  ignoreEvent() {
    return true;
  }
}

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
