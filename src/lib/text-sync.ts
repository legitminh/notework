import { Annotation, ChangeSet, Transaction, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * Editors of the same file in other tabs (or windows) of this browser stay the same as you type:
 * each edit goes to the others at once, and a full copy follows shortly after so they can never
 * drift apart. The editor where the person types owns saving; the others take its edits without
 * becoming unsaved, and every save tells the others the file's new size and time, so none of them
 * reports the file as changed outside the editor. If two editors type at the same moment, the
 * one whose id sorts first wins, so all copies end up the same.
 */
export const remoteChange = Annotation.define<boolean>();

type Message = { file: string; from: string } & (
  | { kind: 'changes'; changes: unknown; length: number }
  | { kind: 'text'; text: string }
  | { kind: 'hello' }
  | { kind: 'saved'; size: number; modified: number; hash: string });

/** A quick fingerprint of a document, to tell whether a save holds this editor's text. */
export function textHash(doc: Text | string) {
  let hash = 0x811c9dc5;
  for (const part of typeof doc === 'string' ? [doc] : doc) {
    for (let index = 0; index < part.length; index++) hash = Math.imul(hash ^ part.charCodeAt(index), 0x01000193);
    hash = Math.imul(hash ^ 10, 0x01000193);
  }
  return `${doc.length}:${(hash >>> 0).toString(36)}`;
}

/** Replace `view`'s text with `text`, changing only the part that differs, as a remote change. */
function adopt(view: EditorView, text: string) {
  const doc = view.state.doc.toString();
  if (doc === text) return;
  let start = 0;
  while (start < doc.length && start < text.length && doc[start] === text[start]) start++;
  let end = 0;
  while (end < doc.length - start && end < text.length - start && doc[doc.length - 1 - end] === text[text.length - 1 - end]) end++;
  view.dispatch({ changes: { from: start, to: doc.length - end, insert: text.slice(start, text.length - end) },
    annotations: [remoteChange.of(true), Transaction.addToHistory.of(false)] });
}

const CHECKPOINT_MS = 300;

export function textSync(file: string, view: () => EditorView | undefined, onSaved: (size: number, modified: number, hash: string) => void) {
  if (typeof BroadcastChannel === 'undefined') return { changed() {}, saved() {}, close() {} };
  const channel = new BroadcastChannel('notework-text');
  const self = crypto.randomUUID();
  let checkpoint: ReturnType<typeof setTimeout> | undefined, lastLocal = 0;
  const post = (message: Message) => channel.postMessage(message);
  const sendText = () => { const editor = view(); if (editor) post({ file, from: self, kind: 'text', text: editor.state.doc.toString() }); };

  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    const editor = view();
    if (data?.file !== file || data.from === self || !editor) return;
    if (data.kind === 'hello') sendText();
    else if (data.kind === 'changes') {
      // Applies only on the text it was made on; otherwise the full copy that follows fixes it.
      if (editor.state.doc.length === data.length) {
        try { editor.dispatch({ changes: ChangeSet.fromJSON(data.changes), annotations: [remoteChange.of(true), Transaction.addToHistory.of(false)] }); }
        catch { /* The full copy follows. */ }
      }
    } else if (data.kind === 'text') {
      if (data.from < self) adopt(editor, data.text);
      else if (Date.now() - lastLocal > CHECKPOINT_MS) {
        // Idle here: take theirs, and tell editors that sort after this one.
        if (editor.state.doc.toString() !== data.text) { adopt(editor, data.text); sendText(); }
      }
    } else if (data.kind === 'saved') onSaved(data.size, data.modified, data.hash);
  };
  post({ file, from: self, kind: 'hello' });

  return {
    /** A local edit: send it now, and a full copy once typing pauses. */
    changed(changes: ChangeSet, length: number) {
      lastLocal = Date.now();
      post({ file, from: self, kind: 'changes', changes: changes.toJSON(), length });
      clearTimeout(checkpoint);
      checkpoint = setTimeout(sendText, CHECKPOINT_MS);
    },
    saved(size: number, modified: number, doc: Text) { post({ file, from: self, kind: 'saved', size, modified, hash: textHash(doc) }); },
    close() { clearTimeout(checkpoint); channel.close(); }
  };
}
