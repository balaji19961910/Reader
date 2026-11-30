// The code editor of the practice screen: its own CodeMirror view (the file viewer in codeview.ts has another).
// Tab is not taken by the editor, so keyboard and TV-remote users can move on; Escape also leaves it.

import { EditorView, basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

let view: EditorView | null = null;

/**
 * The editor appears at once with the code; syntax colours are added when their language pack has loaded.
 * (Building the editor only after the load left a gap in which Run saw no editor and sent empty code.)
 */
export async function mountEditor(parent: HTMLElement, text: string, fileName: string, onChange: (code: string) => void) {
  destroyEditor();
  const langSlot = new Compartment();
  let t = 0;
  const mine = (view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        EditorView.lineWrapping,
        langSlot.of([]),
        keymap.of([{ key: "Escape", run: (v) => (v.contentDOM.blur(), true) }]),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return;
          clearTimeout(t);
          t = window.setTimeout(() => onChange(u.state.doc.toString()), 400);
        }),
        EditorView.contentAttributes.of({ "aria-label": "Your code", autocapitalize: "off", autocorrect: "off", spellcheck: "false" }),
      ],
    }),
  }));
  try {
    const d = LanguageDescription.matchFilename(languages, fileName);
    const lang = d ? await d.load() : null;
    if (lang && view === mine) mine.dispatch({ effects: langSlot.reconfigure(lang) });
  } catch {
    /* plain text */
  }
}

export const hasEditor = () => view !== null;

export const editorCode = () => view?.state.doc.toString() ?? "";

export function setEditorCode(text: string) {
  if (view) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

export function destroyEditor() {
  view?.destroy();
  view = null;
}
