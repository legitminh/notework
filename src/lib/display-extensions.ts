// The read-only display of a text document: what previews, embedded pages and export show.
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { indentUnit } from '@codemirror/language';
import { prettyDisplay, type PrettyContext } from './pretty-display';
import { isMarkdownName, markdownDisplay } from './markdown-display';
import { pageReferences } from './page-references';
import { wikiDisplay } from './wiki-display';
import { symbolDisplay } from './symbol-display';
import { styleDisplay } from './style-display';
import { blockDisplay } from './block-display';
import { functionDisplay } from './function-display';
import type { PreviewLocation } from './preview-location';
import type { StateNode, Workspace } from './workspace';

export interface DisplayOptions {
  workspace: Workspace;
  node: StateNode;
  wrapLines: boolean;
  prettyFontSize: boolean;
  prettyMargin: boolean;
  showLineNumbers: boolean;
  inheritedPretty?: PrettyContext;
  ancestors: string[];
  context: Map<unknown, unknown>;
  catalog: () => Promise<StateNode[]>;
  onOpenReference?: (id: string, location?: PreviewLocation) => void;
  /** The image and drawing pages field, which the caller fills with previews. */
  pages: Extension;
  label?: string;
}

export function displayExtensions(options: DisplayOptions): Extension[] {
  const { workspace, node, wrapLines, prettyFontSize, prettyMargin, showLineNumbers, inheritedPretty, ancestors, context, catalog, onOpenReference } = options;
  return [EditorState.readOnly.of(true), EditorView.editable.of(false),
    EditorView.contentAttributes.of({ role: 'document', 'aria-label': options.label ?? `preview of ${node.name}`, tabindex: '-1' }),
    indentUnit.of('  '), EditorState.tabSize.of(2),
    prettyDisplay(prettyFontSize, prettyMargin, inheritedPretty),
    isMarkdownName(node.name) ? markdownDisplay(true) : [blockDisplay(), styleDisplay()],
    pageReferences({ workspace, source: node, wrapLines, prettyFontSize, prettyMargin, readOnly: true, catalog, ancestors, context, onOpen: (id, location) => onOpenReference?.(id, location) }),
    wikiDisplay(() => {}, true), symbolDisplay(), functionDisplay(), options.pages,
    showLineNumbers ? lineNumbers() : [], wrapLines ? EditorView.lineWrapping : [],
    EditorView.theme({
      '&': { color: 'var(--primary)', backgroundColor: 'var(--background)', fontSize: 'clamp(12px, calc(var(--min-box) * .4), 28px)' },
      '.cm-content': { fontFamily: 'var(--notework-editor-font, var(--font-sans))', fontFeatureSettings: 'var(--notework-editor-features)', padding: '10px 0' },
      '.cm-scroller': { fontFamily: 'var(--notework-editor-font, var(--font-sans))', fontFeatureSettings: 'var(--notework-editor-features)', lineHeight: '1.6', overflow: 'hidden' },
      '.cm-gutters': { backgroundColor: 'var(--background)', color: 'var(--tertiary)', borderColor: 'var(--tertiary)' }
    })];
}
