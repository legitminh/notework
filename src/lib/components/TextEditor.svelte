<script module lang="ts">
  import { getCM, vim, Vim } from '@replit/codemirror-vim';
  import type { EditorView as VimEditorView } from '@codemirror/view';
  import { foldLine, indentFolding, type FoldAction } from '../indent-folding';
  import { wikiPattern } from '../wiki';
  import { pageReferencePattern } from '../page-pattern';
  import { onlineUrl } from '../online-resources';
  import { readClipboard, writeClipboard } from '../system-clipboard';

  const vimSaves = new WeakMap<VimEditorView, () => void>();
  Vim.defineEx('write', 'w', (cm) => vimSaves.get(cm.cm6)?.());
  for (const [keys, action] of Object.entries({ zc: 'close', zo: 'open', za: 'toggle', zC: 'closeRecursive', zO: 'openRecursive', zM: 'closeAll', zR: 'openAll' } satisfies Record<string, FoldAction>)) {
    const name = `notework-${action}`;
    Vim.defineAction(name, (cm) => foldLine(cm.cm6, action));
    Vim.mapCommand(keys, 'action', name, {}, { context: 'normal' });
  }
  Vim.defineEx('fold', 'fold', (cm) => foldLine(cm.cm6, 'close'));
  Vim.defineEx('foldopen', 'foldo', (cm) => foldLine(cm.cm6, 'open'));
  Vim.defineEx('foldclose', 'foldc', (cm) => foldLine(cm.cm6, 'close'));
  Vim.defineOperator('notework-fold', (cm, _args, _ranges, anchor) => {
    foldLine(cm.cm6, 'close', cm.indexFromPos(anchor));
    return anchor;
  });
  Vim.mapCommand('zf', 'operator', 'notework-fold', {}, {});

  // gf follows the [[link]] under the cursor, or the next one on its line, or the line's \page.
  const vimLinks = new WeakMap<VimEditorView, (token: string) => void>();
  Vim.defineAction('notework-follow-link', (cm) => {
    const view = cm.cm6, head = view.state.selection.main.head, line = view.state.doc.lineAt(head);
    const at = head - line.from;
    const links = [...line.text.matchAll(wikiPattern)].map((match) => ({ from: match.index, to: match.index + match[0].length, token: match[1].trim() }));
    const page = pageReferencePattern.exec(line.text)?.[2].trim();
    const token = (links.find((link) => link.from <= at && at < link.to) ?? links.find((link) => link.from >= at))?.token
      ?? (page && !onlineUrl(page) ? page : undefined);
    if (token) vimLinks.get(view)?.(token);
  });
  Vim.mapCommand('gf', 'action', 'notework-follow-link', {}, { context: 'normal' });

  // Like Neovim's clipboard=unnamedplus: yanks and deletes to the unnamed register (or "+ and "*)
  // also go to the system clipboard, and p and P put from it.
  const registers = Vim.getRegisterController();
  const pushText = registers.pushText.bind(registers);
  const clipboardRegister = (name: string | null | undefined) => !name || name === '"' || name === '*' || name === '+';
  registers.pushText = (name, operator, text, linewise, blockwise) => {
    pushText(name, operator, text, linewise, blockwise);
    if (clipboardRegister(name)) void writeClipboard(registers.unnamedRegister.toString());
  };
  /** Before p or P from the unnamed register, take the clipboard into it. */
  function putFromClipboard(event: KeyboardEvent, view: VimEditorView) {
    if ((event.key !== 'p' && event.key !== 'P') || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return false;
    const cm = getCM(view), vim = cm?.state.vim;
    if (!cm || !vim || vim.insertMode || vim.inputState.operator || !clipboardRegister(vim.inputState.registerName) ||
        vim.inputState.registerName === '+' || !/^\d*[\[\]g]?$/.test(vim.inputState.keyBuffer.join(''))) return false;
    event.preventDefault();
    const key = event.key;
    void readClipboard().then((text) => {
      // Text Vim put there itself keeps its register, so linewise and blockwise puts still work.
      if (text && text !== registers.unnamedRegister.toString()) registers.unnamedRegister.setText(text, text.endsWith('\n'));
      Vim.handleKey(cm, key, 'user');
    });
    return true;
  }
</script>

<script lang="ts">
  import Control from './Control.svelte';
  import { Icon } from '@legitminh/keyflow';
  import { paneTab, windowPanes } from '../window-panes.svelte';
  import { HOST_TAB } from '../window-layout';
  import { remoteChange, textHash, textSync } from '../text-sync';
  import ImageEditor from './ImageEditor.svelte';
  import VisualDocumentEditor from './VisualDocumentEditor.svelte';
  import { createVisualDocument } from '../visual-documents';
  import { connectSibling } from '../wiki';
  import { loadDrawing } from '../drawing-files';
  import { nodeId } from '../workspace';
  import CanvasSizeForm from './CanvasSizeForm.svelte';
  import type { CanvasSize } from '../canvas-size';
  let rasterHost = $state<HTMLDivElement>();
  let rasterFormat = $state<'visual'>();
  import { imageFormat, readImage, composite, canvasBlob, type ImageFormat } from '../images';
  import { saveImage } from '../drawing-files';
  import { dialogShortcuts } from '../shortcut-scope.svelte';
  import StorageNotice from './StorageNotice.svelte';
  import { getBackgroundSync } from '../github/background.svelte';
  import { lineIndex } from '../line-index';
  import { deleteCharBackward, deleteCharForward, cursorCharLeft, cursorCharRight, cursorLineUp, cursorLineDown, selectAll, undo, redo } from '@codemirror/commands';
  import { deleteResource } from '../delete-resource';
  import { resolveFileReference } from '../wiki';
  import EditorTitle from './EditorTitle.svelte';
  import { preserveContentFocus } from '../editor-focus';
  import { getAllContexts, onMount, tick } from 'svelte';
  import { Compartment, EditorState, Prec, Text, Transaction, type EditorSelection } from '@codemirror/state';
  import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine } from '@codemirror/view';
  import { Decoration, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
  import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
  import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion, completionKeymap, completionStatus, pickedCompletion, type Completion, type CompletionContext } from '@codemirror/autocomplete';
  import { bracketMatching, indentUnit } from '@codemirror/language';
  import { setDiagnostics } from '@codemirror/lint';
  import { closeSearchPanel, openSearchPanel, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
  import { parentId, ROOT, storageLabel, type Workspace, type StateNode } from '../workspace';
  import { isMissing, type LocalFile } from '../filesystem';
  import { decodedChunks, encodedChunks, inspectTextFile, type TextFormat } from '../text-resource';
  import { writeBrowserContent } from '../browser-documents';
  import { saveWorkspace } from '../persistence';
  import ExportDialog from './ExportDialog.svelte';
  import type { PdfMargins } from '../export-preferences';
  import { exportStyle } from '../export-style';
  import type { PdfSource } from '../pdf-export';
  import DrawingEditor from './DrawingEditor.svelte';
  import { svgPages, type SvgPage } from '../svg-pages';
  import type { PreviewLocation } from '../preview-location';
  import { DRAWING_PAGE_HEIGHT, DRAWING_WIDTH, svgPageNames, type Point, type Drawing } from '../drawing';
  import { functionDisplay } from '../function-display';
  import { visualNames } from '../visual-embeds';
  import { onlineImageBlob, onlineImageSize } from '../online-resources';
  import { canCreateSiblingDrawing, hasDrawingDraft, loadDrawingReference, prepareSvgPages, resolveDrawingReference, saveDrawing, saveSiblingDrawing, type DrawingResource } from '../drawing-files';
  import { wikiDisplay } from '../wiki-display';
  import { containingFolder, findWikiTarget, prepareWikiSave, requireWrite, validFilename, wikiCatalog, wikiScore, wikiToken, wikiTokens, WritePermissionRequired } from '../wiki';
  import { commandCompletion, opensCommandArguments } from '../command-completion';
  import { pageReferences } from '../page-references';
  import { isMarkdownName, markdownDisplay } from '../markdown-display';
  import { prettyDisplay } from '../pretty-display';
  import { symbolDisplay } from '../symbol-display';
  import { styleDisplay } from '../style-display';
  import { blockDisplay } from '../block-display';
  import Menu from './Menu.svelte';
  import { GitHubFile, gitBlobSha } from '../github/repository';
  import { draftQueue } from '../github/storage';
  import { vimPhysicalNavigation } from '../vim-physical-navigation';
  import ChoiceMenu from './ChoiceMenu.svelte';
  import { activateExtensionFor, type TypstRuntime } from '../extensions';

  let { workspace, node, wrapLines, prettyFontSize, prettyMargin, vimMode, vimNavigatePhysical, stylusOnly, showLineNumbers, showLineIndex, pdfMargins, autosaveMs, onExit, onMissing, onOpenLink, initialLocation, onVisualEditor, onOpenDrawing }: {
    /** Open a page command's drawing in the regular drawing editor; its exit returns to `position` in this note. */
    onOpenDrawing?: (id: string, reference: string, position: number, point?: Point) => Promise<void>;
    /** Shown for a visual document's plaintext main file: save and return to the visual editor. */
    onVisualEditor?: () => void;
    workspace: Workspace; node: StateNode; initialLocation?: PreviewLocation;
    wrapLines: boolean;
    showLineNumbers: boolean;
    showLineIndex: boolean;
    prettyFontSize: boolean;
    prettyMargin: boolean;
    vimMode: boolean;
    vimNavigatePhysical: boolean;
    stylusOnly: boolean;
    autosaveMs: number;
    pdfMargins: PdfMargins;
    onExit: () => void | Promise<void>;
    onOpenLink: (id: string, location?: PreviewLocation) => Promise<void>;
    onMissing: () => void;
  } = $props();
  const sync = getBackgroundSync();
  const pageContext = getAllContexts();
  let container: HTMLDivElement;
  let toolbar = $state<HTMLDivElement>();
  let usingTools = $state(false);
  export async function focusToolbar() {
    while (loading && active) await new Promise((resolve) => setTimeout(resolve, 20));
    usingTools = true;
    toolbar?.focus({ preventScroll: true });
  }
  let drawingEditor = $state<{ resumeEditing: () => void; saveForNavigation: () => Promise<boolean> }>();
  let nextLink = $state<string>();
  let followingLink = false;
  const catalogController = new AbortController();
  let catalogRequest: Promise<StateNode[]> | undefined;
  let inlineDrawing = $state.raw<{ page: SvgPage; host: HTMLDivElement; resource?: DrawingResource }>();
  let exportSource = $state.raw<PdfSource>();
  let exportSelection: EditorSelection | undefined;
  let openingDrawing = false;
  let initialDrawingPoint = $state.raw<Point>();
  let formatDialog: HTMLDialogElement;
  let choosingDrawing = $state(false);
  let choseDrawingFormat = false;
  let imagePicker: HTMLInputElement;
  const textLock = new Compartment();
  const pageWidgets = svgPages((page) => { void openDrawing(page); }, () => vimMode);
  const newDrawings = new Set<string>();
  const previews = new Map<string, Promise<DrawingResource | undefined>>();
  /** Online images already shown; they load from their site and never change here. */
  const onlineImages = new Set<string>();
  let savedPages = new Set<string>();
  let savedTokens = new Set<string>();
  const requestedCreates = new Set<string>();
  let view: EditorView | undefined;
  let handle: LocalFile;
  let format: TextFormat;
  let loading = $state(true);
  /** Why this file can be read but not changed. */
  let readOnly = $state<string>();
  let dirty = $state(false);
  /** The same file open in other tabs: edits pass between them as they are typed. */
  let textLink: ReturnType<typeof textSync> | undefined;
  let saving = $state(false);
  let error = $state.raw<unknown>();
  let waitingForPermission = $state(false);
  let loadedBytes = $state(0);
  let revision = 0;
  let savedRevision = 0;
  let active = false;
  let releaseGitHubFile: (() => void) | undefined;
  let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSaveAt = 0;
  let githubBase: string | null = null;
  let githubBasedOn: string | null = null;
  let githubPending = $state(false);
  let githubPublishing = $state(false);
  let queuePersisted = false;
  type TypstMode = 'source' | 'preview' | 'mixed' | 'split';
  let typstMode = $state<TypstMode>('source');
  let typstRuntime = $state.raw<TypstRuntime>();
  let typstPreview = $state('');
  let typstRendering = $state(false);
  let typstTimer: ReturnType<typeof setTimeout> | undefined;
  let releaseExtension: (() => void) | undefined;
  const isTypst = $derived(/\.typ$/i.test(node.name));
  const withGitHubDraft = draftQueue();

  const typstColors = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(editor: EditorView) { this.decorations = this.build(editor); }
    update(update: ViewUpdate) { if (update.docChanged || update.selectionSet || update.viewportChanged) this.decorations = this.build(update.view); }
    build(editor: EditorView) {
      if (!isTypst) return Decoration.none;
      const marks: { from: number; to: number; value: Decoration }[] = [];
      const rules: [RegExp, string][] = [
        [/\/\/.*$/gm, 'typst-comment'], [/"(?:[^"\\]|\\.)*"/g, 'typst-string'],
        [/#(?:let|set|show|if|else|for|while|import|include|return|context)\b/g, 'typst-keyword'],
        [/^=+\s.*$/gm, 'typst-heading'], [/\$[^$]*\$/g, 'typst-math']
      ];
      const text = editor.state.doc.toString();
      for (const [expression, className] of rules) for (const match of text.matchAll(expression)) {
        const from = match.index!; marks.push({ from, to: from + match[0].length, value: Decoration.mark({ class: className }) });
      }
      if (typstMode === 'mixed') {
        const current = editor.state.doc.lineAt(editor.state.selection.main.head).number;
        for (let number = 1; number <= editor.state.doc.lines; number++) if (number !== current) {
          const line = editor.state.doc.line(number);
          marks.push({ from: line.from, to: line.from, value: Decoration.line({ class: 'typst-mixed-hidden' }) });
        }
      }
      return Decoration.set(marks, true);
    }
  }, { decorations: (plugin) => plugin.decorations });

  function chooseTypstMode(value: string) {
    if (!['source', 'preview', 'mixed', 'split'].includes(value)) return;
    typstMode = value as TypstMode;
    view?.dispatch({});
    if (typstMode !== 'source') scheduleTypstRender();
  }

  function scheduleTypstRender() {
    if (!typstRuntime || !view || typstMode === 'source') return;
    if (typstTimer) clearTimeout(typstTimer);
    typstTimer = setTimeout(() => { void renderTypst(); }, 120);
  }

  async function renderTypst() {
    if (!typstRuntime || !view) return;
    typstRendering = true;
    const editor = view;
    try {
      const result = await typstRuntime.render(editor.state.doc.toString());
      typstPreview = result.svg;
      editor.dispatch(setDiagnostics(editor.state, result.diagnostics.map((item) => ({
        from: Math.max(0, Math.min(editor.state.doc.length, item.from ?? item.start ?? 0)),
        to: Math.max(0, Math.min(editor.state.doc.length, item.to ?? item.end ?? item.from ?? item.start ?? 0)),
        severity: item.severity, message: item.message
      }))));
    } catch (cause) { error = cause; }
    finally { typstRendering = false; }
  }

  function* chunks(doc: Text) {
    let buffer = '';
    for (const part of doc) {
      buffer += part;
      if (buffer.length >= 65536) { yield buffer; buffer = ''; }
    }
    if (buffer) yield buffer;
  }

  async function write(snapshot: Text) {
    const current = await handle.getFile();
    if (current.size !== format.size || current.lastModified !== format.modified) throw new Error('the file changed outside this editor. export your edits before reopening it.');
    const content = encodedChunks(chunks(snapshot), format);
    if (node.storage === 'browser') await writeBrowserContent(handle, content);
    else {
      // Local machine writes happen only after an explicit Save grants write permission.
      const stream = await (handle as unknown as FileSystemFileHandle).createWritable();
      try { for (const chunk of content) await stream.write(chunk); await stream.close(); }
      catch (cause) { await stream.abort().catch(() => {}); throw cause; }
    }
    const saved = await handle.getFile();
    format = { ...format, size: saved.size, modified: saved.lastModified };
    workspace.setFormat(node.id, format);
    textLink?.saved(format.size, format.modified, snapshot);
  }

  function catalog() {
    return catalogRequest ??= wikiCatalog(workspace, catalogController.signal).catch((cause) => {
      catalogRequest = undefined;
      throw cause;
    });
  }

  async function completeWiki(context: CompletionContext) {
    const match = context.matchBefore(/\[\[[^\[\]\n]*$/);
    if (!match) return null;
    const query = match.text.slice(2).trim();
    let files: StateNode[];
    try { files = await catalog(); }
    catch { return null; }
    if (context.aborted) return null;
    const option = (label: string, token: string, detail?: string, create = false): Completion => ({
      label, detail,
      apply(editor, completion, from, to) {
        if (create) requestedCreates.add(token);
        const suffix = editor.state.sliceDoc(to, editor.state.doc.lineAt(to).to);
        const existing = /^[^\[\]]*\]\]/.exec(suffix);
        editor.dispatch({
          changes: { from, to: to + (existing?.[0].length ?? 0), insert: token + ']]' },
          selection: { anchor: from + token.length + 2 },
          annotations: [pickedCompletion.of(completion), Transaction.userEvent.of('input.complete')]
        });
      }
    });
    const options = files.filter((file) => file.id !== node.id && !/[\[\]\n]/.test(file.name))
      .map((file) => ({ file, score: Math.min(wikiScore(query, file.name), wikiScore(query, workspace.label(file))) }))
      .filter(({ score }) => Number.isFinite(score))
      .sort((a, b) => a.score - b.score || a.file.name.localeCompare(b.file.name))
      .slice(0, 8)
      .map(({ file }) => option(file.name, wikiToken(workspace, node, file, files), workspace.label(file)));
    let matches = false;
    try { matches = !!findWikiTarget(workspace, node, query, files); }
    catch { matches = true; }
    if (validFilename(query) && !matches) options.push(option(`create: ${query}`, query, undefined, true));
    return options.length ? { from: match.from + 2, options, filter: false } : null;
  }

  async function insertDrawing(kind: 'svg' | ImageFormat = 'svg', imported?: File, size?: CanvasSize) {
    if (!view || readOnly || saving || githubPublishing || inlineDrawing) return;
    error = '';
    try {
      // Brush explicitly creates a sibling SVG, so acquire directory write access
      // while this click or keyboard gesture is still active.
      if (node.storage === 'local') {
        const parent = parentId(node);
        const cached = parent === ROOT ? undefined : workspace.cachedHandle(parent);
        const folder = cached?.kind === 'directory' ? cached : await containingFolder(workspace, node, handle);
        await requireWrite(folder, true);
      }
      const name = imported ? `${imported.name.replace(/\.[^.]+$/, '')}-${crypto.randomUUID().slice(0, 8)}.${kind}` : `drawing-${crypto.randomUUID().slice(0, 8)}.${kind}`;
      if (kind !== 'svg') {
        const image = imported ? await readImage(imported) : undefined;
        let resource = await saveSiblingDrawing(workspace, node, handle, name, [], true, size);
        if (image) resource = await saveImage(resource, image, true);
        previews.set(name, Promise.resolve(resource));
        catalogRequest = undefined;
      }
      const { from, to } = view.state.selection.main;
      const before = from === view.state.doc.lineAt(from).from ? '' : '\n';
      const after = to < view.state.doc.length && view.state.sliceDoc(to, to + 1) === '\n' ? '' : '\n';
      const insert = `${before}\\${kind}page[${name}]${after}`;
      if (kind === 'svg') newDrawings.add(name);
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length + (after ? 0 : 1) },
        annotations: Transaction.userEvent.of('input'),
        scrollIntoView: true
      });
      const page = view.state.field(pageWidgets.field).pages.find((page) => page.name === name);
      if (page) await openDrawing(page);
    } catch (cause) { error = cause; }
  }

  /** Create a visual document page folder beside the note and open it inline. */
  async function insertVisual(size: CanvasSize) {
    if (!view || saving || githubPublishing || inlineDrawing) return;
    error = '';
    try {
      if (node.storage === 'github') throw new Error('create visual documents in GitHub folders with “+ file/folder”, then link them with \\visualpage.');
      const folder = await containingFolder(workspace, node, handle);
      if (node.storage === 'local') await requireWrite(folder, true);
      const name = `visual-${crypto.randomUUID().slice(0, 8)}`;
      const { directory, main } = await createVisualDocument(folder, name, size, node.storage);
      await connectSibling(workspace, node, directory as unknown as LocalFile);
      await saveWorkspace(workspace.data);
      const reference = `${name}/${name}.visual`;
      previews.set(reference, loadDrawing(main, node.storage, { workspace, node, folder: directory }));
      catalogRequest = undefined;
      const { from, to } = view.state.selection.main;
      const before = from === view.state.doc.lineAt(from).from ? '' : '\n';
      const after = to < view.state.doc.length && view.state.sliceDoc(to, to + 1) === '\n' ? '' : '\n';
      const insert = `${before}\\visualpage[${reference}]${after}`;
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length + (after ? 0 : 1) },
        annotations: Transaction.userEvent.of('input'), scrollIntoView: true });
      const page = view.state.field(pageWidgets.field).pages.find((page) => page.name === reference);
      if (page) await openDrawing(page);
    } catch (cause) { error = cause; }
  }

  function refreshDrawingPreviews() {
    if (!view || !active) return;
    for (const name of view.state.field(pageWidgets.field).names) {
      if (newDrawings.has(name) || previews.has(name) || onlineImages.has(name)) continue;
      const url = onlineUrl(name);
      if (url) {
        // Shown straight from its site, read-only; a failed load shows as unavailable.
        onlineImages.add(name);
        view.dispatch({ effects: pageWidgets.setLoading.of({ name, loading: true }) });
        void onlineImageSize(url).catch(() => ({ width: DRAWING_WIDTH, height: DRAWING_PAGE_HEIGHT })).then(({ width, height }) => {
          if (active) view?.dispatch({ effects: [pageWidgets.setLoading.of({ name, loading: false }),
            pageWidgets.setPreview.of({ name, strokes: [], image: { src: url.href, height: height / width * DRAWING_WIDTH } })] });
        });
        continue;
      }
      const loading = catalog().then((files) => loadDrawingReference(workspace, node, handle, name, files));
      previews.set(name, loading);
      view.dispatch({ effects: pageWidgets.setLoading.of({ name, loading: true }) });
      void loading.then((resource) => {
        if (active && resource && previews.get(name) === loading) {
          view?.dispatch({ effects: pageWidgets.setPreview.of({ name, strokes: resource.strokes, image: resource.preview && resource.image ? { src: resource.preview, height: resource.image.height / resource.image.width * 1024 } : undefined }) });
        }
      }).catch(() => { /* Opening the preview will report unavailable drawings. */ }).finally(() => {
        if (active && previews.get(name) === loading) view?.dispatch({ effects: pageWidgets.setLoading.of({ name, loading: false }) });
      });
    }
  }

  async function openDrawing(page: SvgPage, point?: Point) {
    if (!view || saving || githubPublishing || inlineDrawing || openingDrawing || followingLink || onlineUrl(page.name)) return;
    openingDrawing = true; error = '';
    try {
      let resource = newDrawings.has(page.name) ? undefined : await (previews.get(page.name) ?? loadDrawingReference(workspace, node, handle, page.name, await catalog()));
      if (!resource && !canCreateSiblingDrawing(page.name)) throw new Error(`drawing resource “${page.name}” could not be found.`);
      if (!active || githubPublishing || !view.state.field(pageWidgets.field).pages.some((item) => item.from === page.from && item.name === page.name)) return;
      if (handle instanceof GitHubFile) {
        if (!resource && page.name.toLowerCase().endsWith('.svg')) {
          // Give a new drawing its own local draft first, so the note's queued
          // sync links to it instead of racing to create the same file.
          resource = await saveSiblingDrawing(workspace, node, handle, page.name, [], false);
          newDrawings.delete(page.name);
          previews.set(page.name, Promise.resolve(resource));
          catalogRequest = undefined;
        }
        // Entering the drawing is a transition: sync the changed note silently.
        if (resource && (dirty || githubPending)) void queueGitHubSync(handle).catch((cause) => {
          // The note is still open; its autosave retries once the drawing closes.
          console.warn('notework: could not save the note draft before drawing.', cause);
        });
      }
      if (onOpenDrawing && await openRegularDrawing(page, resource, point)) return;
      const host = document.createElement('div');
      host.className = 'inline-drawing-host';
      view.dispatch({ effects: [
        pageWidgets.setActive.of({ from: page.from, host }),
        textLock.reconfigure([EditorState.readOnly.of(true), EditorView.editable.of(false)])
      ] });
      usingTools = false;
      initialDrawingPoint = point;
      inlineDrawing = { page, host, resource };
      await tick();
      view.requestMeasure();
    } catch (cause) { error = cause; }
    finally { openingDrawing = false; }
  }

  /** Open the drawing as its own file in the regular editor, when it is a workspace resource. */
  async function openRegularDrawing(page: SvgPage, resource: DrawingResource | undefined, point?: Point) {
    if (!resource) {
      // A new drawing needs its file before the regular editor can open it.
      try { resource = await saveSiblingDrawing(workspace, node, handle, page.name, [], false); }
      catch { return false; }
      newDrawings.delete(page.name);
      previews.set(page.name, Promise.resolve(resource));
      catalogRequest = undefined;
    }
    const target = (await resolveDrawingReference(workspace, node, handle, page.name, await catalog()))?.node;
    if (!target || !active) return false;
    followingLink = true;
    try { if (await saveForNavigation()) await onOpenDrawing!(target.id, page.name, page.to, point); }
    finally { followingLink = false; }
    return true;
  }

  async function saveInlineDrawing(strokes: Drawing, requestWrite: boolean) {
    const drawing = inlineDrawing;
    if (!drawing) return;
    const { name } = drawing.page;
    drawing.resource = drawing.resource
      ? await saveDrawing(drawing.resource, strokes, requestWrite)
      : await saveSiblingDrawing(workspace, node, handle, name, strokes, requestWrite);
    newDrawings.delete(name);
    previews.set(name, Promise.resolve(drawing.resource));
    view?.dispatch({ effects: pageWidgets.setPreview.of({ name, strokes }) });
  }

  async function closeInlineDrawing() {
    // Return to the text with the cursor at the end of the page command (e.g. \svgpage[name]).
    const page = inlineDrawing && view?.state.field(pageWidgets.field).pages
      .find((item) => item.from === inlineDrawing!.page.from && item.name === inlineDrawing!.page.name);
    view?.dispatch({ effects: [pageWidgets.setActive.of(undefined), textLock.reconfigure([])],
      ...(page ? { selection: { anchor: page.to }, scrollIntoView: true } : {}) });
    const resource = inlineDrawing?.resource, name = inlineDrawing?.page.name;
    if (resource?.image && name) view?.dispatch({ effects: pageWidgets.setPreview.of({ name, strokes: [],
      image: resource.preview ? { src: resource.preview, height: resource.image.height / resource.image.width * 1024 } : undefined }) });
    inlineDrawing = undefined;
    initialDrawingPoint = undefined;
    await tick();
    resumeEditing();
    scheduleAutosave();
  }

  async function commitInlineDrawing() {
    // Leaving the drawing must never wait on sync. Capture it before the editor
    // closes, then queue its draft in the background.
    const resource = inlineDrawing?.resource, name = inlineDrawing?.page.name;
    if (!resource || !name || !(resource.handle instanceof GitHubFile)) return;
    const file = resource.handle;
    void sync.defer(async () => {
      const target = await resolveFileReference(workspace, node, name, await catalog()).catch(() => undefined);
      // Only text jobs use the node; a drawing job publishes its draft by path.
      await sync.enqueue(target ?? node, file);
    });
  }

  async function deleteInlineDrawing() {
    const drawing = inlineDrawing;
    if (!drawing || !view || !confirm(`delete ${drawing.page.name} and its drawing file? other links to this file will stop working.`)) return;
    try {
      if (drawing.resource) {
        const target = await resolveFileReference(workspace, node, drawing.page.name, await catalog());
        if (!target) throw new Error('the drawing file could not be found.');
        // A visual document owns its page folder (main file plus layer assets).
        const owner = drawing.resource.visual && target.path.length > 1
          ? await workspace.node(nodeId(target.sourceId, target.path.slice(0, -1))).catch(() => target) : target;
        await workspace.handle(owner.id);
        await deleteResource(workspace, owner);
        workspace.forget(owner.id);
        await saveWorkspace(workspace.data);
      }
      const { from, to } = drawing.page;
      newDrawings.delete(drawing.page.name); previews.delete(drawing.page.name); catalogRequest = undefined;
      view.dispatch({ effects: [pageWidgets.setActive.of(undefined), textLock.reconfigure([])],
        changes: { from, to: to < view.state.doc.length ? to + 1 : to, insert: '' }, selection: { anchor: from } });
      inlineDrawing = undefined;
      await tick(); resumeEditing(); scheduleAutosave();
    } catch (cause) { error = cause; }
  }

  function clearAutosave() {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = undefined;
  }

  function scheduleAutosave() {
    clearAutosave();
    if (!active || !dirty || saving || githubPublishing || inlineDrawing || waitingForPermission) return;
    const delay = Math.max(0, lastSaveAt + autosaveMs - Date.now());
    autosaveTimer = setTimeout(() => {
      autosaveTimer = undefined;
      void save(false, false);
    }, delay);
  }

  async function save(leave = false, requestWrite = true) {
    if (!view || inlineDrawing) return;
    const file = handle;
    if (file instanceof GitHubFile) {
      if (githubPublishing) return;
      if (leave) await publishGitHub(file);
      else if (dirty && !saving) {
        clearAutosave();
        saving = true;
        if (requestWrite) error = '';
        try { await withGitHubDraft(() => writeGitHubDraft(file)); }
        catch (cause) { error = cause; lastSaveAt = Date.now(); }
        finally { saving = false; if (dirty) scheduleAutosave(); }
      }
      return;
    }
    if (saving) return;
    if (!dirty) {
      if (leave) await finishExit();
      return;
    }
    clearAutosave();
    saving = true; error = '';
    let succeeded = false;
    try {
      const snapshot = view.state.doc;
      const version = revision;
      const tokens = wikiTokens(snapshot);
      const creatable = wikiTokens(snapshot, false);
      const pages = svgPageNames(snapshot);
      const visuals = visualNames(snapshot, (name) => !!onlineUrl(name));
      if (node.storage === 'local') {
        // Start every permission request before the first await so an explicit
        // Exit/Ctrl+S gesture remains eligible to open the browser prompt.
        const permissions = [requireWrite(handle, requestWrite)];
        const mayCreateSibling = [...creatable].some((token) => !savedTokens.has(token) || requestedCreates.has(token)) ||
          [...pages].some((name) => canCreateSiblingDrawing(name) && (!savedPages.has(name) || newDrawings.has(name)));
        const parent = parentId(node);
        const cached = parent === ROOT ? undefined : workspace.cachedHandle(parent);
        if (mayCreateSibling && cached?.kind === 'directory') permissions.push(requireWrite(cached, requestWrite));
        await Promise.all(permissions);
      }
      if (tokens.size || pages.size || visuals.size || Object.keys(workspace.data.wiki?.[node.id] ?? {}).length) {
        const prepared = await prepareWikiSave(workspace, node, handle, tokens, tokens.size ? await catalog() : [],
          (token) => creatable.has(token) && (!savedTokens.has(token) || requestedCreates.has(token)), requestWrite);
        let svg: Awaited<ReturnType<typeof prepareSvgPages>> | undefined, shown: typeof svg;
        try {
          svg = await prepareSvgPages(workspace, node, handle, pages,
            (name) => !savedPages.has(name) || newDrawings.has(name), requestWrite, await catalog());
          // Visuals follow renames like image pages, but never create a missing file.
          shown = await prepareSvgPages(workspace, node, handle, visuals, () => false, requestWrite, await catalog(), true);
          await write(snapshot);
        } catch (cause) {
          await svg?.rollback(); await prepared.rollback(); throw cause;
        }
        workspace.replaceWikiLinks(node.id, { ...prepared.targets, ...shown?.targets, ...svg.targets });
        await saveWorkspace(workspace.data);
        for (const name of [...pages, ...visuals]) {
          newDrawings.delete(name);
          previews.delete(name);
        }
        catalogRequest = undefined;
        refreshDrawingPreviews();
      } else await write(snapshot);
      savedPages = pages;
      savedTokens = tokens;
      requestedCreates.clear();
      savedRevision = version;
      dirty = revision !== savedRevision;
      waitingForPermission = false;
      succeeded = true;
      lastSaveAt = Date.now();
      if (leave && !dirty) await finishExit();
    } catch (cause) {
      lastSaveAt = Date.now();
      if (cause instanceof WritePermissionRequired) waitingForPermission = true;
      else error = cause;
    } finally {
      saving = false;
      if (leave && succeeded && dirty) void save(true, true);
      else if (dirty && !waitingForPermission) scheduleAutosave();
    }
  }

  async function writeGitHubDraft(file: GitHubFile, replacement?: Blob) {
    const { repository, path } = file;
    const version = revision, snapshot = view!.state.doc;
    if (dirty || replacement) {
      const content = replacement ?? new Blob([...encodedChunks(chunks(snapshot), format)]);
      const previous = repository.draft(path);
      await repository.saveDraft(path, { base: previous ? previous.base : githubBase,
        basedOn: previous?.basedOn ?? githubBasedOn, content, modified: Date.now() });
      githubBasedOn = await gitBlobSha(content);
      githubPending = true;
      savedRevision = version;
      dirty = revision !== version;
      lastSaveAt = Date.now();
    }
    return { snapshot, draft: repository.draft(path) };
  }

  /**
   * Save the note's draft locally, then queue its GitHub sync as a silent
   * background job. Transitions wait only for the local draft.
   */
  async function queueGitHubSync(file: GitHubFile) {
    const { snapshot } = await withGitHubDraft(() => writeGitHubDraft(file));
    const createTokens = [...wikiTokens(snapshot, false)].filter((token) => !savedTokens.has(token) || requestedCreates.has(token));
    const createPages = [...svgPageNames(snapshot)].filter((name) => !savedPages.has(name) || newDrawings.has(name));
    // The queued job creates these files; opening one later must find it, not create it again.
    for (const name of createPages) if (newDrawings.delete(name)) previews.delete(name);
    void sync.defer(() => sync.enqueue(node, file, true, createTokens, createPages));
  }

  async function publishGitHub(file: GitHubFile) {
    githubPublishing = true; queuePersisted = false; error = ''; clearAutosave();
    const editor = view!;
    editor.dispatch({ effects: textLock.reconfigure([EditorState.readOnly.of(true), EditorView.editable.of(false)]) });
    try {
      await queueGitHubSync(file);
      queuePersisted = true;
      if (active) await finishExit();
    } catch (cause) { error = cause; }
    finally {
      if (active) editor.dispatch({ effects: textLock.reconfigure([]) });
      githubPublishing = false; if (dirty) scheduleAutosave();
    }
  }

  export async function saveForNavigation() {
    if (inlineDrawing) {
      if (!await drawingEditor?.saveForNavigation()) return false;
      await closeInlineDrawing();
    }
    if (saving) return false;
    if (handle instanceof GitHubFile) {
      try { await queueGitHubSync(handle); }
      catch (cause) { error = cause; return false; }
    } else await save(false, false);
    return !dirty;
  }

  async function finishExit() {
    const token = nextLink;
    if (!token) { await onExit(); return; }
    if (followingLink) return;
    followingLink = true; error = '';
    try {
      const references = workspace.data.wiki?.[node.id];
      const saved = references && Object.hasOwn(references, token) ? references[token] : undefined;
      const id = saved ?? findWikiTarget(workspace, node, token, await catalog())?.id;
      if (!id) throw new Error(`no file found for “${token}”. save the link to create it.`);
      if (id === node.id) {
        return;
      }
      await onOpenLink(id);
    } catch (cause) {
      error = cause;
    } finally { followingLink = false; }
  }

  function leaveEditor(token?: string) {
    if ((saving && !(handle instanceof GitHubFile)) || githubPublishing || followingLink || inlineDrawing) return;
    nextLink = token;
    if (dirty || githubPending) void save(true, true);
    else void finishExit();
  }

  async function followPage(id: string, location?: PreviewLocation) {
    if (followingLink || githubPublishing || saving || inlineDrawing || id === node.id) return;
    followingLink = true;
    try { if (await saveForNavigation()) await onOpenLink(id, location); }
    catch (cause) { error = cause; }
    finally { followingLink = false; }
  }

  function requestExit() { leaveEditor(); }

  function find() {
    if (view) openSearchPanel(view);
  }

  function focusTools(editor: EditorView) {
    closeCompletion(editor);
    closeSearchPanel(editor);
    usingTools = true;
    toolbar?.focus({ preventScroll: true });
  }

  function resumeEditing() {
    usingTools = false;
    view?.focus();
  }

  function resumePageEditing() {
    if (inlineDrawing) drawingEditor?.resumeEditing();
    else resumeEditing();
  }

  function escapeToTools(event: KeyboardEvent, editor: EditorView) {
    if (event.key !== 'Escape' || event.isComposing || editor.composing || event.repeat ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        usingTools || !editor.hasFocus || inlineDrawing || exportSource) return false;
    if (vimMode) {
      const mode = getCM(editor)?.state.vim;
      if (mode && !mode.insertMode && !mode.visualMode && !mode.exMode) {
        // Let Normal-mode Escape clear any pending Vim command before moving focus.
        queueMicrotask(() => {
          if (active && editor.hasFocus) focusTools(editor);
        });
      }
      return false;
    }
    focusTools(editor);
    return true;
  }

  function shortcuts(event: KeyboardEvent) {
    if (inlineDrawing || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) || document.querySelector('dialog[open]')) return;
    const key = event.key.toLowerCase();
    if (key !== 's' && key !== 'f' && !(key === 'b' && event.metaKey)) return;
    if (vimMode && key === 'f' && event.ctrlKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat || exportSource || githubPublishing) return;
    if (key === 'b') void insertDrawing();
    else if (key === 's') void save(false, true);
    else find();
  }

  function openExport(drawing?: Drawing) {
    if (!view || loading) return;
    // Return through the toolbar when the modal closes so CodeMirror can
    // regain focus and restore its caret itself.
    if (!usingTools && !inlineDrawing) {
      exportSelection = view.state.selection;
      toolbar?.focus({ preventScroll: true });
    }
    const snapshot = view.state.doc;
    const override = inlineDrawing && drawing ? { name: inlineDrawing.page.name, strokes: drawing } : undefined;
    const content = view.contentDOM;
    const width = parseFloat(view.dom.style.getPropertyValue('--drawing-page-width')) || content.clientWidth;
    const style = exportStyle(content, width, wrapLines, pdfMargins);
    style.background = getComputedStyle(view.dom).backgroundColor;
    const imagePages = svgPageNames(snapshot);
    exportSource = {
      kind: 'text', name: node.name, style,
      display: { workspace, node, text: snapshot.toString(), wrapLines, prettyFontSize, prettyMargin, context: pageContext, catalog, drawing: async (name) => {
        if (override?.name === name) return override.strokes;
        const url = onlineUrl(name);
        if (url) return onlineImageBlob(url);
        const resource = await loadDrawingReference(workspace, node, handle, name, await catalog());
        if (resource?.image) return { blob: await canvasBlob(await composite(resource.image)), width: resource.image.width, height: resource.image.height };
        if (resource) return resource.strokes;
        if (newDrawings.has(name) || (!savedPages.has(name) && imagePages.has(name))) return [];
        throw new Error(`drawing “${name}” is unavailable. restore it before exporting.`);
      } }
    };
  }

  async function closeExport() {
    const selection = exportSelection;
    exportSelection = undefined;
    exportSource = undefined;
    // Restore CodeMirror's selection after the dialog has left the DOM.
    await tick();
    const editor = view;
    if (!active || !editor || !selection || usingTools || inlineDrawing) return;
    editor.focus();
    editor.dispatch({ selection });
    const { anchor, head } = selection.main;
    const rendered = (pos: number) => editor.visibleRanges.some(({ from, to }) => from <= pos && pos <= to);
    if (rendered(anchor) && rendered(head)) {
      // Chromium can reset the native caret even when CodeMirror's selection is unchanged.
      const start = editor.domAtPos(anchor), end = editor.domAtPos(head);
      editor.dom.ownerDocument.getSelection()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
    }
  }

  $effect(() => {
    autosaveMs;
    dirty;
    if (dirty && !waitingForPermission) scheduleAutosave();
    else if (!dirty) clearAutosave();
  });

  onMount(() => {
    active = true;
    lastSaveAt = Date.now();
    let pageResize: ResizeObserver | undefined;
    window.addEventListener('keydown', shortcuts, true);
    const virtualKey = (event: Event) => {
      if (!view || inlineDrawing) return;
      const { key, modifier } = (event as CustomEvent<{ key: string; modifier?: string }>).detail;
      const commands: Record<string, (view: EditorView) => boolean> = { backspace: deleteCharBackward, delete: deleteCharForward,
        arrowleft: cursorCharLeft, arrowright: cursorCharRight, arrowup: cursorLineUp, arrowdown: cursorLineDown };
      if (modifier) {
        if (key.toLowerCase() === 'a') selectAll(view);
        if (key.toLowerCase() === 'z') undo(view);
        if (key.toLowerCase() === 'y') redo(view);
        if (key.toLowerCase() === 's') void save(false, true);
      } else if (key === 'escape') focusTools(view);
      else if (commands[key]) commands[key](view);
      else if (key.length === 1 || key === 'enter' || key === 'tab') view.dispatch(view.state.replaceSelection(key === 'enter' ? '\n' : key === 'tab' ? '  ' : key));
    };
    container.addEventListener('notework-key', virtualKey);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (revision !== savedRevision || (githubPublishing && !queuePersisted)) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    void (async () => {
      try {
        const resource = await workspace.handle(node.id);
        if (resource.kind !== 'file') return;
        handle = resource;
        const file = await handle.getFile();
        if (!active) return;
        if (handle instanceof GitHubFile) releaseGitHubFile = handle.repository.retainFile(handle.path, file);
        readOnly = handle.readOnly;
        const detected = await inspectTextFile(file, workspace.format(node.id));
        if (!detected) throw new Error('this resource is not decodable text.');
        format = detected;
        if (handle instanceof GitHubFile) {
          const draft = handle.repository.draft(handle.path);
          githubBasedOn = await gitBlobSha(file);
          githubBase = draft ? draft.base : githubBasedOn;
          githubPending = !!draft;
        }
        let doc = Text.empty;
        let pendingCR = '';
        for await (const part of decodedChunks(file, format)) {
          if (!active) return;
          let chunk = pendingCR + part;
          pendingCR = chunk.endsWith('\r') ? '\r' : '';
          if (pendingCR) chunk = chunk.slice(0, -1);
          doc = doc.append(Text.of(chunk.replace(/\r\n?/g, '\n').split('\n')));
          loadedBytes += part.length;
        }
        if (pendingCR) doc = doc.append(Text.of(['', '']));
        if (!active) return;
        if (!githubPending) { savedTokens = wikiTokens(doc); savedPages = svgPageNames(doc); }
        if (!active) return;
        const completeCommand = commandCompletion(workspace, node, catalog);
        view = new EditorView({
          parent: container,
          state: EditorState.create({ doc, extensions: [
            Prec.highest(EditorView.domEventHandlers({
              keydown: escapeToTools,
              mousedown: (event) => { if (event.button === 0 && !inlineDrawing) usingTools = false; },
              focus: (_event, editor) => {
                // Find can return focus to the content when its panel closes.
                // Keep tool mode until the user explicitly resumes editing.
                if (usingTools && !inlineDrawing) queueMicrotask(() => {
                  if (active && usingTools && editor.hasFocus) toolbar?.focus({ preventScroll: true });
                });
              }
            })),
            autocompletion({ override: [(context) => completeCommand(context) ?? completeWiki(context)],
              activateOnCompletion: opensCommandArguments, activateOnTypingDelay: 60, interactionDelay: 0, defaultKeymap: false }),
            Prec.highest(keymap.of([...completionKeymap, { key: 'Tab', run: acceptCompletion }].map((binding) => ({
              ...binding,
              run: (editor) => {
                if (binding.key === 'Escape' && vimMode) {
                  // Dismiss completion without swallowing Vim's return to Normal mode.
                  binding.run?.(editor);
                  return false;
                }
                return completionStatus(editor.state) === 'active' && (binding.run?.(editor) ?? false);
              }
            })))),
            vimMode ? vim() : [],
            vimMode && vimNavigatePhysical ? vimPhysicalNavigation() : [],
            vimMode ? Prec.highest(EditorView.domEventHandlers({ keydown: putFromClipboard })) : [],
            indentFolding, wikiDisplay(leaveEditor), symbolDisplay(), functionDisplay(), pageWidgets.field, prettyDisplay(prettyFontSize, prettyMargin), typstColors,
            isMarkdownName(node.name) ? markdownDisplay() : [blockDisplay(), styleDisplay()],
            pageReferences({ workspace, source: node, wrapLines, prettyFontSize, prettyMargin, catalog, ancestors: [node.id], context: pageContext,
              onOpen: (id, location) => { void followPage(id, location); } }), textLock.of([]),
            readOnly ? [EditorState.readOnly.of(true), EditorState.changeFilter.of(() => false)] : [],
            wrapLines ? EditorView.lineWrapping : [],
            showLineNumbers ? lineNumbers() : [], showLineIndex ? lineIndex : [], drawSelection(), highlightActiveLine(), history(),
            bracketMatching(), closeBrackets(), highlightSelectionMatches(),
            indentUnit.of('  '), EditorState.tabSize.of(2),
            EditorView.contentAttributes.of({ 'aria-label': `edit ${node.name}`, spellcheck: 'false' }),
            keymap.of([
              indentWithTab, ...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap,
              // In Vim mode Ctrl+F is Vim's page down. Mod-F is Ctrl+F off macOS, so drop it there;
              // the toolbar's find button still opens search.
              ...(vimMode ? searchKeymap.filter((binding) => binding.key !== 'Mod-f') : searchKeymap)
            ]),
            EditorView.updateListener.of((update) => {
              if (isTypst && (update.docChanged || update.selectionSet)) scheduleTypstRender();
              if (!update.docChanged) return;
              queueMicrotask(refreshDrawingPreviews);
              // The tab where the person typed saves; here the text only follows it.
              if (update.transactions.some((transaction) => transaction.annotation(remoteChange))) return;
              revision++; dirty = true; waitingForPermission = false;
              textLink?.changed(update.changes, update.startState.doc.length);
            }),
            EditorView.theme({
              '&': { color: 'var(--primary)', backgroundColor: 'var(--background)', fontSize: 'clamp(12px, calc(var(--min-box) * .4), 28px)' },
              '.cm-content': { fontFamily: 'var(--notework-editor-font, var(--font-mono))', fontFeatureSettings: 'var(--notework-editor-features)', caretColor: 'var(--primary)', padding: '10px 0' },
              '.cm-scroller': { fontFamily: 'var(--notework-editor-font, var(--font-mono))', fontFeatureSettings: 'var(--notework-editor-features)', lineHeight: '1.6', overflow: 'auto', minHeight: '320px' },
              '.cm-gutters': { backgroundColor: 'var(--background)', color: 'var(--tertiary)', borderColor: 'var(--tertiary)' },
              '.cm-activeLine': { backgroundColor: 'rgba(128,128,128,.08)' },
              // Mix the selection from the theme colours so text stays readable in dark mode;
              // CodeMirror's base theme otherwise paints its light-theme lavender with a more specific selector.
              '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--primary) 30%, var(--background)) !important' },
              '.cm-cursor': { borderLeftColor: 'var(--primary)' }
            })
          ] })
        });
        if (isTypst) {
          const extension = await activateExtensionFor(node.name);
          if (extension) { typstRuntime = extension.runtime; releaseExtension = extension.release; }
        }
        const scroll = container.closest<HTMLElement>('.editor-scroll')!;
        const measurePage = () => {
          if (!view) return;
          const gutter = view.dom.querySelector<HTMLElement>('.cm-gutters');
          const width = Math.max(1, view.scrollDOM.clientWidth - (gutter?.offsetWidth ?? 0));
          view.dom.style.setProperty('--drawing-page-width', `${width}px`);
          const content = (view.contentDOM.querySelector('.cm-line') ?? view.contentDOM).getBoundingClientRect();
          const bounds = scroll.getBoundingClientRect();
          // Use existing space only; never reserve room or cover line numbers.
          view.dom.style.setProperty('--line-left-width', `${Math.max(0, content.left - bounds.left - (gutter?.offsetWidth ?? 0))}px`);
          view.dom.style.setProperty('--line-right-width', `${Math.max(0, bounds.left + scroll.clientWidth - content.right)}px`);
        };
        pageResize = new ResizeObserver(measurePage);
        pageResize.observe(view.scrollDOM);
        pageResize.observe(scroll);
        const gutter = view.dom.querySelector('.cm-gutters');
        if (gutter) pageResize.observe(gutter);
        measurePage();
        textLink = textSync(node.id, () => view, (size, modified, hash) => {
          // Another tab saved this file: take its size and time, and its save if it holds this text.
          format = { ...format, size, modified };
          workspace.setFormat(node.id, format);
          if (view && textHash(view.state.doc) === hash) { savedRevision = revision; dirty = false; }
        });
        if (vimMode) {
          vimSaves.set(view, () => { void save(false, true); });
          vimLinks.set(view, (token) => leaveEditor(token));
        }
        loading = false;
        refreshDrawingPreviews();
        view.focus();
        if (initialLocation?.kind === 'text') {
          let position = Math.max(0, Math.min(doc.length, initialLocation.position));
          const removed = initialLocation.removePage !== undefined && view.state.field(pageWidgets.field).pages
            .find((page) => page.to === position && page.name === initialLocation.removePage);
          if (removed) {
            const { from, to } = removed;
            newDrawings.delete(removed.name); previews.delete(removed.name); catalogRequest = undefined;
            view.dispatch({ changes: { from, to: to < view.state.doc.length ? to + 1 : to, insert: '' } });
            position = from;
          }
          view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'center', x: 'nearest' }) });
          if (removed) scheduleAutosave();
        } else if (initialLocation?.kind === 'inline-drawing') {
          const page = view.state.field(pageWidgets.field).pages.find((page) => page.from === initialLocation.from);
          if (page) await openDrawing(page, initialLocation.point);
        }
      } catch (cause) {
        if (!active) return;
        loading = false; error = cause;
        if (isMissing(cause)) onMissing();
      }
    })();
    return () => {
      active = false;
      clearAutosave();
      if (typstTimer) clearTimeout(typstTimer);
      releaseExtension?.();
      pageResize?.disconnect();
      catalogController.abort();
      releaseGitHubFile?.();
      window.removeEventListener('keydown', shortcuts, true);
      container.removeEventListener('notework-key', virtualKey);
      window.removeEventListener('beforeunload', beforeUnload);
      if (view) {
        vimSaves.delete(view);
        vimLinks.delete(view);
        textLink?.close();
        view.destroy();
      }
    };
  });
</script>

<div class="document-editor">
  <div class="editor-toolbar-slot">
    {#if !inlineDrawing}
    <div class="editor-controls" role="group" aria-label="editor toolbar" tabindex="-1" bind:this={toolbar}
      use:preserveContentFocus={() => !usingTools && !!view?.hasFocus}>
      <Control persistent onclick={requestExit} disabled={saving || githubPublishing}>exit</Control>
      <Control persistent onclick={() => windowPanes.manage(paneTab ?? HOST_TAB)} aria-label="window management"><Icon name="window-split" /></Control>
      {#if onVisualEditor}<Control onclick={() => { void saveForNavigation().then((saved) => { if (saved) onVisualEditor?.(); }); }} disabled={saving || githubPublishing}>visual editor</Control>{/if}
      <Control aria-keyshortcuts={vimMode ? undefined : 'Control+F'} onclick={find} disabled={loading || githubPublishing}><span class="visually-hidden">find and replace</span><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m14.5 14.5 5 5" /></svg>{#if !vimMode}<span class="shortcut-hint" aria-hidden="true">Ctrl+F</span>{/if}</Control>
      <Control onclick={() => { choseDrawingFormat = false; rasterFormat = undefined; choosingDrawing = true; formatDialog.showModal(); }} disabled={loading || !!readOnly || saving || githubPublishing}>draw…<span class="shortcut-hint" aria-hidden="true">Command+B · SVG</span></Control>
      <Control onclick={() => imagePicker.click()} disabled={loading || !!readOnly || saving || githubPublishing}>insert image</Control>
      <Control onclick={() => { if (view) foldLine(view); }} disabled={loading || githubPublishing}>fold</Control>
      <Control onclick={() => openExport()} disabled={loading || githubPublishing}>export</Control>
      {#if isTypst && typstRuntime}
        <ChoiceMenu label="render" value={typstMode} choices={['source', 'preview', 'mixed', 'split'].map((id) => ({ id, label: id }))} onchange={chooseTypstMode} />
      {/if}
    </div>
    {/if}
    {#if inlineDrawing}
      <div class="inline-drawing-controller">
        {#if inlineDrawing.resource?.visual}
          <VisualDocumentEditor initialPoint={initialDrawingPoint} bind:this={drawingEditor} bind:usingTools resource={inlineDrawing.resource} {stylusOnly} {autosaveMs} {pdfMargins}
            surfaceTarget={rasterHost} onExit={closeInlineDrawing} onDelete={deleteInlineDrawing}
            onSaved={(resource) => { if (inlineDrawing) {
              inlineDrawing.resource = resource; previews.set(inlineDrawing.page.name, Promise.resolve(resource));
              view?.dispatch({ effects: pageWidgets.setPreview.of({ name: inlineDrawing.page.name, strokes: [], image: resource.preview && resource.image ? { src: resource.preview, height: resource.image.height / resource.image.width * 1024 } : undefined }) });
            } }} />
        {:else if inlineDrawing.resource?.image}
          <ImageEditor initialPoint={initialDrawingPoint} bind:this={drawingEditor} bind:usingTools resource={inlineDrawing.resource} {node} {stylusOnly} {autosaveMs} {pdfMargins}
            surfaceTarget={rasterHost} onExit={closeInlineDrawing} onDelete={deleteInlineDrawing}
            onSaved={(resource) => { if (inlineDrawing) {
              inlineDrawing.resource = resource; previews.set(inlineDrawing.page.name, Promise.resolve(resource));
              view?.dispatch({ effects: pageWidgets.setPreview.of({ name: inlineDrawing.page.name, strokes: [], image: resource.preview && resource.image ? { src: resource.preview, height: resource.image.height / resource.image.width * 1024 } : undefined }) });
            } }} />
        {:else}
        <DrawingEditor initialPoint={initialDrawingPoint} bind:this={drawingEditor} bind:usingTools {stylusOnly} {autosaveMs} name={inlineDrawing.page.name} initial={inlineDrawing.resource?.strokes ?? []}
          initialDraft={hasDrawingDraft(inlineDrawing.resource)} surfaceTarget={rasterHost}
          onExport={(strokes) => openExport(strokes)} onSave={saveInlineDrawing} onExit={closeInlineDrawing} onDelete={deleteInlineDrawing}
          onCommit={(inlineDrawing.resource?.storage ?? node.storage) === 'github' ? commitInlineDrawing : undefined} />
        {/if}
      </div>
    {/if}
  </div>
  <div class="editor-scroll">
    <EditorTitle name={inlineDrawing?.page.name ?? node.name} onEdit={usingTools ? resumePageEditing : undefined} />
    <p class="muted" role="status" aria-live="polite" style:visibility={githubPublishing ? 'hidden' : undefined}>
      {#if loading}loading text…{loadedBytes ? ` ${Math.round(loadedBytes / 1024)} KB` : ''}
      {:else if saving}saving…
      {:else if readOnly}{readOnly}
      {:else if waitingForPermission}autosave is waiting for write permission; exit to save
      {:else if dirty}unsaved changes
      {:else if githubPending}draft saved in this browser · exit to sync to GitHub
      {:else if !error && node.storage === 'github'}saved on GitHub
      {:else if !error}saved {node.storage === 'browser' || node.storage === 'native' ? 'in native storage' : node.storage === 'gdrive' || node.storage === 'onedrive' ? `on ${storageLabel(node.storage)}` : 'on your computer'}{/if}
    </p>
    {#if error}<StorageNotice {error} />{/if}
    <div class="raster-inline-slot" hidden={!inlineDrawing} bind:this={rasterHost}></div>
    <div class="typst-workspace" class:typst-preview-mode={isTypst && typstMode === 'preview'} class:typst-mixed-mode={isTypst && typstMode === 'mixed'} class:typst-split-mode={isTypst && typstMode === 'split'}>
      <div class="editor-container" class:line-index-editor={showLineIndex} bind:this={container}></div>
      {#if isTypst && typstMode !== 'source'}
        <iframe class="typst-preview" title="Typst preview" sandbox="" srcdoc={typstPreview || '<p>preview is empty</p>'}></iframe>
      {/if}
    </div>
    {#if typstRendering}<p class="muted" role="status">rendering Typst…</p>{/if}
  </div>
</div>

<style>
  .typst-workspace { position: relative; min-height: 20rem; }
  .typst-preview { width: 100%; min-height: 70vh; border: 0; background: white; }
  .typst-preview-mode .editor-container { display: none; }
  .typst-split-mode { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--min-box); }
  .typst-mixed-mode .typst-preview { position: absolute; inset: 0; z-index: 0; }
  .typst-mixed-mode .editor-container { position: relative; z-index: 1; background: transparent; }
  :global(.typst-mixed-mode .cm-editor), :global(.typst-mixed-mode .cm-scroller) { background: transparent !important; }
  :global(.typst-mixed-hidden) { visibility: hidden; }
  :global(.typst-comment) { color: #708070; font-style: italic; }
  :global(.typst-string) { color: #a85d32; }
  :global(.typst-keyword) { color: #7651b8; font-weight: 650; }
  :global(.typst-heading) { color: #176f78; font-weight: 700; }
  :global(.typst-math) { color: #b44672; }
  @media (max-width: 800px) { .typst-split-mode { grid-template-columns: 1fr; } }
</style>



<input class="visually-hidden" bind:this={imagePicker} type="file" accept=".png,.jpg,.jpeg,.heic,.ora" aria-label="image file to insert"
  onchange={(event) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    const kind = imageFormat(file.name);
    if (kind) void insertDrawing(kind, file); else error = 'choose PNG, JPEG, HEIC, or ORA.';
  }} />
<dialog use:dialogShortcuts class="local-picker drawing-format" bind:this={formatDialog} aria-label="choose drawing format"
  onclose={() => { choosingDrawing = false; }}>
  <Menu label="choose drawing format" showTrigger={false} open={choosingDrawing} backLabel="cancel" onclose={() => {
    formatDialog.close();
    if (!choseDrawingFormat) void tick().then(() => {
      if (!active || inlineDrawing) return;
      usingTools = true;
      toolbar?.querySelector<HTMLButtonElement>('[aria-label="draw…"]')?.focus({ preventScroll: true });
    });
  }}>
    {#snippet children()}
  {#if rasterFormat}
    <CanvasSizeForm onCancel={() => rasterFormat = undefined} onCreate={(size) => { choseDrawingFormat = true; formatDialog.close(); void insertVisual(size); }} />
  {:else}
  <h2>choose drawing format</h2>
  <p class="muted">SVG stores vector strokes on an endless page. a visual document is a layered canvas (raster and vector layers, brushes) stored as a page folder.</p>
  <div class="editor-controls">
    <Control onclick={() => { choseDrawingFormat = true; formatDialog.close(); void insertDrawing('svg'); }}>SVG</Control>
    <Control onclick={() => { rasterFormat = 'visual'; }}>visual document</Control>
  </div>
  {/if}
    {/snippet}
  </Menu>
</dialog>

{#if exportSource}
  <ExportDialog source={exportSource} onClose={closeExport} />
{/if}
