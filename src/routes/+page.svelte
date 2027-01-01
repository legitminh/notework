<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Keyflow, Document, Icon, type IconName, TreeEditor, TREE_BUDGET, tree_parent, type TreeMove, type TreeNode, set_text_font, set_keypath_font, set_theme_id, min_box, state_viewport, lockstep_scrolling, key_presets, set_available_keys, keypath_visibility } from '@legitminh/keyflow';
  import { MovedResources, NavigationHistory } from '../lib/navigation-history';
  import FilePreview from '../lib/components/FilePreview.svelte';
  import type { PreviewLocation } from '../lib/preview-location';
  import type { Point } from '../lib/drawing';
  import AppKeyboard from '../lib/components/AppKeyboard.svelte';
  import GlobalSearch from '../lib/components/GlobalSearch.svelte';
  import SearchMenu, { type SearchMode } from '../lib/components/SearchMenu.svelte';
  import ContentSearchDialog from '../lib/components/ContentSearch.svelte';
  import TagSearch from '../lib/components/TagSearch.svelte';
  import { ContentSearch } from '../lib/content-search';
  import FileHistory from '../lib/components/FileHistory.svelte';
  import { driveHistory, githubHistory } from '../lib/file-history';
  import GitHubSyncProgress from '../lib/components/GitHubSyncProgress.svelte';
  import { DEFAULT_GITHUB_POLL_SECONDS, GITHUB_POLL_SECONDS_KEY, readGitHubPollSeconds } from '../lib/github/poll-preferences';
  import { BackgroundSync, setBackgroundSync } from '../lib/github/background.svelte';
  import { keyboardChoices, isKeyboardChoice, type KeyboardChoice } from '../lib/keyboard';
  import Control from '../lib/components/Control.svelte';
  import Menu from '../lib/components/Menu.svelte';
  import ChoiceMenu from '../lib/components/ChoiceMenu.svelte';
  import { dialogShortcuts, shortcutScope } from '../lib/shortcut-scope.svelte';
  import { brushSlotSettings, setBrushSlotCount, MAX_BRUSH_SLOTS, DEFAULT_BRUSH_SLOTS } from '../lib/brush-slots.svelte';
  import Action from '../lib/components/Action.svelte';
  import WindowStage from '../lib/components/WindowStage.svelte';
  import { paneTab, windowPanes } from '../lib/window-panes.svelte';
  import { HOST_TAB, type Route } from '../lib/window-layout';
  import CreateAsset from '../lib/components/CreateAsset.svelte';
  import GitHubSettings from '../lib/components/GitHubSettings.svelte';
  import CloudSettings from '../lib/components/CloudSettings.svelte';
  import { CloudDirectory, CloudDrive, CloudFile } from '../lib/cloud/drive';
  import { clearDrive } from '../lib/cloud/storage';
  import { claimCloudRedirect } from '../lib/cloud/auth';
  import { cloudUri, isCloudStorage, providerStorage, type CloudConnection, type CloudProvider } from '../lib/cloud/providers';
  import GitHubConflictDialog from '../lib/components/GitHubConflictDialog.svelte';
  import GitHubReconnectDialog from '../lib/components/GitHubReconnectDialog.svelte';
  import StorageNotice from '../lib/components/StorageNotice.svelte';
  import { submitOnEnter } from '../lib/form-shortcuts';
  import { defaultPdfMargins, readPdfMargins, pdfMarginSides, PDF_MARGINS_KEY, type PdfMarginSide } from '../lib/export-preferences';
  import { AUTOSAVE_SECONDS_KEY, DEFAULT_AUTOSAVE_SECONDS, MIN_AUTOSAVE_SECONDS, normalizeAutosaveSeconds, readAutosaveSeconds } from '../lib/autosave-preferences';
  import { createAsset } from '../lib/create-asset';
  import type { AssetType } from '../lib/asset-types';
  import MediaViewer from '../lib/components/MediaViewer.svelte';
  import TextEditor from '../lib/components/TextEditor.svelte';
  import StandaloneDrawing from '../lib/components/StandaloneDrawing.svelte';
  import { isVisualName } from '../lib/visual-documents';
  import { lockEditorViewport } from '../lib/editor-viewport';
  import { renameResource } from '../lib/rename-resource';
  import { findMainFile } from '../lib/notework-files';
  import NtwConversion from '../lib/components/NtwConversion.svelte';
  import { stripFilenameEditingArtifacts } from '../lib/filenames';
  import { relocateResource } from '../lib/relocate-resource';
  import LocalPicker from '../lib/components/LocalPicker.svelte';
  import NativeFolderBrowser from '../lib/components/NativeFolderBrowser.svelte';
  import { isNativeApp, focusApp, nativeUpdateInstalled, restartNativeUpdate, onNativeDrop, type NativeDrop, takeNativeOpens, allowNativeOpen, onNativeNewTab, releaseNativeOpen, onNativeOpen, nativeHandle, nativeParent, type NativeOpen } from '../lib/native-fs';
  import { droppedItem, importItems, pickedItems, type ImportItem } from '../lib/import-files';
  import { Workspace, ROOT, nodeId, parentId, storageLabel, appOwned, type StateNode, type Storage } from '../lib/workspace';
  import { GitHubDirectory, GitHubRepository, type GitHubConflict, type ResolveGitHubConflict } from '../lib/github/repository';
  import { GitHubApiError, type GitHubConnection } from '../lib/github/api';
  import { setGitHubRecovery } from '../lib/github/recovery';
  import { clearRepository } from '../lib/github/storage';
  import { finishRedirectLogin } from '../lib/github/app';
  import { loadWorkspace, saveWorkspace, saveWorkspaceChanges } from '../lib/persistence';
  import { addIntroduction, introductionAdded, INTRODUCTION } from '../lib/introduction';
  import { supportsBrowserDocuments, storageInfo, storageError } from '../lib/browser-documents';
  import { canDeleteResource, deleteResource } from '../lib/delete-resource';
  import { HiddenResource } from '../lib/text-resource';
  import { supportsFilesystem, explainError, isMissing, type LocalSelection, type LocalFile } from '../lib/filesystem';
  import { FontLibrary, FONT_FILE_TYPES } from '../lib/fonts.svelte';
  import AgentSettings from '../lib/components/AgentSettings.svelte';
  import DateTimeSettings from '../lib/components/DateTimeSettings.svelte';
  import { DATE_TIME_KEY, dateTime } from '../lib/datetime.svelte';
  import ExtensionSettings from '../lib/components/ExtensionSettings.svelte';
  import ModelConnections from '../lib/components/ModelConnections.svelte';
  import AssistantDialog from '../lib/components/AssistantDialog.svelte';
  import { startAgentGateway, type AgentApproval } from '../lib/agent-gateway';
  import { forgetAgentAccess } from '../lib/agent-settings';
  import { diary, forgetDiaryFolder } from '../lib/diary-config.svelte';
  import ToolHelp from '../lib/components/ToolHelp.svelte';
  import GuideBanner from '../lib/components/GuideBanner.svelte';
  import { toolHelp } from '../lib/tool-help';
  import { guideSteps, type GuidePlace } from '../lib/guide';

  let workspace = $state.raw(new Workspace());
  let current = $state.raw<StateNode | null>(null);
  const navigationHistory = new NavigationHistory(ROOT);
  const editorHistory = new NavigationHistory();
  const movedResources = new MovedResources();
  /** Keep back and forward on resources that were renamed or moved. */
  function followMove(remap: (id: string) => string) {
    navigationHistory.remap(remap); editorHistory.remap(remap); movedResources.moved(remap);
  }
  /** Take deleted or disconnected resources out of back and forward. */
  function forgetVisits(matches: (id: string) => boolean, destination = ROOT) {
    navigationHistory.forget(matches); editorHistory.forget(matches); movedResources.deleted(matches, destination);
  }
  const isWithin = (id: string, ancestor: string) => {
    if (id === ROOT) return false;
    const parts = JSON.parse(id) as string[];
    return (JSON.parse(ancestor) as string[]).every((part, index) => parts[index] === part);
  };
  let traversingHistory = false;
  let historyQueue = Promise.resolve();
  let pendingNavigation: Promise<void> | undefined;
  let edges = $state.raw<StateNode[]>([]);
  let children = $state.raw<StateNode[]>([]);
  /** Main file of each listed document folder (a visual document's `.visual` or a page folder's `.main`). */
  let mainFiles = $state.raw(new Map<string, StateNode>());
  let rootIds = $state.raw<string[]>([]);
  let permissions = $state<Record<string, PermissionState>>({});
  let panel = $state<'settings' | 'configure' | 'selection' | 'github' | 'cloud' | 'history' | null>(null);
  let cloudProvider = $state<CloudProvider>('google');
  let cloudError = $state.raw<unknown>();
  let loading = $state(true);
  let busy = $state(false);
  let picking = $state(false);
  let supported = $state(true);
  /** Whether native storage works here: the app folder on disk, or OPFS in the PWA. */
  let appStorage = $state(false);
  /** Where new resources at home go: native storage on disk in the app, OPFS in the PWA. */
  const homeStorage: Storage = isNativeApp() ? 'native' : 'browser';
  let capacity = $state<{ usage: number; quota: number; persistent: boolean }>();
  let storageStatus = $state('');
  let editing = $state(false);
  /** A visual document opened as its plaintext main file instead of the visual editor. */
  let rawTextId = $state<string>();
  $effect(() => { if (!editing) rawTextId = undefined; });
  let previewLocation = $state.raw<{ id: string; location: PreviewLocation }>();
  let creating = $state(false);
  let virtualKeyboard = $state(false);
  let keyboardChoice = $state<KeyboardChoice>('ascii');
  let shortcutAlphabet = $state('alphanumeric');
  let showLineNumbers = $state(true);
  let showLineIndex = $state(false);
  let globalSearch = $state(false);
  let heldModifier = $state(false);
  let activeEditor = $state<{ saveForNavigation: () => Promise<boolean>; resumeEditing?: () => void; focusToolbar?: () => void | Promise<void> }>();
  let wrapLines = $state(true);
  type ThemeChoice = 'dark' | 'light' | 'system';
  let themeChoice = $state<ThemeChoice>('system');
  let systemDark = $state(false);
  let githubPollSeconds = $state(DEFAULT_GITHUB_POLL_SECONDS);
  let githubPullRevision = $state(0);
  let checkingGitHub = false;
  let githubPausedUntil = 0;
  const githubPollFailures = new Map<string, { count: number; next: number }>();
  const cloudPolled = new Map<string, number>();
  $effect(() => {
    const timer = setInterval(() => { void checkGitHubUpdates(); }, Math.min(2_147_483_647, githubPollSeconds * 1000));
    return () => clearInterval(timer);
  });
  async function checkGitHubUpdates() {
    if (checkingGitHub || Date.now() < githubPausedUntil || loading || busy || picking || document.hidden || !navigator.onLine) return;
    checkingGitHub = true;
    let changed = false;
    try {
      for (const source of workspace.data.sources) {
        const repository = workspace.github(source.id);
        if (!repository || Date.now() < (githubPollFailures.get(source.id)?.next ?? 0)) continue;
        try {
          changed = await repository.exclusive(() => workspace.github(source.id) === repository ? repository.sync(true) : Promise.resolve(false)) || changed;
          githubPollFailures.delete(source.id);
          clearGitHubError(source.id);
        } catch (error) {
          if (workspace.github(source.id) !== repository) continue;
          const count = (githubPollFailures.get(source.id)?.count ?? 0) + 1;
          const required = error instanceof GitHubApiError ? error.retryAt : 0;
          githubPollFailures.set(source.id, { count, next: Math.max(required, Date.now() + Math.min(900_000, 60_000 * 2 ** Math.min(4, count - 1))) });
          recordGitHubError(error);
          if (required) { githubPausedUntil = required; break; }
        }
      }
      for (const source of workspace.data.sources) {
        const drive = workspace.cloud(source.id);
        // Drive and Graph quotas are per person: check at most every 30 seconds.
        if (!drive || Date.now() < Math.max(githubPollFailures.get(source.id)?.next ?? 0, (cloudPolled.get(source.id) ?? 0) + Math.max(30_000, githubPollSeconds * 1000))) continue;
        cloudPolled.set(source.id, Date.now());
        try {
          changed = await drive.sync() || changed;
          githubPollFailures.delete(source.id);
          if (cloudError) cloudError = undefined;
        } catch (error) {
          if (workspace.cloud(source.id) !== drive) continue;
          const count = (githubPollFailures.get(source.id)?.count ?? 0) + 1;
          githubPollFailures.set(source.id, { count, next: Date.now() + Math.min(900_000, 60_000 * 2 ** Math.min(4, count - 1)) });
          cloudError = error;
        }
      }
      if (changed) { githubPullRevision++; await refresh(); }
    } finally { checkingGitHub = false; }
  }
  function updateGitHubInterval(input: HTMLInputElement) {
    if (!input.checkValidity() || !Number.isFinite(input.valueAsNumber)) return;
    githubPollSeconds = input.valueAsNumber;
    try { localStorage.setItem(GITHUB_POLL_SECONDS_KEY, String(githubPollSeconds)); } catch { /* Applies in this tab. */ }
  }
  const themeChoices: ThemeChoice[] = ['dark', 'light', 'system'];
  function chooseTheme(choice: ThemeChoice) {
    themeChoice = choice;
    try { localStorage.setItem('notework:theme', choice); } catch { /* Still applies in this tab. */ }
  }
  $effect(() => {
    // Keyflow's original names describe ink; Notework labels the background.
    const dark = themeChoice === 'dark' || (themeChoice === 'system' && systemDark);
    set_theme_id(dark ? 1 : 0);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    document.documentElement.style.setProperty('--pretty-lightness', dark ? '75%' : '25%');
  });
  const fonts = new FontLibrary();
  let fontInput = $state<HTMLInputElement>();
  let fontMessage = $state('');
  // Font changes apply at once: the app font is Keyflow's text and keypath font,
  // the editor font drives text editors and previews.
  $effect(() => {
    const app = fonts.family(fonts.choices.app);
    void set_text_font(app).catch(() => {});
    void set_keypath_font(app).catch(() => {});
  });
  $effect(() => {
    const root = document.documentElement.style;
    root.setProperty('--notework-editor-font', fonts.stack(fonts.choices.editor));
    root.setProperty('--notework-editor-features', fonts.features(fonts.choices.editor));
  });
  async function uploadFonts(input: HTMLInputElement) {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (!files.length) return;
    fontMessage = 'adding fonts…';
    const { added, failed } = await fonts.upload(files);
    fontMessage = [
      added.length ? `added ${added.length} font${added.length === 1 ? '' : 's'}.` : '',
      failed.length ? `could not read ${failed.join(', ')} as a font.` : '',
    ].filter(Boolean).join(' ');
  }
  async function deleteFont(font: { id: string; name: string }) {
    try { await fonts.remove(font.id); fontMessage = `deleted ${font.name}.`; }
    catch (error) { fontMessage = `could not delete ${font.name}. ${error instanceof Error ? error.message : String(error)}`; }
  }
  let prettyFontSize = $state(true);
  let prettyMargin = $state(true);
  let vimMode = $state(false);
  let vimNavigatePhysical = $state(true);
  let stylusOnly = $state(false);
  let autosaveSeconds = $state(DEFAULT_AUTOSAVE_SECONDS);
  let pdfMargins = $state(defaultPdfMargins());
  let graphRevision = $state(0);
  let message = $state.raw<unknown>();
  let storageMessage = $state('');
  let updateInstalled = $state(false);
  let githubError = $state.raw<unknown>();
  let unavailableGitHub = $state.raw(new Set<string>());
  let githubReconnect = $state.raw<{ id: string; connection: GitHubConnection; close: (reconnected: boolean) => void }>();
  let githubConflict = $state.raw<{ conflict: GitHubConflict; choose: (value?: Blob | null) => void }>();
  const resolveGitHubConflict: ResolveGitHubConflict = (conflict) => new Promise((choose) => {
    githubConflict = { conflict, choose };
  });
  const sync = new BackgroundSync(() => workspace, resolveGitHubConflict, () => { void refresh(); });
  setBackgroundSync(sync);
  function finishGitHubConflict(value?: Blob | null) {
    const current = githubConflict;
    githubConflict = undefined;
    current?.choose(value);
  }
  let panelElement = $state<HTMLDivElement>();
  type SettingsSection = 'sources' | 'extensions' | 'appearance' | 'date-time' | 'time-zone' | 'time-format' | 'keyboard' | 'text-editor' | 'image-editor' | 'saving' | 'export' | 'models' | 'agents';
  const settingsSections: { id: SettingsSection; label: string; description: string; icon?: IconName;
    /** The category this screen belongs to; back returns there. */ parent?: SettingsSection }[] = [
    { id: 'sources', label: 'link resource', description: 'link a folder or file from this computer, a GitHub repository, Google Drive, or OneDrive, choose what home shows, and manage linked resources.' },
    { id: 'extensions', label: 'extensions', description: 'install and manage verified local support for additional file types.' },
    { id: 'appearance', label: 'appearance', description: 'color theme, type size, and fonts.' },
    { id: 'date-time', label: 'date/time', icon: 'clock', description: 'time zone and how dates and times are shown. the diary uses these.' },
    { id: 'time-zone', label: 'time zone', parent: 'date-time', description: 'which zone “now” and “today” are read in. times already logged stay as they were written.' },
    { id: 'time-format', label: 'time display format', parent: 'date-time', description: 'pick a preset, or build your own below it.' },
    { id: 'keyboard', label: 'keyboard', description: 'key labels, shortcut keys, and the virtual keyboard.' },
    { id: 'text-editor', label: 'text editor', description: 'font, line display, Vim mode, wrapping, and pretty display.' },
    { id: 'image-editor', label: 'image editor', description: 'drawing input and brush slots.' },
    { id: 'saving', label: 'saving and sync', description: 'autosave timing and GitHub and cloud drive update checks.' },
    { id: 'export', label: 'export', description: 'PDF export margins.' },
    { id: 'models', label: 'model connections', description: 'connect Ollama and OpenAI-compatible models for the built-in assistant.' },
    { id: 'agents', label: 'agent access', description: 'let agents such as Claude Code read and change your resources through a local MCP gateway, with what each may do and use set per profile.' },
  ];
  // App settings replace the home view as an in-page screen (no URL of its own), so
  // the page's native scroll stays the only scroll area.
  let settingsSection = $state<SettingsSection | null>(null);
  const settingsParent = $derived(settingsSections.find((section) => section.id === settingsSection)?.parent ?? null);
  const settingsBack = $derived(`back to ${settingsSections.find((section) => section.id === settingsParent)?.label ?? 'app settings'}`);
  let settingsElement = $state<HTMLDivElement>();
  let renameDialog: HTMLDialogElement;
  let convertDialog: HTMLDialogElement;
  let convertTarget = $state.raw<StateNode | null>(null);
  let convertError = $state.raw<unknown>();
  let renameForm: HTMLFormElement;
  let renameName = $state('');
  let renameError = $state.raw<unknown>();
  let renameTarget = $state.raw<StateNode | null>(null);
  /** Resources being relocated together: the configured one, or every multiselected item. */
  let relocateTargets = $state.raw<StateNode[]>([]);
  const relocateTarget = $derived(relocateTargets[0] ?? null);
  /** Where cancelling a relocation returns to. */
  let relocateOrigin = ROOT;
  let relocateDestination = $state.raw<StateNode | null>(null);
  let relocateDialog: HTMLDialogElement;
  /** The folder a link is being created from (null is home); undefined when not linking. */
  let linkOrigin = $state.raw<StateNode | null | undefined>(undefined);
  const linking = $derived(linkOrigin !== undefined);
  let assistantPick = $state<'scope' | null>(null);
  /** A folder chosen for a setting, such as the diary's folders; settings reopen afterwards. */
  let folderPick = $state<{ prompt: string; allowHome: boolean; resolve: (node: StateNode | null | undefined) => void } | null>(null);
  /** The mouse dropped the item where it goes, so there is no place to choose: the page stays as it is. */
  let relocateDropped = $state(false);
  /** Relocating, linking, and folder selection use nav mode instead of opening files. */
  const choosing = $derived(!!relocateTarget && !relocateDropped || linking || !!assistantPick || !!folderPick);
  /** Items chosen in multiselect; null when not multiselecting. */
  let selection = $state.raw<StateNode[] | null>(null);
  const selecting = $derived(selection !== null);
  const selectedIds = $derived(new Set(selection?.map((node) => node.id)));
  const itemCount = (count: number) => `${count} ${count === 1 ? 'item' : 'items'}`;
  let deleteDialog: HTMLDialogElement;
  let deleteManyDialog: HTMLDialogElement;
  let deleteTarget = $state.raw<StateNode | null>(null);
  let reconnectTarget = $state.raw<StateNode | null>(null);
  const resourceType = $derived(current?.kind === 'directory' ? 'folder' : 'file');
  let displayElement = $state<HTMLElement>();
  let navigationVersion = 0;
  let pendingHistory: string | undefined;
  /** Where the latest navigation is heading; set until it finishes or a newer one starts. */
  let navigationTarget: string | undefined;
  let refreshVersion = 0;
  const currentId = $derived(current?.id ?? ROOT);
  let contentSearch = $state(false);
  let tagSearch = $state(false);
  let contentIndex = $state.raw<ContentSearch>();
  let searchMenu = $state(false);
  let assistantOpen = $state(false);
  let assistantMounted = $state(false);
  let assistantScope = $state.raw<StateNode | null>(null);
  function openAssistant() { assistantMounted = true; assistantOpen = true; panel = null; state_viewport.viewport?.scrollTo({ top: 0 }); }
  function pickAssistantFolder(kind: 'scope') { assistantPick = kind; assistantOpen = false; panel = null; }

  // The diary extension's pane, loaded the first time it opens.
  let diaryOpen = $state(false);
  let diaryMounted = $state(false);
  function openDiary() { diaryMounted = true; diaryOpen = true; panel = null; state_viewport.viewport?.scrollTo({ top: 0 }); }
  async function closeDiary() {
    diaryOpen = false; await tick();
    document.querySelector<HTMLButtonElement>('nav [data-action="diary"] button')?.focus({ preventScroll: true });
  }
  $effect(() => { if (!diary.config.installed) { diaryOpen = false; diaryMounted = false; } });
  async function openDiarySetup() {
    const { diarySetup } = await import('../lib/diary/setup.svelte');
    await diarySetup.load(workspace, diary.config); diarySetup.open = true;
    if (current) await navigate(ROOT);
    await showSettings('extensions');
  }
  function pickFolder(prompt: string, allowHome: boolean) {
    folderPick?.resolve(undefined);
    return new Promise<StateNode | null | undefined>((resolve) => {
      folderPick = { prompt, allowHome, resolve };
      panel = null; settingsSection = null;
    });
  }
  async function finishFolderPick(node: StateNode | null | undefined) {
    const pick = folderPick;
    if (!pick || (node && node.kind !== 'directory')) return;
    folderPick = null; pick.resolve(node);
    if (current) await navigate(ROOT);
    await showSettings('extensions');
  }
  async function cancelAssistantPick() { assistantPick = null; assistantOpen = true; await tick(); state_viewport.viewport?.scrollTo({ top: 0 }); }
  function chooseAssistantFolder(node: StateNode | null) {
    if (!assistantPick || (node && node.kind !== 'directory')) return;
    assistantScope = node;
    assistantPick = null; assistantOpen = true;
    state_viewport.viewport?.scrollTo({ top: 0 });
  }
  function closeSearchMenu() {
    if (!searchMenu) return;
    searchMenu = false;
    // Native dialog closure precedes shortcut re-enabling. Restore the opener
    // once the parent frame's controls can receive focus again.
    void tick().then(() => document.querySelector<HTMLButtonElement>('nav [data-action="search"] button')?.focus({ preventScroll: true }));
  }
  let searchFrom = $state(ROOT);
  let searchLabel = $state('home');
  let searchEverywhere = $state(true);
  async function beginSearch(mode: SearchMode) {
    searchMenu = false;
    contentSearch = false; globalSearch = false; tagSearch = false;
    panel = null;
    // Unwind the menu frame before activating the search dialog's own frame.
    await tick();
    // A shortcut immediately after selecting a folder belongs to that destination.
    if (pendingNavigation) await pendingNavigation;
    searchEverywhere = mode.startsWith('all-');
    const folder = current?.kind === 'file' ? parentId(current) : currentId;
    searchFrom = searchEverywhere ? ROOT : folder;
    searchLabel = searchFrom === ROOT ? 'home' : current
      ? workspace.label(current.kind === 'directory' ? current : { ...current, path: current.path.slice(0, -1) }) : 'home';
    if (mode.endsWith('-text') || mode.endsWith('-tags')) {
      contentIndex ??= new ContentSearch();
      if (mode.endsWith('-tags')) tagSearch = true; else contentSearch = true;
    } else globalSearch = true;
  }
  const canCreateHere = $derived(current?.storage === 'github' || isCloudStorage(current?.storage) || (current?.storage === 'local' ? supported : appStorage));
  const source = $derived(workspace.data.sources.find((item) => item.id === current?.sourceId));
  const connectedSources = $derived.by(() => { graphRevision; return [...workspace.data.sources]; });
  const githubSources = $derived(connectedSources.filter((item) => item.storage === 'github'));
  /** Versions of the current file, when the storage it syncs with keeps them. */
  const fileHistory = $derived.by(() => {
    if (current?.kind !== 'file' || current.missing || unavailableGitHub.has(current.sourceId)) return undefined;
    const handle = workspace.cachedHandle(current.id);
    if (handle instanceof CloudFile) return driveHistory(handle);
    const repository = workspace.github(current.sourceId);
    return repository && githubHistory(repository, current.path.join('/'));
  });
  const githubRoot = $derived(current?.storage === 'github' && !current.path.length);
  const cloudSources = $derived(connectedSources.filter((item) => item.storage === providerStorage(cloudProvider)));
  const cloudRoot = $derived(isCloudStorage(current?.storage) && !current.path.length);
  const needsPermission = $derived(source?.storage === 'local' && permissions[source.id] !== 'granted');
  const canDeleteCurrent = $derived(!!current && (current.missing || canDeleteResource(workspace, current)));
  const directChildIds = $derived(new Set(current ? children.map((child) => child.id) : rootIds));
  // Physical children: folder contents, or at home only items Notework created in its own storage.
  // Everything else is a symbolic transition (links, and sources connected from the computer or GitHub).
  const isChild = (node: StateNode) => current
    ? directChildIds.has(node.id) : rootIds.includes(node.id) && appOwned(node.storage) && !node.path.length;
  const entryLabel = (node: StateNode) => (isChild(node) ? 'child: ' : '') + node.name + (node.kind === 'directory' ? '/' : '');
  setGitHubRecovery({
    available: (id) => githubSources.some((source) => source.id === id),
    label: (id) => {
      const connection = workspace.github(id)?.connection;
      return connection ? `${connection.owner}/${connection.repo}` : undefined;
    },
    reconnect: reconnectGitHub
  });

  function recordGitHubError(error: unknown) {
    githubError = error;
    if (error instanceof GitHubApiError && error.canReconnect && error.repositoryId)
      unavailableGitHub = new Set([...unavailableGitHub, error.repositoryId]);
  }

  onMount(() => {
    const appearance = matchMedia('(prefers-color-scheme: dark)');
    const followSystem = () => { systemDark = appearance.matches; };
    followSystem();
    appearance.addEventListener('change', followSystem);
    const updateReady = () => { void nativeUpdateInstalled().then((installed) => { updateInstalled = installed; }); };
    updateReady();
    document.addEventListener('notework-native-update', updateReady);
    try {
      const saved = localStorage.getItem('notework:theme');
      if (saved === 'dark' || saved === 'light' || saved === 'system') themeChoice = saved;
    } catch { /* Follow the system without preference storage. */ }
    try { wrapLines = localStorage.getItem('notework:wrap-lines') !== 'false'; }
    catch { /* Use the default when storage is unavailable. */ }
    try { prettyFontSize = localStorage.getItem('notework:pretty-font-size') !== 'false'; }
    catch { /* Use the default when storage is unavailable. */ }
    try { prettyMargin = localStorage.getItem('notework:pretty-margin') !== 'false'; }
    catch { /* Use the default when storage is unavailable. */ }
    try { vimMode = localStorage.getItem('notework:vim-mode') === 'true'; }
    catch { /* Use the default when storage is unavailable. */ }
    try { vimNavigatePhysical = localStorage.getItem('notework:vim-navigate-physical') !== 'false'; }
    catch { /* Physical Vim navigation is the default when storage is unavailable. */ }
    try { stylusOnly = localStorage.getItem('notework:stylus-only') === 'true'; }
    catch { /* Finger drawing remains available when storage is unavailable. */ }
    try {
      virtualKeyboard = localStorage.getItem('notework:virtual-keyboard') === 'true';
      const choice = localStorage.getItem('notework:keyboard-layout');
      if (isKeyboardChoice(choice)) keyboardChoice = choice;
      showLineNumbers = localStorage.getItem('notework:line-numbers') !== 'false';
      showLineIndex = localStorage.getItem('notework:line-index') === 'true';
      shortcutAlphabet = localStorage.getItem('notework:shortcut-alphabet') === 'letters' ? 'letters' : 'alphanumeric';
      set_available_keys(shortcutAlphabet === 'letters' ? key_presets.letters : key_presets.alphanumeric);
    } catch { /* Defaults work without preference storage. */ }
    void fonts.load();
    githubPollSeconds = readGitHubPollSeconds();
    autosaveSeconds = readAutosaveSeconds();
    pdfMargins = readPdfMargins();
    supported = supportsFilesystem();
    appStorage = isNativeApp() || supportsBrowserDocuments();
    if (appStorage) void updateStorage();
    void (async () => {
      // Returning from GitHub's login page: start finishing the login before the address loses its code.
      // GitHub's app install page also returns here (setup URL) after repositories are allowed.
      const githubInstalled = new URLSearchParams(location.search).has('setup_action');
      // A copy of another window (Cmd/Ctrl+T) starts on what that window showed.
      const startParams = new URLSearchParams(location.search);
      const startId = startParams.get('open'), startEditing = startParams.has('edit');
      // A Google Drive or OneDrive login returns the same way. It claims only a login this tab started.
      const cloudReturnProvider = sessionProvider();
      const cloudClaim = isNativeApp() ? undefined : claimCloudRedirect();
      const cloudReturn = cloudClaim?.then(() => ({ error: undefined as unknown }), (error: unknown) => ({ error }));
      const githubReturn = isNativeApp() || cloudClaim ? Promise.resolve({ account: undefined }) : finishRedirectLogin()
        .then((account) => ({ account, error: undefined as unknown }), (error: unknown) => ({ account: undefined, error }));
      try { workspace = new Workspace(await loadWorkspace()); }
      catch { storageMessage = 'browser storage is unavailable. connections and settings will last only for this tab.'; }
      const synced = await Promise.allSettled(workspace.data.sources.map((item) => workspace.github(item.id)?.sync()));
      const failed = synced.find((result) => result.status === 'rejected' && result.reason instanceof GitHubApiError && result.reason.canReconnect)
        ?? synced.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') recordGitHubError(failed.reason);
      // Cloud drives open from their saved listing; a first listing or new changes arrive in the background.
      void syncCloudDrives();
      await workspace.pruneMissing();
      // Every app starts with the introduction at home, once; app settings can restore it.
      const newApp = appStorage && !introductionAdded();
      if (newApp) {
        try { await addIntroduction(workspace); await saveWorkspace(workspace.data); }
        catch { /* Home stays as it is; the introduction can be restored from app settings. */ }
      }
      // A new app starts with the guide; an unfinished guide resumes where it was.
      try {
        const saved = localStorage.getItem(GUIDE_KEY);
        if (saved === null && newApp) goToGuideStep(0);
        else if (saved && /^\d+$/.test(saved) && Number(saved) < guideSteps.length) guideIndex = Number(saved);
      } catch { /* Start guide at home still runs it. */ }
      await Promise.all(workspace.data.sources.map(async (source) => {
        permissions[source.id] = source.storage !== 'local' ? 'granted' : await source.handle.queryPermission({ mode: 'read' }).catch(() => 'prompt' as const);
      }));
      await refresh();
      if (startId && startId !== ROOT) await navigate(startId, false);
      await goto(location.pathname, { state: { notework: currentId }, shallow: true, replace: true, reset: false });
      loading = false;
      if (startEditing && startId && current?.id === startId) await openFile();
      void takeOpens();
      // Show the repositories to link after a GitHub login, or why it failed.
      const returned = await githubReturn;
      if ('error' in returned && returned.error) githubError = returned.error;
      if (returned.account || githubInstalled || ('error' in returned && returned.error)) await showGitHubSettings();
      if (cloudReturn) {
        const { error } = await cloudReturn;
        cloudError = error;
        await showCloudSettings(cloudReturnProvider ?? 'google');
      }
      await sync.restore();
    })();
    // A slow refresh must finish before the next poll: each refresh cancels the one before it.
    let polling = false;
    const poll = () => {
      if (document.hidden || loading || picking || busy || polling) return;
      polling = true;
      void refresh().finally(() => { polling = false; });
    };
    const interval = setInterval(() => { if (!loading) sync.retry(); }, 30_000);
    const pruneInterval = setInterval(poll, 5000);
    const online = () => { sync.retry(); };
    window.addEventListener('online', online);
    // Another window added, removed, or set up the diary, or changed how times are shown.
    const diaryStorage = (event: StorageEvent) => { if (event.key === 'notework:extension:diary') diary.reload(); if (event.key === DATE_TIME_KEY) dateTime.reload(); };
    window.addEventListener('storage', diaryStorage);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || !choosing || busy || document.querySelector('dialog[open]')) return;
      // Keyflow owns Escape outside editable fields; keep cancellation available
      // while typing, where the library intentionally leaves keys untouched.
      if (!(event.target instanceof HTMLElement) || !event.target.closest('input, textarea, select, [contenteditable]')) return;
      event.preventDefault(); event.stopImmediatePropagation();
      void (relocateTarget ? cancelRelocate() : folderPick ? finishFolderPick(undefined) : assistantPick ? cancelAssistantPick() : cancelLink());
    };
    const modifierDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey) return;
      if (event.key === 'Meta' || event.key === 'Control') heldModifier = true;
      const searchKey = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && (searchKey === 'p' || ((searchKey === 'f' || searchKey === 's') && !editing))) {
        // Tag search: Cmd/Ctrl+S covers all files and Shift narrows it to the folder; editors keep Cmd/Ctrl+S for saving.
        const everywhereKey = searchKey === 's' ? !event.shiftKey : event.shiftKey;
        const mode: SearchMode = `${everywhereKey ? 'all' : 'folder'}-${searchKey === 'f' ? 'text' : searchKey === 's' ? 'tags' : 'files'}`;
        if (contentSearch || globalSearch || tagSearch) {
          event.preventDefault(); event.stopImmediatePropagation(); heldModifier = false;
          if (searchEverywhere === everywhereKey && (searchKey === 'f' ? contentSearch : searchKey === 's' ? tagSearch : globalSearch))
            document.querySelector<HTMLInputElement>('dialog[open] input[type=search]')?.focus();
          else if (!event.repeat && !busy) beginSearch(mode);
          return;
        }
        if (!loading && !busy && !creating && (!document.querySelector('dialog[open]') || searchMenu)) {
          event.preventDefault(); event.stopImmediatePropagation(); heldModifier = false;
          if (!event.repeat) beginSearch(mode);
        }
        return;
      }
      // Cmd/Ctrl+T opens a tab in this window showing the same place; Shift opens a new window at home.
      // In the macOS app both come from its Window menu, and the Windows and Linux app takes Shift itself.
      if ((/Mac|iPhone|iPad/.test(navigator.userAgent) ? event.metaKey : event.ctrlKey) && event.code === 'KeyT' && !(event.shiftKey && isNativeApp())) {
        event.preventDefault(); event.stopImmediatePropagation(); heldModifier = false;
        if (event.repeat) return;
        if (event.shiftKey) window.open(location.pathname, '_blank');
        else void openTab();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && ['[', ']'].includes(event.key) &&
          !document.querySelector('dialog[open]') && (!editing || document.activeElement?.closest('.editor-controls'))) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (!event.repeat) queueHistory(event.key === '[' ? -1 : 1);
        return;
      }
    };
    const modifierUp = (event: KeyboardEvent) => { if (event.key === 'Meta' || event.key === 'Control' || !(event.metaKey || event.ctrlKey)) heldModifier = false; };
    const resetModifier = () => { heldModifier = false; };
    window.addEventListener('keydown', modifierDown, true);
    window.addEventListener('keyup', modifierUp, true);
    window.addEventListener('blur', resetModifier);
    window.addEventListener('keydown', cancelOnEscape, true);
    return () => { appearance.removeEventListener('change', followSystem); document.removeEventListener('notework-native-update', updateReady); sync.stop(); contentIndex?.destroy(); clearInterval(pruneInterval); window.removeEventListener('online', online); window.removeEventListener('storage', diaryStorage); window.removeEventListener('keydown', modifierDown, true); window.removeEventListener('keyup', modifierUp, true); window.removeEventListener('blur', resetModifier); window.removeEventListener('keydown', cancelOnEscape, true); navigationVersion++; refreshVersion++; clearInterval(interval); window.removeEventListener('focus', poll); document.removeEventListener('visibilitychange', poll); };
  });

  $effect(() => {
    const routeId = page.state.notework ?? ROOT;
    if (loading) return;
    // Compare with where navigation is heading, not only what is shown: after a quick Back then
    // Forward, history can return to the shown page while Back's navigation is still loading.
    untrack(() => { if (!editing && routeId !== (navigationTarget ?? currentId) && routeId !== pendingHistory) void navigate(routeId, false); });
  });

  // Open editors keep their toolbar in view; only the editor area scrolls.
  $effect(() => {
    if (!editing || !current) return;
    state_viewport.viewport?.scrollTo({ top: 0 });
    return lockEditorViewport();
  });

  // Keep the product's native scrolling policy outside the Keyflow library.
  $effect(() => {
    if (lockstep_scrolling.enabled) lockstep_scrolling.set(false);
  });

  async function refresh(leavingEditor = false) {
    const version = ++refreshVersion;
    await workspace.pruneMissing();
    if (version !== refreshVersion) return;
    graphRevision = workspace.revision;
    if (current && !current.missing) {
      try {
        const live = await workspace.node(current.id);
        if (live.kind !== current.kind || live.drawing !== current.drawing) current = live;
      }
      catch (error) {
        if (version !== refreshVersion) return;
        if (isMissing(error)) { await unavailableCurrent(current.id, 'missing'); return; }
        if (error instanceof HiddenResource && (!editing || leavingEditor)) {
          await unavailableCurrent(current.id, 'unreadable'); return;
        }
      }
    }
    else if (current?.missing) {
      // A read can fail once. Show the resource again as soon as it can be read.
      const { id } = current;
      const live = await workspace.node(id).catch(() => undefined);
      if (version !== refreshVersion) return;
      if (live && current?.id === id) {
        current = live;
        if (typeof message === 'string' && message.startsWith('this resource is missing.')) message = '';
      }
    }
    const id = currentId;
    const reachable = await workspace.reachable(id);
    if (version !== refreshVersion || id !== currentId) return;
    const { direct, directError } = reachable;
    if (directError && current?.kind === 'directory') message = directError instanceof GitHubApiError ? directError : explainError(directError);
    edges = reachable.nodes;
    children = direct;
    rootIds = [...workspace.data.rootIds];
    void findMainFiles(current ? direct : reachable.nodes.filter((node) => rootIds.includes(node.id)), version);
    void loadDeeper(version);
    // Persist pruning so missing nodes/edges do not reappear after reload.
    try { await saveWorkspaceChanges(workspace.data); } catch { /* Explicit saves report storage failures. */ }
    if (reachable.errors.length && !(message instanceof GitHubApiError)) message = `${reachable.errors.length} connection(s) could not be read. Reconnect the source in app settings, or remove its shortcut. ${reachable.errors[0]}`;
  }

  async function persist() {
    try { await saveWorkspace(workspace.data); storageMessage = ''; }
    catch { storageMessage = 'changes work in this tab but could not be saved. allow browser storage to remember your connections.'; }
    await refresh();
  }

  function queueHistory(delta: number) {
    historyQueue = historyQueue.then(() => traverseHistory(delta)).catch((error) => { message = explainError(error); });
  }

  async function traverseHistory(delta: number) {
    while (pendingNavigation) await pendingNavigation;
    if (traversingHistory || busy || loading || creating || choosing) return;
    const history = editing ? editorHistory : navigationHistory;
    const target = history.target(delta);
    if (!target) return;
    traversingHistory = true;
    try {
      const wasEditing = editing;
      if (wasEditing && !await activeEditor?.saveForNavigation()) return;
      await navigate(target, true, false);
      if (currentId !== target) return;
      history.move(delta);
      if (wasEditing) {
        await tick();
        await activeEditor?.focusToolbar?.();
      }
    } finally { traversingHistory = false; }
  }

  async function navigate(id: string, updateHistory = true, recordVisit = true, openLocation?: PreviewLocation) {
    navigationTarget = id;
    const operation = performNavigate(id, updateHistory, recordVisit, openLocation);
    pendingNavigation = operation;
    try { await operation; }
    finally { if (pendingNavigation === operation) { pendingNavigation = undefined; navigationTarget = undefined; } }
  }

  /** Where a missing resource went when Notework renamed, moved or deleted it; otherwise the same id. */
  async function followMissing(id: string) {
    const seen = new Set<string>();
    let target = id;
    while (target !== ROOT && !seen.has(target)) {
      seen.add(target);
      try { await workspace.node(target); return target; }
      catch (error) { if (!isMissing(error)) return target; }
      target = movedResources.follow(target);
    }
    return target;
  }

  async function performNavigate(id: string, updateHistory: boolean, recordVisit: boolean, openLocation?: PreviewLocation) {
    previewLocation = undefined;
    const version = ++navigationVersion;
    refreshVersion++;
    try {
      if (version !== navigationVersion) return;
      panel = null; message = ''; edges = []; children = [];
      if (id !== ROOT && workspace.cachedHandle(id)?.kind !== 'file') {
        const [sourceId] = JSON.parse(id) as string[];
        const repository = workspace.github(sourceId);
        if (repository) {
          // Refresh the branch before listing a folder, even if the tab stayed open.
          try {
            await repository.sync();
            if (version === navigationVersion) clearGitHubError(repository.id);
          } catch (error) {
            if (version === navigationVersion) recordGitHubError(error);
          }
        }
      }
      if (version !== navigationVersion) return;
      const node = id === ROOT ? null : await workspace.node(id);
      if (version !== navigationVersion) return;
      if (updateHistory) {
        pendingHistory = id;
        try { await goto(location.pathname, { state: { notework: id }, shallow: true, reset: false }); }
        finally { if (pendingHistory === id) pendingHistory = undefined; }
      }
      if (version !== navigationVersion) return;
      previewLocation = openLocation ? { id, location: openLocation } : undefined;
      current = node; creating = false;
      if (recordVisit) (editing ? editorHistory : navigationHistory).visit(id);
      await refresh();
      if (version !== navigationVersion) return;
      await tick();
      state_viewport.viewport?.scrollTo({ top: 0 });
      displayElement?.focus({ preventScroll: true });
    } catch (error) {
      if (version !== navigationVersion) return;
      if (isMissing(error)) {
        const live = await followMissing(id);
        if (version !== navigationVersion) return;
        if (live !== id) {
          // Correct the browser's entry in place, unless this visit is about to add its own.
          navigationTarget = live;
          if (!updateHistory) await goto(location.pathname, { state: { notework: live }, shallow: true, replace: true, reset: false });
          return performNavigate(live, updateHistory, recordVisit, openLocation);
        }
        current = workspace.markMissing(id); message = 'this resource is missing. configure it to reconnect or delete it.'; await refresh();
      }
      else message = error instanceof GitHubApiError ? error : explainError(error);
    }
  }

  async function openFile(location?: PreviewLocation) {
    if (current?.kind !== 'file' || busy || choosing) return;
    const id = current.id;
    const repository = workspace.github(current.sourceId);
    if (repository) {
      busy = true;
      try { await repository.sync(); clearGitHubError(repository.id); }
      catch (error) {
        recordGitHubError(error);
        if (error instanceof GitHubApiError && error.canReconnect) return;
      }
      finally { busy = false; }
      await refresh();
    }
    if (needsPermission && source) await reconnect(source.id);
    if (current?.id !== id || needsPermission) return;
    panel = null;
    previewLocation = location ? { id, location } : undefined;
    editing = true;
    editorHistory.visit(id);
    state_viewport.viewport?.scrollTo({ top: 0 });
  }

  /** Open a layered image (ORA) as a new visual document beside it; the image stays as it is. */
  async function openAsVisual() {
    if (current?.kind !== 'file' || busy || choosing || !/\.ora$/i.test(current.name)) return;
    const image = current;
    busy = true; message = '';
    try {
      const file = await (await workspace.handle(image.id) as LocalFile).getFile();
      const parent = parentId(image) === ROOT ? null : await workspace.node(parentId(image));
      const { createVisualFromImage } = await import('../lib/visual-documents');
      const main = await createVisualFromImage(workspace, parent, file);
      permissions[main.sourceId] = 'granted';
      busy = false;
      await openNode(main);
      void updateStorage();
    } catch (error) { message = error; }
    finally { busy = false; }
  }

  // A document folder is treated as a file: its main file is `.main.ntw` or a `.visual` named after it.
  async function findMainFiles(nodes: StateNode[], version: number) {
    const found = new Map<string, StateNode>();
    await Promise.all(nodes.filter((node) => node.kind === 'directory').map(async (folder) => {
      // Look up only the candidate names: listing the folder would read every file in it.
      const main = await findMainFile(workspace, folder);
      if (main) found.set(folder.id, main);
    }));
    if (version === refreshVersion) mainFiles = found;
  }

  async function openNode(node: StateNode, location?: PreviewLocation) {
    if (node.kind !== 'file' || busy || choosing) return;
    await navigate(node.id);
    if (current?.id === node.id) await openFile(location);
  }

  /** A note's drawing opened in the regular editor: its exit returns to the note at the drawing. */
  let drawingReturn = $state.raw<{ drawingId: string; noteId: string; position: number; reference: string }>();
  $effect(() => { if (!editing || (drawingReturn && current?.id !== drawingReturn.drawingId)) drawingReturn = undefined; });

  async function openNoteDrawing(noteId: string, drawingId: string, reference: string, position: number, point?: Point) {
    await openLinkedFile(drawingId, point ? { kind: 'drawing', point } : undefined);
    drawingReturn = { drawingId, noteId, position, reference };
  }

  async function exitDrawing() {
    const back = drawingReturn;
    drawingReturn = undefined;
    if (!back || back.drawingId !== currentId) return exitEditor();
    try { await openLinkedFile(back.noteId, { kind: 'text', position: back.position }); }
    catch { await exitEditor(); }
  }

  async function deleteNoteDrawing() {
    const back = drawingReturn;
    if (!back || back.drawingId !== currentId || !current) return;
    const drawing = current;
    if (!confirm(`delete ${drawing.name} and its drawing file? other links to this file will stop working.`)) return;
    try {
      // A visual document owns its page folder (main file plus layer assets).
      const owner = isVisualName(drawing.name) && drawing.path.length > 1
        ? await workspace.node(parentId(drawing)).catch(() => drawing) : drawing;
      await workspace.handle(owner.id);
      await deleteResource(workspace, owner);
      workspace.forget(owner.id);
      forgetAgentAccess(owner.id); forgetDiaryFolder(owner.id);
      forgetVisits((id) => isWithin(id, owner.id), back.noteId);
      await saveWorkspace(workspace.data);
    } catch (error) { message = error; return; }
    drawingReturn = undefined;
    await openLinkedFile(back.noteId, { kind: 'text', position: back.position, removePage: back.reference });
  }

  async function openLinkedFile(id: string, location?: PreviewLocation) {
    await navigate(id, true, true, location);
    if (currentId !== id) throw message instanceof Error ? message : new Error(typeof message === 'string' && message || 'the linked file could not be opened.');
  }

  function askRename() {
    if (!current || busy || githubRoot || cloudRoot) return;
    renameTarget = current;
    renameName = current.name;
    renameError = '';
    renameDialog.showModal();
  }

  function askConvert() {
    if (!current?.googleDoc || busy) return;
    convertTarget = current; convertError = '';
    convertDialog.showModal();
  }
  /** Replace a Google Doc with a .ntw file of the same name, so links to it keep working. */
  async function convertCurrent() {
    const node = convertTarget;
    if (!node || busy || current?.id !== node.id) return;
    busy = true; convertError = '';
    refreshVersion++;
    try {
      const handle = await workspace.handle(node.id);
      if (!(handle instanceof CloudFile)) throw new Error('this file is no longer a Google Doc.');
      await handle.drive.convertDocument(handle.id);
      workspace.clearCaches(); workspace.revision++;
      current = await workspace.node(node.id);
      convertDialog.close();
      await refresh();
      message = `converted ${node.name}. the Google Doc is in your Google Drive trash.`;
    } catch (error) { convertError = error; }
    finally { busy = false; }
  }

  async function renameCurrent() {
    if (!current || !renameTarget || current.id !== renameTarget.id || busy) return;
    busy = true; renameError = '';
    refreshVersion++;
    try {
      const result = await renameResource(workspace, renameTarget, renameName);
      followMove(result.remap);
      if (relocateTargets.length) relocateTargets = await Promise.all(relocateTargets.map((node) => workspace.node(result.remap(node.id))));
      if (selection) selection = await liveSelection(selection, result.remap);
      if (linkOrigin) linkOrigin = await workspace.node(result.remap(linkOrigin.id));
      current = result.node;
      await goto(location.pathname, { state: { notework: current.id }, shallow: true, replace: true, reset: false });
      renameDialog.close();
      await refresh();
      message = result.warning;
    } catch (error) { renameError = error; }
    finally { busy = false; }
  }

  function startRelocate() {
    if (!current || busy || choosing || githubRoot || cloudRoot) return;
    relocateTargets = [current]; relocateOrigin = current.id;
    panel = null; message = '';
    state_viewport.viewport?.scrollTo({ top: 0 });
  }

  // ---- the nav outline: Keyflow's tree editor, the same pattern as layers and window tabs
  interface NavNode extends TreeNode { node?: StateNode; children?: NavNode[] }
  /** Filesystem children of folders below this one, loaded while the outline fits its budget. Directed links never open. */
  let deeper = $state.raw(new Map<string, StateNode[]>());
  /** The folder each deeper entry was listed in, to name it apart from entries with the same name elsewhere. */
  const deeperParent = $derived(new Map([...deeper].flatMap(([id, list]) => list.map((child) => [child.id, workspace.known.get(id)] as const))));
  async function loadDeeper(version: number) {
    const found = new Map<string, StateNode[]>();
    let shown = edges.length;
    // GitHub folders are listed over the network, so they open only when chosen.
    const opens = (node: StateNode) => node.kind === 'directory' && !node.missing && node.storage !== 'github';
    let level = edges.filter((node) => opens(node) && directChildIds.has(node.id));
    while (level.length && shown < TREE_BUDGET) {
      const lists = await Promise.all(level.map((node) => workspace.reachable(node.id).then((result) => result.direct, () => [] as StateNode[])));
      if (version !== refreshVersion) return;
      const count = lists.reduce((sum, list) => sum + list.length, 0);
      if (shown + count > TREE_BUDGET) break;
      level.forEach((node, index) => found.set(node.id, lists[index]));
      shown += count;
      level = lists.flat().filter(opens);
    }
    deeper = found;
  }
  const navNode = (node: StateNode, opens: boolean): NavNode => node.kind !== 'directory' ? { id: node.id, node }
    : opens && deeper.has(node.id) ? { id: node.id, node, children: deeper.get(node.id)!.map((child) => navNode(child, true)) }
    : { id: node.id, node, branch: true };
  /** Home down to the current place, each holding only the next one, then everything reachable from here. */
  const navTree = $derived.by((): NavNode => {
    const top: NavNode = { id: currentId, node: current ?? undefined, children: edges.map((node) => navNode(node, directChildIds.has(node.id))) };
    if (!current) return top;
    const above = [ROOT, ...current.path.map((_, index) => nodeId(current!.sourceId, current!.path.slice(0, index)))];
    return above.reduceRight<NavNode>((child, id) => ({ id, children: [child] }), top);
  });
  let navEditor = $state<{ relocate: (id: string, label?: string) => void }>();
  let navMoving = $state(false), navRelocating = $state<string>(), navRelocatingName = $state('');
  /** A folder, or home, that does not lie inside what is being moved. */
  function navCanEnter(id: string, target: string) {
    const moved = relocateTargets.length ? relocateTargets.map((node) => node.id) : [id];
    if (moved.some((node) => isWithin(target, node))) return false;
    if (target === ROOT || (current && target === parentId(current))) return true;
    const node = target === currentId ? current : workspace.known.get(target);
    return node?.kind === 'directory' && !node.missing;
  }
  /** The mouse drags what lies in a folder here; links and connected sources are not children, so they stay. */
  function navCanDrag(id: string) {
    if (selection || choosing || creating || relocateTarget) return false;
    const node = workspace.known.get(id);
    return !!node && !node.missing && (deeperParent.has(id) || isChild(node));
  }
  /** Moves go through relocation, which asks before crossing storage. */
  async function moveNav(id: string, move: TreeMove) {
    if (busy || move === 'up' || move === 'down') return;
    if (!relocateTargets.length) {
      const node = id === current?.id ? current : workspace.known.get(id);
      if (!node) return;
      // The tools move the current place; a row below it was dragged.
      relocateDropped = id !== currentId;
      relocateTargets = [node]; relocateOrigin = node.id;
    }
    const target = move === 'out' ? tree_parent(navTree, tree_parent(navTree, id)?.id ?? ROOT)?.id : move.into;
    if (!target) return;
    try { chooseLocation(target === ROOT ? null : target === currentId ? current : await workspace.node(target)); }
    catch (error) { endDrop(); message = error; }
  }
  /** A drop that was refused or declined leaves nothing being relocated. */
  function endDrop() {
    if (!relocateDropped) return;
    relocateTargets = []; relocateDestination = null; relocateDropped = false;
  }
  // The tree editor's relocate and Notework's relocation are one state: either side starting or ending it ends both.
  let seenRelocating: string | undefined, seenTarget: string | undefined;
  $effect(() => {
    const relocating = navRelocating, target = relocateTarget?.id;
    untrack(() => {
      if (relocating !== seenRelocating) {
        if (relocating && !target) startRelocate();
        else if (!relocating && target && !busy && !relocateDialog?.open) void cancelRelocate();
      } else if (target !== seenTarget) {
        if (target && !relocating && !relocateDropped) navEditor?.relocate(target, relocateTargets.length === 1 ? relocateTarget!.name : itemCount(relocateTargets.length));
        else if (!target && relocating) navRelocating = undefined;
      }
      seenRelocating = navRelocating; seenTarget = relocateTarget?.id;
    });
  });

  async function cancelRelocate() {
    if (!relocateTarget || busy) return;
    relocateTargets = []; creating = false;
    await navigate(relocateOrigin);
  }

  const crossesStorage = (node: StateNode, destination: StateNode | null) => node.storage !== (destination?.storage ?? homeStorage) ||
    (node.storage === 'github' && node.sourceId !== destination?.sourceId);

  function chooseLocation(destination: StateNode | null) {
    if (!relocateTarget || busy || (destination && destination.kind !== 'directory')) return;
    relocateDestination = destination;
    if (relocateTargets.some((node) => crossesStorage(node, destination))) relocateDialog.showModal();
    else void finishRelocate();
  }

  async function finishRelocate() {
    if (!relocateTarget || busy) return;
    busy = true; message = ''; refreshVersion++;
    const targets = relocateTargets;
    const destination = relocateDestination;
    if (targets.length === 1 && !selecting) {
      try {
        const result = await relocateResource(workspace, targets[0], destination);
        followMove(result.remap);
        relocateDialog.close();
        relocateTargets = []; relocateDestination = null;
        permissions[result.node.sourceId] = 'granted';
        // A dropped item leaves the person where they are.
        if (relocateDropped) { relocateDropped = false; await refresh(); }
        else await navigate(result.node.id);
        message = result.warning;
        void updateStorage();
      } catch (error) {
        relocateDialog.close();
        endDrop();
        message = error;
      } finally { busy = false; }
      return;
    }
    // Multiselect: move each item in turn and report the first failure with what already moved.
    const warnings: string[] = [];
    let moved = 0;
    let failure: unknown;
    try {
      for (const node of targets) {
        try {
          const result = await relocateResource(workspace, node, destination);
          followMove(result.remap);
          permissions[result.node.sourceId] = 'granted';
          if (result.warning) warnings.push(result.warning);
          moved++;
        } catch (error) { failure = error; break; }
      }
    } finally {
      relocateDialog.close();
      relocateTargets = []; relocateDestination = null;
      busy = false;
    }
    if (!failure) selection = null;
    else selection = await liveSelection(selection ?? []);
    await persist();
    await navigate(destination?.id ?? ROOT);
    void updateStorage();
    const where = destination ? `${destination.name}/` : 'home';
    message = failure
      ? `moved ${itemCount(moved)} into ${where}, then stopped: ${failure instanceof Error ? failure.message : String(failure)}`
      : [`moved ${itemCount(moved)} into ${where}.`, ...warnings].join(' ');
  }

  /** Drop selected items whose ancestor is also selected: moving or deleting the ancestor already covers them. */
  function outermost(nodes: StateNode[]) {
    const within = (node: StateNode, ancestor: StateNode) => ancestor.kind === 'directory' && ancestor.sourceId === node.sourceId &&
      ancestor.path.length < node.path.length && ancestor.path.every((part, index) => node.path[index] === part);
    return nodes.filter((node) => !nodes.some((other) => other !== node && within(node, other)));
  }

  /** Reload selected nodes, following renames and dropping any that no longer exist. */
  async function liveSelection(nodes: StateNode[], remap: (id: string) => string = (id) => id) {
    const live = await Promise.all(nodes.map((node) => workspace.node(remap(node.id)).catch(() => undefined)));
    return live.filter((node): node is StateNode => !!node);
  }

  async function startMultiselect() {
    if (current?.kind !== 'directory' || busy || choosing) return;
    selection = []; panel = null; message = '';
    await tick();
    state_viewport.viewport?.scrollTo({ top: 0 });
  }

  function endMultiselect() {
    if (busy || choosing) return;
    selection = null; panel = null;
  }

  function toggleSelected(node: StateNode) {
    if (!selection || busy) return;
    selection = selectedIds.has(node.id) ? selection.filter((item) => item.id !== node.id) : [...selection, node];
  }

  const canDeleteSelection = $derived(!!selection?.length && selection.every((node) => canDeleteResource(workspace, node)));
  const canRelocateSelection = $derived(!!selection?.length && selection.every((node) => !((node.storage === 'github' || isCloudStorage(node.storage)) && !node.path.length)));

  function relocateSelection() {
    if (!selection?.length || busy || choosing || !canRelocateSelection) return;
    relocateTargets = outermost(selection); relocateOrigin = currentId;
    panel = null; message = '';
    state_viewport.viewport?.scrollTo({ top: 0 });
  }

  function confirmDeleteSelection() {
    if (!selection?.length || busy || !canDeleteSelection) return;
    deleteManyDialog.showModal();
  }

  async function deleteSelection() {
    if (!selection?.length || busy) return;
    busy = true;
    const targets = outermost(selection);
    let deleted = 0;
    let failure: unknown;
    try {
      for (const node of targets) {
        try {
          await deleteResource(workspace, node);
          workspace.forget(node.id);
          forgetAgentAccess(node.id); forgetDiaryFolder(node.id);
          forgetVisits((id) => isWithin(id, node.id), parentId(node));
          deleted++;
        } catch (error) { failure = error; break; }
      }
    } finally {
      deleteManyDialog.close();
      panel = null;
      busy = false;
    }
    selection = failure ? await liveSelection(selection ?? []) : null;
    // Leave a folder that was deleted for its nearest remaining ancestor.
    let destination = currentId;
    while (destination !== ROOT) {
      try { await workspace.node(destination); break; }
      catch {
        const [sourceId, ...path] = JSON.parse(destination) as string[];
        destination = path.length ? nodeId(sourceId, path.slice(0, -1)) : ROOT;
      }
    }
    if (destination !== currentId) await navigate(destination);
    await persist();
    message = failure
      ? `deleted ${itemCount(deleted)}, then stopped: ${failure instanceof Error ? failure.message : String(failure)}`
      : `deleted ${itemCount(deleted)}.`;
  }

  async function startLink() {
    if ((current && current.kind !== 'directory') || busy || choosing) return;
    linkOrigin = current;
    creating = false; panel = null; message = '';
    await tick();
    state_viewport.viewport?.scrollTo({ top: 0 });
  }

  async function cancelLink() {
    if (!linking || busy) return;
    const origin = linkOrigin?.id ?? ROOT;
    linkOrigin = undefined;
    await navigate(origin);
  }

  /** Link the origin folder to any resource. Graph links follow their target through renames and relocations. */
  async function chooseLinkTarget(target: StateNode) {
    if (!linking || busy) return;
    const from = linkOrigin?.id ?? ROOT;
    if (target.id === from) { message = 'choose a resource other than the folder you are linking from.'; return; }
    busy = true; message = '';
    try {
      workspace.link(from, target.id);
      linkOrigin = undefined;
      await saveWorkspace(workspace.data);
      await navigate(from);
      message = `linked ${target.name}${target.kind === 'directory' ? '/' : ''}.`;
    } catch (error) { message = error; }
    finally { busy = false; }
  }

  async function selectGlobalResult(id: string, open: boolean) {
    if (id === currentId && open && editing) { globalSearch = false; return true; }
    if (editing && !await activeEditor?.saveForNavigation()) return false;
    editing = false;
    await navigate(id);
    if (currentId !== id) return false;
    if (open && current?.kind === 'file') await openFile();
    globalSearch = false;
    return true;
  }

  async function chooseGlobalLocation(node: StateNode) {
    globalSearch = false;
    await tick();
    if (linking) await chooseLinkTarget(node);
    else chooseLocation(node);
  }

  async function exitEditor() {
    // Keep this file selected if browser history moved during editing.
    if (page.state.notework !== currentId) {
      await goto(location.pathname, { state: { notework: currentId }, shallow: true, reset: false });
    }
    await refresh(true);
    editing = false;
    navigationHistory.visit(currentId);
    await tick();
    state_viewport.viewport?.scrollTo({ top: 0 });
    displayElement?.focus({ preventScroll: true });
  }

  function saveAppearancePreference(key: string, enabled: boolean) {
    try { localStorage.setItem(key, String(enabled)); }
    catch { /* The preference still works in this session. */ }
  }

  async function enterSettingsScreen(focus?: string) {
    await tick();
    state_viewport.viewport?.scrollTo({ top: 0 });
    const target = focus ? settingsElement?.querySelector<HTMLButtonElement>(`[data-action=${JSON.stringify(focus)}] button`) : undefined;
    (target ?? settingsElement?.querySelector<HTMLButtonElement>('button'))?.focus({ preventScroll: true });
  }

  /** Show the top settings screen, or one category's screen. `from` refocuses the category being left. */
  async function showSettings(section: SettingsSection | null, from?: SettingsSection | null) {
    const entering = panel !== 'settings' && panel !== 'github' && panel !== 'cloud';
    settingsSection = section; panel = 'settings';
    if (entering) await refresh();
    await enterSettingsScreen(from ? settingsSections.find((item) => item.id === from)?.label : undefined);
  }

  async function showGitHubSettings() {
    panel = 'github';
    await enterSettingsScreen();
  }

  async function showCloudSettings(provider: CloudProvider) {
    cloudProvider = provider; panel = 'cloud';
    await enterSettingsScreen();
  }

  /** The provider of a cloud login this tab is returning from, read before the login is claimed. */
  function sessionProvider(): CloudProvider | undefined {
    try { return JSON.parse(sessionStorage.getItem('notework:cloud-login') ?? 'null')?.provider; } catch { return undefined; }
  }

  async function closeSettings() {
    panel = null; settingsSection = null;
    await tick();
    state_viewport.viewport?.scrollTo({ top: 0 });
    document.querySelector<HTMLButtonElement>('nav [data-action="app settings"] button')?.focus({ preventScroll: true });
  }

  async function togglePanel(next: typeof panel) {
    panel = panel === next ? null : next;
    if (panel === 'settings') await refresh();
    await tick();
  }

  async function add(selections: LocalSelection[]) {
    if (busy || loading) return;
    busy = true; message = '';
    try {
      if (reconnectTarget) {
        if (selections.length !== 1) { message = `choose one ${reconnectTarget.kind} to reconnect ${reconnectTarget.name}.`; return; }
        const target = reconnectTarget;
        const [{ handle, parent }] = selections;
        const node = workspace.reconnectMissing(target.id, handle, parent);
        reconnectTarget = null; picking = false;
        await persist();
        await navigate(node.id);
        message = `reconnected ${node.name}.`;
        return;
      }
      for (const { handle, parent } of selections) {
        const node = await workspace.connect(handle, ROOT, undefined, parent);
        const source = workspace.data.sources.find((source) => source.id === node.sourceId)!;
        permissions[node.sourceId] = await source.handle.queryPermission({ mode: 'read' });
      }
      await persist();
      picking = false;
    } finally { busy = false; }
  }

  function cancelPicking() { reconnectTarget = null; picking = false; }

  async function restoreIntroduction() {
    if (busy || loading) return;
    busy = true; message = '';
    try {
      const node = await addIntroduction(workspace);
      permissions[node.sourceId] = 'granted';
      await persist();
      message = `${INTRODUCTION} was added to home.`;
    } catch (error) { message = explainError(error); }
    finally { busy = false; }
    void updateStorage();
  }

  // The new-user guide (lib/guide.ts): the current step, kept on this device so it resumes after a reload.
  const GUIDE_KEY = 'notework:guide';
  let guideIndex = $state<number | null>(null);
  /** Whether the current step's file was opened in the editor (an edit step is done once the editor exits). */
  let guideEdited = $state(false);
  const guideStep = $derived(guideIndex === null ? undefined : guideSteps[guideIndex]);
  /** The introduction's source while notework.introduction is at home. */
  const introductionSource = $derived.by(() => {
    const ids = rootIds;
    return workspace.data.sources.find((item) => item.handle.name.toLowerCase() === INTRODUCTION && ids.includes(nodeId(item.id)))?.id;
  });
  const guidePlaceId = (place: GuidePlace) => place.kind === 'introduction' && introductionSource ? nodeId(introductionSource, place.path) : undefined;
  const guideUnavailable = $derived(guideStep?.place.kind === 'introduction' && !introductionSource);
  const guideArrived = $derived.by(() => {
    const place = guideStep?.place;
    if (!place || creating || assistantOpen || diaryOpen) return false;
    if (place.kind === 'home') return !current && panel !== 'settings' && panel !== 'github' && panel !== 'cloud';
    if (place.kind === 'settings') return !current && panel === 'settings' && settingsSection === place.section;
    return !editing && !!current && current.id === guidePlaceId(place) && (!place.edit || guideEdited);
  });
  $effect(() => {
    const place = guideStep?.place;
    if (place?.kind === 'introduction' && place.edit && editing && current?.id === guidePlaceId(place)) guideEdited = true;
  });
  /** The action to press next, highlighted until the step's place is reached. */
  const guideTarget = $derived.by((): string | undefined => {
    const place = guideStep?.place;
    if (!place || guideArrived || editing || assistantOpen || diaryOpen) return undefined;
    if (creating) return 'cancel creation';
    if (place.kind === 'home') return current ? 'home' : 'close app settings';
    if (place.kind === 'settings') {
      if (current) return 'home';
      if (panel !== 'settings') return panel === 'github' || panel === 'cloud' ? 'back to link resource' : 'app settings';
      if (settingsSection !== null) return settingsBack;
      return settingsSections.find((section) => section.id === place.section)?.label;
    }
    const target = guidePlaceId(place);
    if (!target) return undefined;
    if (panel === 'settings' || panel === 'github' || panel === 'cloud') return 'close app settings';
    if (current?.id === target) return 'open';
    if (!current) return INTRODUCTION + '/';
    if (current.sourceId !== introductionSource) return 'home';
    if (!isWithin(target, current.id)) return '..';
    const name = place.path[current.path.length];
    return name + (current.path.length < place.path.length - 1 || !name.endsWith('.ntw') ? '/' : '');
  });
  $effect(() => {
    const label = guideTarget;
    void edges; void panel; void settingsSection; void current; void loading;
    if (!label) return;
    let marked: Element[] = [];
    void tick().then(() => {
      const names = [label, 'child: ' + label].map((name) => JSON.stringify(name));
      const scope = label === 'open' ? '.state-display' : 'main';
      marked = [...document.querySelectorAll(names.map((name) => `${scope} [data-action=${name}]`).join(', '))];
      for (const element of marked) element.setAttribute('data-guide-target', '');
    });
    return () => { for (const element of marked) element.removeAttribute('data-guide-target'); };
  });

  function goToGuideStep(index: number | null) {
    guideIndex = index; guideEdited = false;
    try { localStorage.setItem(GUIDE_KEY, index === null ? 'done' : String(index)); } catch { /* The guide still works in this session. */ }
  }

  /** Show me: take the app to the step's place. */
  async function showGuidePlace() {
    const place = guideStep?.place;
    if (!place || busy || loading) return;
    creating = false; assistantOpen = false; diaryOpen = false;
    if (place.kind === 'introduction') {
      const id = guidePlaceId(place);
      if (!id) return;
      if (panel === 'settings' || panel === 'github' || panel === 'cloud') { panel = null; settingsSection = null; }
      await navigate(id);
      if (place.edit && current?.id === id) await openFile();
      return;
    }
    if (current) await navigate(ROOT);
    if (place.kind === 'settings') await showSettings(place.section as SettingsSection | null);
    else if (panel === 'settings' || panel === 'github' || panel === 'cloud') await closeSettings();
  }

  async function unavailableCurrent(id: string, reason: 'missing' | 'unreadable') {
    if (current?.id !== id) return;
    if (reason === 'missing') current = workspace.markMissing(id);
    editing = false; creating = false;
    if (reason !== 'missing') current = null;
    panel = null; edges = []; children = [];
    if (reason !== 'missing') await goto(location.pathname, { state: { notework: ROOT }, shallow: true, replace: true, reset: false });
    await persist();
    message = reason === 'missing' ? 'this resource is missing. its connections were kept; configure it to reconnect or delete it.' : 'this file is no longer readable as text. its connections were kept.';
  }

  async function updateStorage() {
    // The native app keeps native storage on disk; the browser quota does not apply.
    if (isNativeApp()) return;
    try { capacity = await storageInfo(); }
    catch (error) { storageStatus = storageError(error); }
  }

  function updatePdfMargin(side: PdfMarginSide, input: HTMLInputElement) {
    const value = input.valueAsNumber;
    const valid = Number.isFinite(value) && value >= 0;
    input.setCustomValidity(valid ? '' : 'Enter zero or a positive number of min-boxes.');
    if (!valid) return;
    pdfMargins = { ...pdfMargins, [side]: value };
    try { localStorage.setItem(PDF_MARGINS_KEY, JSON.stringify(pdfMargins)); }
    catch { storageMessage = 'export margins work in this tab but could not be saved in browser storage.'; }
  }

  function updateAutosaveInterval(input: HTMLInputElement) {
    const value = input.valueAsNumber;
    const valid = Number.isFinite(value) && value >= MIN_AUTOSAVE_SECONDS;
    input.setCustomValidity(valid ? '' : `enter ${MIN_AUTOSAVE_SECONDS} second or longer.`);
    if (!valid) return;
    autosaveSeconds = normalizeAutosaveSeconds(value);
    try { localStorage.setItem(AUTOSAVE_SECONDS_KEY, String(autosaveSeconds)); }
    catch { storageMessage = 'the autosave interval works in this tab but could not be remembered.'; }
  }

  async function startCreating() {
    if ((current && current.kind !== 'directory') || busy) return;
    message = ''; panel = null; creating = true;
    await tick();
    state_viewport.viewport?.scrollTo({ top: 0 });
  }

  async function createAtFolder(name: string, type: AssetType) {
    if ((current && current.kind !== 'directory') || busy || !canCreateHere) return;
    const parent = current;
    busy = true; message = '';
    try {
      const node = await createAsset(workspace, parent, name, type);
      permissions[node.sourceId] = 'granted';
      await navigate(node.id);
      void updateStorage();
    } catch (error) { message = error; }
    finally { busy = false; }
  }

  /** The folder a drag from the system file manager would copy into, while one is over the window. */
  let dropHover = $state<string>();
  let dropDialog: HTMLDialogElement;
  let pendingDrop = $state.raw<{ target: StateNode; items: ImportItem[] }>();
  const dropFallback = $derived(current?.kind === 'file' ? parentId(current) : currentId);
  const dropsAllowed = () => !editing && !loading && !picking && !searchMenu && !globalSearch && !contentSearch && !tagSearch &&
    !document.querySelector('dialog[open]');

  /** The folder under the pointer: a folder, home or .. row, or else the folder on screen. */
  function dropFolderAt(x: number, y: number) {
    const element = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-folder]');
    return element?.dataset.dropFolder ?? dropFallback;
  }

  function dropLabel(id: string) {
    if (id === ROOT) return 'home';
    const node = workspace.known.get(id);
    return node ? `${node.name}/` : label(id);
  }

  async function handleNativeDrop(drop: NativeDrop) {
    if (drop.type === 'leave' || !dropsAllowed()) { dropHover = undefined; return; }
    const id = dropFolderAt(drop.x, drop.y);
    if (drop.type === 'over') { dropHover = id; return; }
    dropHover = undefined;
    if (!drop.items.length) return;
    if (busy) { message = 'wait for the current action to finish, then drop the files again.'; return; }
    message = '';
    try {
      // Use the node on screen: a folder that lost access cannot be read until it is allowed again.
      const target = id === ROOT ? null : workspace.known.get(id) ?? await workspace.node(id);
      if (target && target.kind !== 'directory') throw new Error('drop files onto a folder.');
      if (target?.storage === 'local') {
        const handle = workspace.cachedHandle(target.id);
        if (!handle) throw new Error('reopen this folder before copying files into it.');
        if (await handle.queryPermission({ mode: 'readwrite' }) !== 'granted') {
          pendingDrop = { target, items: drop.items.map(droppedItem) };
          dropDialog.showModal();
          return;
        }
      }
      await copyDropped(target, drop.items.map(droppedItem));
    } catch (error) { message = explainError(error); }
  }

  /** Copy files or a folder picked in the system file dialog into the folder being added to. */
  async function importPicked(files: File[]) {
    if (busy || !files.length) return;
    message = '';
    try {
      const target = current?.kind === 'directory' ? current : null;
      const items = await pickedItems(files);
      creating = false;
      if (target?.storage === 'local') {
        const handle = workspace.cachedHandle(target.id);
        if (!handle) throw new Error('reopen this folder before copying files into it.');
        // The pick ended the click's permission to ask, so ask from a click of its own.
        if (await handle.queryPermission({ mode: 'readwrite' }) !== 'granted') {
          pendingDrop = { target, items };
          dropDialog.showModal();
          return;
        }
      }
      await copyDropped(target, items);
    } catch (error) { message = explainError(error); }
  }

  async function copyDropped(target: StateNode | null, items: ImportItem[]) {
    busy = true; message = '';
    try {
      const result = await importItems(workspace, target, items);
      const where = target ? `${target.name}/` : 'home';
      const parts = [];
      if (result.copied.length) parts.push(result.copied.length === 1 ? `copied “${result.copied[0]}” into ${where}.` : `copied ${result.copied.length} items into ${where}.`);
      if (result.renamed) parts.push(`${result.renamed === 1 ? 'one item was' : `${result.renamed} items were`} renamed because the name was already taken.`);
      if (result.skipped) parts.push(`skipped ${result.skipped === 1 ? 'one file' : `${result.skipped} files`} Notework cannot open.`);
      busy = false;
      await refresh();
      message = parts.join(' ') || 'nothing was copied.';
    } catch (error) { message = explainError(error); }
    finally { busy = false; }
  }

  async function allowDrop() {
    const drop = pendingDrop;
    if (!drop || busy) return;
    pendingDrop = undefined;
    dropDialog.close();
    await copyDropped(drop.target, drop.items);
  }

  onMount(() => isNativeApp() ? onNativeDrop((drop) => { void handleNativeDrop(drop); }) : undefined);

  /** Paths given as `notework [path]` waiting to open, oldest first. */
  let opens = $state.raw<NativeOpen[]>([]);
  let openDialog: HTMLDialogElement;
  /** A command-line resource edited without adding it to home. Access ends once the person leaves it. */
  let sessionOpen = $state.raw<{ sourceId: string; path: string; kind: 'file' | 'directory'; entered: boolean }>();
  /** Set while moving to a command-line resource, so leaving the previous one does not jump home. */
  let switchingOpen = $state(false);

  async function takeOpens() {
    if (loading) return;
    const taken = await takeNativeOpens().catch(() => []);
    if (!taken.length) return;
    opens = [...opens, ...taken];
    await nextOpen();
  }

  /** A command-line path inside a connected source: it opens without asking. */
  async function findOpened(request: NativeOpen) {
    for (const path of new Set([request.path, request.alias])) {
      const node = await workspace.find(nativeHandle({ path, kind: request.kind }));
      if (node) return node;
    }
  }

  async function nextOpen() {
    while (opens.length && !openDialog.open) {
      const request = opens[0];
      if (request.error) { message = request.error; opens = opens.slice(1); continue; }
      const node = await findOpened(request);
      if (!node) { openDialog.showModal(); return; }
      opens = opens.slice(1);
      await showOpened(node);
    }
  }

  async function showOpened(node: StateNode) {
    switchingOpen = true;
    try {
      if (editing) {
        if (!await activeEditor?.saveForNavigation()) { message = 'the open file could not be saved, so the new path was not opened.'; return; }
        if (node.kind === 'directory') editing = false;
      }
      if (node.kind === 'file') await openNode(node);
      else await navigate(node.id);
    } finally { switchingOpen = false; }
  }

  async function answerOpen(keep: boolean) {
    const request = opens[0];
    if (!request || busy) return;
    busy = true; message = '';
    let node: StateNode | undefined;
    try {
      await allowNativeOpen(request.path, keep);
      const handle = nativeHandle(request);
      node = keep ? await workspace.connect(handle, ROOT, undefined, nativeParent(handle)) : await workspace.openTemporary(handle);
      permissions[node.sourceId] = 'granted';
    } catch (error) { message = explainError(error); }
    finally { busy = false; }
    opens = opens.slice(1);
    openDialog.close();
    if (node) {
      if (keep) await persist();
      await showOpened(node);
      if (!keep) {
        // Opening another edit-only path ends access to the one before it.
        const previous = sessionOpen;
        sessionOpen = { sourceId: node.sourceId, path: request.path, kind: node.kind, entered: false };
        if (previous) await endSessionOpen(previous, false);
      }
    }
    await nextOpen();
  }

  function skipOpen() {
    opens = opens.slice(1);
    openDialog.close();
    void nextOpen();
  }

  // An edit-only resource stays open while it is in the editor (a file) or on screen (a folder).
  $effect(() => {
    const id = currentId, inEditor = editing, session = sessionOpen;
    if (!session || loading || switchingOpen) return;
    const inside = id !== ROOT && (JSON.parse(id) as string[])[0] === session.sourceId;
    if (inside && (session.kind === 'directory' || inEditor)) { session.entered = true; return; }
    if (session.entered) untrack(() => { void endSessionOpen(session, inside); });
  });

  async function endSessionOpen(session: NonNullable<typeof sessionOpen>, inside: boolean) {
    if (sessionOpen === session) sessionOpen = undefined;
    if (inside) await navigate(ROOT);
    workspace.forget(nodeId(session.sourceId));
    forgetVisits((id) => isWithin(id, nodeId(session.sourceId)));
    await releaseNativeOpen(session.path).catch(() => {});
    await refresh();
  }

  onMount(() => isNativeApp() ? onNativeOpen(() => { void takeOpens(); }) : undefined);
  // The macOS Window menu's new tab (Cmd+T) reaches the window's page; a tab frame with focus answers it.
  onMount(() => isNativeApp() ? onNativeNewTab(() => {
    const tab = windowPanes.focusedTab();
    if (tab === HOST_TAB || paneTab) void openTab();
    else windowPanes.frame(tab)?.contentDocument?.dispatchEvent(new CustomEvent('notework-new-tab'));
  }) : undefined);
  // The desktop app sends native keys and drops to the window's page; pass them to the tab with focus.
  onMount(() => {
    if (!isNativeApp() || paneTab) return;
    const forward = (event: Event) => {
      const tab = windowPanes.focusedTab(), frame = tab === HOST_TAB ? undefined : windowPanes.frame(tab);
      const inner = frame?.contentWindow as (Window & typeof globalThis) | null | undefined;
      if (!frame || !inner) return;
      let detail = (event as CustomEvent).detail;
      if (event.type === 'notework-native-drop' && detail && typeof detail.x === 'number') {
        const box = frame.getBoundingClientRect();
        detail = { ...detail, x: detail.x - box.left, y: detail.y - box.top };
      }
      inner.document.dispatchEvent(new inner.CustomEvent(event.type, { detail }));
    };
    for (const type of ['notework-native-keydown', 'notework-native-drop']) document.addEventListener(type, forward);
    return () => { for (const type of ['notework-native-keydown', 'notework-native-drop']) document.removeEventListener(type, forward); };
  });

  /** Where this page is, for a new tab or a restored window. */
  const here = (): Route => ({ open: currentId === ROOT ? undefined : currentId, edit: editing && current?.kind === 'file' ? true : undefined });
  windowPanes.host = {
    route: here,
    save: async () => !editing || (await activeEditor?.saveForNavigation()) !== false,
    describe: (route) => {
      if (!route.open) return 'home';
      const known = workspace.known.get(route.open);
      const label = known?.name ?? (() => { try { return (JSON.parse(route.open!) as string[]).at(-1) ?? 'home'; } catch { return 'home'; } })();
      return route.edit ? `editing ${label}` : label;
    }
  };
  $effect(() => { if (!loading) windowPanes.report(here()); });

  /** Cmd/Ctrl+T: a tab in this window showing the same folder or file, in its editor if that is open. */
  async function openTab() {
    if (loading) return;
    const route = here();
    // The new tab reads the file, so it should find what this editor has typed.
    if (route.edit && !await activeEditor?.saveForNavigation()) { message = 'the open file could not be saved, so the new tab was not opened.'; return; }
    windowPanes.addTab(route, paneTab ?? HOST_TAB);
  }

  /** Agent actions set to ask, waiting for the person, oldest first. */
  let approvals = $state.raw<{ request: AgentApproval; answer: (allowed: boolean) => void }[]>([]);
  let approvalDialog: HTMLDialogElement;
  const APPROVAL_SECONDS = 120;
  function askAgentApproval(request: AgentApproval) {
    return new Promise<boolean>((resolve) => {
      const entry = { request, answer: (allowed: boolean) => {
        clearTimeout(timer);
        approvals = approvals.filter((item) => item !== entry);
        resolve(allowed);
      } };
      const timer = setTimeout(() => entry.answer(false), APPROVAL_SECONDS * 1000);
      approvals = [...approvals, entry];
      void focusApp().catch(() => {});
    });
  }
  $effect(() => {
    if (approvals.length && !approvalDialog.open) approvalDialog.showModal();
    else if (!approvals.length && approvalDialog.open) approvalDialog.close();
  });
  let workspaceLoaded!: () => void;
  const workspaceReady = new Promise<void>((resolve) => { workspaceLoaded = resolve; });
  $effect(() => { if (!loading) workspaceLoaded(); });
  onMount(() => startAgentGateway({
    ready: workspaceReady,
    workspace: () => workspace,
    ask: askAgentApproval,
    editing: () => editing && current ? current.id : undefined,
    async changed(remap, removed) {
      if (remap) followMove(remap);
      if (removed) {
        forgetVisits((id) => isWithin(id, removed.id), parentId(removed));
        // Leave a resource on screen that an agent deleted, as deleting it here would.
        if (isWithin(currentId, removed.id)) await navigate(parentId(removed));
      }
      // Follow the resource on screen when an agent renames or moves it.
      const next = remap && current ? remap(current.id) : undefined;
      if (current && next && next !== current.id) {
        try {
          current = await workspace.node(next);
          await goto(location.pathname, { state: { notework: current.id }, shallow: true, replace: true, reset: false });
        } catch { /* Refreshing below handles a resource that is gone. */ }
      }
      await persist();
    }
  }));

  async function reconnect(sourceId: string) {
    const grant = workspace.data.sources.find((item) => item.id === sourceId);
    if (!grant || busy) return;
    busy = true; message = '';
    try {
      // requestPermission is called from the user's action, never during page load.
      permissions[sourceId] = await grant.handle.requestPermission({ mode: 'read' });
      if (permissions[sourceId] !== 'granted') message = `read access to ${grant.handle.name} was not granted. you can try reconnecting again.`;
      await refresh();
    } catch (error) { message = explainError(error); }
    finally { busy = false; }
  }

  function label(id: string) {
    const known = workspace.known.get(id);
    if (known) return workspace.label(known);
    try {
      const [sourceId, ...path] = JSON.parse(id) as string[];
      return [workspace.data.sources.find((item) => item.id === sourceId)?.handle.name ?? 'unavailable source', ...path].join('/');
    } catch { return 'unavailable state'; }
  }

  function confirmDelete() {
    if (!current || !canDeleteCurrent || busy) return;
    deleteTarget = current;
    deleteDialog.showModal();
  }

  async function deleteCurrent() {
    const node = deleteTarget;
    if (!node || busy) return;
    if (currentId !== node.id) { deleteDialog.close(); return; }
    busy = true;
    try {
      if (!node.missing) await deleteResource(workspace, node);
      workspace.forget(node.id);
      forgetAgentAccess(node.id); forgetDiaryFolder(node.id);
      forgetVisits((id) => isWithin(id, node.id), parentId(node));
      if (relocateTargets.length) relocateTargets = await liveSelection(relocateTargets);
      if (selection) selection = await liveSelection(selection);
      if (linkOrigin) {
        try { linkOrigin = await workspace.node(linkOrigin.id); }
        catch (error) { if (isMissing(error)) linkOrigin = undefined; }
      }
      deleteDialog.close();
      const parent = parentId(node);
      let destination = ROOT;
      if (parent !== ROOT) {
        try { await workspace.node(parent); destination = parent; } catch { /* The parent may no longer exist. */ }
      }
      if (currentId === node.id) await navigate(destination);
      await persist();
    } catch (error) {
      deleteDialog.close();
      message = error;
    } finally { busy = false; }
  }

  function reconnectMissing() {
    if (!current?.missing || current.storage !== 'local' || busy) return;
    reconnectTarget = current; panel = null; picking = true; message = '';
  }

  async function remove(from: string, to: string) {
    const sources = [...workspace.data.sources];
    workspace.unlink(from, to);
    // An item removed from home is no longer shared with agents, even if it is reconnected later.
    if (from === ROOT) { forgetAgentAccess(to); forgetDiaryFolder(to); }
    const removed = sources.filter((source) => !workspace.data.sources.includes(source));
    const repositories = removed.flatMap((source) => source.handle instanceof GitHubDirectory ? [source.handle.repository] : []);
    const disconnecting = repositories.map((repository) => repository.disconnect());
    if (from === ROOT) {
      forgetVisits((id) => isWithin(id, to) || removed.some((source) => isWithin(id, nodeId(source.id))));
    }
    await sync.forget(removed.map((source) => source.id));
    await Promise.all(disconnecting);
    for (const source of removed) {
      delete permissions[source.id];
      githubPollFailures.delete(source.id);
      clearGitHubError(source.id);
      if (source.storage === 'github') await clearRepository(source.id);
      if (source.handle instanceof CloudDirectory) { source.handle.drive.disconnect(); await clearDrive(source.id); }
    }
    await persist();
  }

  async function linkRepository(owner: string, repo: string, branch: string, token: string) {
    const id = crypto.randomUUID();
    try {
      const repository = await GitHubRepository.connect(id, owner, repo, branch, token);
      if (githubSources.some(({ github }) => github && github.owner.toLowerCase() === owner.toLowerCase() &&
        github.repo.toLowerCase() === repo.toLowerCase() && github.branch === repository.connection.branch)) {
        throw new Error(`${owner}/${repo} is already linked. use update token to change its credentials.`);
      }
      const node = workspace.connectGitHub(repository);
      try { await saveWorkspace(workspace.data); }
      catch (error) { workspace.forget(node); throw error; }
    } catch (error) {
      await clearRepository(id).catch(() => {});
      throw error;
    }
  }

  async function connectGitHub(owner: string, repo: string, branch: string, token: string) {
    return linkGitHub([{ owner, repo, branch }], token);
  }

  /** Link each chosen repository on its default branch; stop at the first failure and keep the ones already linked. */
  async function linkGitHub(repositories: { owner: string; repo: string; branch: string }[], token: string) {
    if (busy || !repositories.length) return false;
    busy = true; githubError = '';
    try {
      for (const { owner, repo, branch } of repositories) await linkRepository(owner, repo, branch, token);
      panel = null;
      return true;
    } catch (error) {
      recordGitHubError(error);
      return false;
    } finally {
      busy = false;
      await refresh();
    }
  }

  function clearGitHubError(id: string) {
    if (!(githubError instanceof GitHubApiError) || githubError.repositoryId === id) githubError = undefined;
    if (unavailableGitHub.has(id)) { const next = new Set(unavailableGitHub); next.delete(id); unavailableGitHub = next; }
  }

  function reconnectGitHub(id: string) {
    const repository = workspace.github(id);
    if (!repository || busy || githubReconnect) return Promise.resolve(false);
    return new Promise<boolean>((close) => { githubReconnect = { id, connection: repository.connection, close }; });
  }

  async function updateGitHubToken(id: string, token: string) {
    const repository = workspace.github(id);
    if (!repository) throw new Error('this GitHub repository is no longer connected.');
    await repository.replaceToken(token);
    clearGitHubError(id);
    await refresh();
  }

  function finishGitHubReconnect(reconnected: boolean) {
    const dialog = githubReconnect;
    githubReconnect = undefined;
    dialog?.close(reconnected);
  }

  async function disconnectGitHub(id: string) {
    if (busy || !confirm('disconnect this repository? Notework will remove its token, cached files, and any unpublished drafts from this browser. files on GitHub will stay as they are.')) return;
    busy = true; githubError = '';
    try {
      workspace.github(id)?.assertNoQueuedSync('');
      await clearRepository(id);
      workspace.forget(nodeId(id));
      forgetVisits((visited) => isWithin(visited, nodeId(id)));
      await saveWorkspace(workspace.data);
      await refresh();
    } catch (error) { recordGitHubError(error); }
    finally { busy = false; }
  }

  async function syncCloudDrives() {
    const synced = await Promise.allSettled(workspace.data.sources.map((item) => workspace.cloud(item.id)?.sync()));
    const failed = synced.find((result) => result.status === 'rejected');
    if (failed?.status === 'rejected') cloudError = failed.reason;
    if (synced.some((result) => result.status === 'fulfilled' && result.value)) await refresh();
  }

  async function linkCloud(connection: CloudConnection) {
    if (busy) return false;
    busy = true; cloudError = undefined;
    const id = crypto.randomUUID();
    try {
      if (workspace.data.sources.some((item) => item.uri === cloudUri(connection))) throw new Error(`${connection.name} is already linked.`);
      const drive = await CloudDrive.connect(id, connection);
      const node = workspace.connectCloud(drive);
      try { await saveWorkspace(workspace.data); }
      catch (error) { workspace.forget(node); throw error; }
      panel = null;
      return true;
    } catch (error) {
      await clearDrive(id).catch(() => {});
      cloudError = error;
      return false;
    } finally {
      busy = false;
      await refresh();
    }
  }

  async function disconnectCloud(id: string) {
    const drive = workspace.cloud(id);
    if (busy || !drive || !confirm(`unlink this folder? Notework will remove its cached files from this app. files on ${drive.label} will stay as they are.`)) return;
    busy = true; cloudError = undefined;
    try {
      drive.disconnect();
      await clearDrive(id);
      workspace.forget(nodeId(id));
      forgetVisits((visited) => isWithin(visited, nodeId(id)));
      githubPollFailures.delete(id);
      await saveWorkspace(workspace.data);
      await refresh();
    } catch (error) { cloudError = error; }
    finally { busy = false; }
  }

  async function refreshFolder() {
    if (busy) return;
    message = '';
    const repository = current && workspace.github(current.sourceId);
    if (repository) {
      busy = true;
      try { await repository.sync(); clearGitHubError(repository.id); }
      catch (error) { recordGitHubError(error); }
      finally { busy = false; }
    }
    await refresh();
  }
</script>

<svelte:head>
  <title>{current ? `${current.name} · ` : ''}notework</title>
  <meta name="description" content="A local-first network of files, folders, and notes. Navigate your information with Keyflow." />
</svelte:head>

<Keyflow options={{ storagePrefix: 'notework:keyflow:', minBox: 40, lockstep: false, language: 'en', keys: key_presets.alphanumeric, keypathVisible: 'auto' }}>
  <WindowStage>
  <Document scrollKeys={editing && current ? false : {}}>
    <main class="app" class:editing-view={editing && !!current} aria-label="notework" aria-busy={loading}>
      <!-- Relocating is the files outline's move tool, so it has no banner of its own. -->
      {#if linking}
        <aside class="relocate-banner" aria-label="create link" aria-live="polite">
          <p>choose a resource to link from {linkOrigin ? linkOrigin.name + '/' : 'home'}</p>
          <Control class="cancel-relocate" onclick={cancelLink} disabled={busy || loading} keys="esc">cancel link</Control>
        </aside>
      {:else if folderPick}
        <aside class="relocate-banner" aria-label="choose folder" aria-live="polite">
          <p>{folderPick.prompt}</p>
          <Control class="cancel-relocate" onclick={() => finishFolderPick(undefined)} disabled={busy || loading} keys="esc">cancel choosing</Control>
        </aside>
      {:else if assistantPick}
        <aside class="relocate-banner" aria-label="choose assistant scope" aria-live="polite">
          <p>choose the assistant scope</p>
          <Control class="cancel-relocate" onclick={() => { void cancelAssistantPick(); }} disabled={busy || loading} keys="esc">cancel choosing</Control>
        </aside>
      {:else if selection && !editing && !creating && !relocateTarget}
        <aside class="relocate-banner" aria-label="multiselect" aria-live="polite">
          <p>multiselect · {itemCount(selection.length)} selected</p>
          <Control class="cancel-relocate" onclick={endMultiselect} disabled={busy || loading} keys="esc">end multiselect</Control>
        </aside>
      {/if}
      {#if guideStep && guideIndex !== null && !editing && !choosing && !selection}
        <GuideBanner step={guideStep} index={guideIndex} total={guideSteps.length} arrived={guideArrived} unavailable={guideUnavailable} disabled={busy || loading}
          onShow={() => { void showGuidePlace(); }} onRestore={() => { void restoreIntroduction(); }}
          onBack={() => goToGuideStep(guideIndex! - 1)} onNext={() => goToGuideStep(guideIndex! + 1)} onEnd={() => goToGuideStep(null)} />
      {/if}
      {#if assistantMounted}
        <div hidden={!assistantOpen} class="assistant-screen"><AssistantDialog {workspace} active={assistantOpen} bind:scope={assistantScope}
          onPickScope={() => pickAssistantFolder('scope')}
          onOpen={(node) => { assistantOpen = false; void navigate(node.id); }}
          onSettings={() => { assistantOpen = false; void showSettings('models'); }} onClose={() => { assistantOpen = false; }} /></div>
      {/if}
      {#if diaryMounted}
        <div hidden={!diaryOpen} class="assistant-screen">
          {#await import('../lib/diary/DiaryPane.svelte') then { default: DiaryPane }}
            <DiaryPane {workspace} active={diaryOpen} onOpen={(node) => { diaryOpen = false; void navigate(node.id); }}
              onSetup={() => { diaryOpen = false; void openDiarySetup(); }} onClose={closeDiary} />
          {/await}
        </div>
      {/if}
      {#if !assistantOpen && !diaryOpen}
      {#if creating && (!current || current.kind === 'directory')}
        <CreateAsset path={current ? workspace.label(current) : 'home'} machineFolder={current?.storage === 'local'} githubFolder={current?.storage === 'github'}
          {busy} supported={canCreateHere} error={message} onCreate={createAtFolder} onLink={startLink} onImport={(files) => { void importPicked(files); }}
          onCancel={() => { creating = false; message = ''; }} />
      {:else if editing && current}
        {@const id = current.id}
        {#key current.uri}
          {#if current.media}
            <MediaViewer bind:this={activeEditor} {workspace} node={current} onExit={exitEditor} />
          {:else if current.drawing && rawTextId !== id}
            <StandaloneDrawing initialPoint={previewLocation?.id === id && previewLocation.location.kind === 'drawing' ? previewLocation.location.point : undefined} bind:this={activeEditor} {pdfMargins} {stylusOnly} autosaveMs={autosaveSeconds * 1000} {workspace} node={current} onExit={exitDrawing} onDelete={drawingReturn?.drawingId === id ? deleteNoteDrawing : undefined} onMissing={() => { void unavailableCurrent(id, 'missing'); }}
              onRawText={isVisualName(current.name) ? () => { rawTextId = id; } : undefined} />
          {:else}
            <TextEditor initialLocation={previewLocation?.id === id ? previewLocation.location : undefined} bind:this={activeEditor} {showLineNumbers} {showLineIndex} {workspace} node={current} {wrapLines} {prettyFontSize} {prettyMargin} {vimMode} {vimNavigatePhysical} {stylusOnly} {pdfMargins} autosaveMs={autosaveSeconds * 1000} onExit={exitEditor}
              onMissing={() => { void unavailableCurrent(id, 'missing'); }} onOpenLink={openLinkedFile}
              onOpenDrawing={(drawingId, reference, position, point) => openNoteDrawing(id, drawingId, reference, position, point)}
              onVisualEditor={rawTextId === id ? () => { rawTextId = undefined; } : undefined} />
          {/if}
        {/key}
      {:else if !current && (panel === 'settings' || panel === 'github' || panel === 'cloud')}
        <div class="settings-page" bind:this={settingsElement}>
          {#if panel === 'settings'}{@render settingsContents()}{:else if panel === 'cloud'}{@render cloudContents()}{:else}{@render githubContents()}{/if}
          {#if message}<StorageNotice error={message} />{/if}
        </div>
      {:else}
      {#snippet panelContents()}
      <div bind:this={panelElement}>
        {#if panel}
          <div class="panel-controls"><Action label={`close ${panel === 'settings' ? 'app settings' : panel === 'configure' ? `configure ${resourceType}` : panel === 'selection' ? `config ${itemCount(selection?.length ?? 0)}` : panel}`} onSelect={() => { panel = null; }} /></div>
        {/if}
        {#if panel === 'configure' && current}
          <section class="panel" aria-labelledby="configure-heading">
            <h2 id="configure-heading">configure {resourceType}</h2>
            {#if current.missing}
              <p class="notice">{current.name} is missing. its links and place in Notework are preserved.</p>
              {#if current.storage === 'local'}<Action label={`reconnect ${current.name}`} onSelect={reconnectMissing} disabled={busy || loading} />{/if}
            {/if}
            {#if unavailableGitHub.has(current.sourceId)}
              <p class="notice">this GitHub resource is unavailable because its connection needs attention.</p>
              <Action label={`reconnect ${current.name}`} onSelect={() => { void reconnectGitHub(current!.sourceId); }} disabled={busy || loading} />
            {/if}
            {#if current.kind === 'directory' && !current.missing}
              <ToolHelp label="refresh folder" text={toolHelp.refresh}><Action label="refresh folder" onSelect={refreshFolder} disabled={busy || loading} /></ToolHelp>
            {/if}
            {#if needsPermission}
              <ToolHelp label={`reconnect ${source!.handle.name}`} text={toolHelp.reconnect}><Action label={`reconnect ${source!.handle.name}`} onSelect={() => reconnect(source!.id)} disabled={busy || loading} /></ToolHelp>
            {/if}
            {#if githubRoot}
              <ToolHelp label="GitHub repositories" text={toolHelp.github}><Action label="GitHub repositories" onSelect={() => togglePanel('github')} disabled={busy || loading} /></ToolHelp>
            {:else if cloudRoot}
              <Action label={`${storageLabel(current.storage)} settings`} onSelect={() => { cloudProvider = current!.storage === 'gdrive' ? 'google' : 'microsoft'; void togglePanel('cloud'); }} disabled={busy || loading} />
            {:else}
              {#if current.googleDoc && !current.missing}
                <ToolHelp label="convert to .ntw" text={toolHelp.convert}><Action label="convert to .ntw" onSelect={askConvert} disabled={busy || loading} /></ToolHelp>
              {/if}
              <ToolHelp label="rename" text={toolHelp.rename(resourceType)}><Action label="rename" onSelect={askRename} disabled={busy || loading || current.missing} /></ToolHelp>
              <ToolHelp label={`delete this ${resourceType}`} text={toolHelp.delete(resourceType)}><Action label={`delete this ${resourceType}`} onSelect={confirmDelete} disabled={busy || !canDeleteCurrent} /></ToolHelp>
            {/if}
            {#if current.kind === 'directory'}
              <ToolHelp label="start multiselect" text={toolHelp.multiselect}><Action label="start multiselect" onSelect={startMultiselect} disabled={busy || loading || choosing} /></ToolHelp>
            {/if}
            {#if !githubRoot && !cloudRoot && !canDeleteCurrent && !current.missing}
              <p class="muted">reconnect this {resourceType} through its containing folder to delete it from Notework.</p>
            {/if}
          </section>
        {:else if panel === 'selection' && selection}
          <section class="panel" aria-labelledby="selection-heading">
            <h2 id="selection-heading">config {itemCount(selection.length)}</h2>
            {#if selection.length}
              <ul class="selection-list">
                {#each selection as node (node.id)}<li>{workspace.label(node)}{node.kind === 'directory' ? '/' : ''}</li>{/each}
              </ul>
            {:else}
              <p class="muted">choose select beside files and folders to add them.</p>
            {/if}
            <ToolHelp label={`relocate ${itemCount(selection.length)}`} text={toolHelp.relocateSelection}><Action label={`relocate ${itemCount(selection.length)}`} onSelect={relocateSelection} disabled={busy || choosing || !canRelocateSelection} /></ToolHelp>
            <ToolHelp label={`delete ${itemCount(selection.length)}`} text={toolHelp.deleteSelection}><Action label={`delete ${itemCount(selection.length)}`} onSelect={confirmDeleteSelection} disabled={busy || !canDeleteSelection} /></ToolHelp>
            <ToolHelp label="clear selection" text={toolHelp.clearSelection}><Action label="clear selection" onSelect={() => { selection = []; }} disabled={busy || !selection.length} /></ToolHelp>
            <ToolHelp label="end multiselect" text={toolHelp.endMultiselect}><Action label="end multiselect" onSelect={endMultiselect} disabled={busy} /></ToolHelp>
            {#if selection.length && !canDeleteSelection}
              <p class="muted">some selected items must be reconnected through their containing folder before they can be deleted.</p>
            {/if}
          </section>
        {:else if panel === 'github'}
          {@render githubContents()}
        {:else if panel === 'cloud'}
          {@render cloudContents()}
        {/if}
      </div>
      {/snippet}
      <nav aria-label="state navigation">
        <!-- Tools read as one horizontal stream; the outline of files and folders stays a vertical list below. -->
        <TreeEditor bind:this={navEditor} root={navTree} selected={currentId} view={currentId} reroot ordered={false} label="files" bind:moving={navMoving} bind:relocating={navRelocating} bind:relocating_name={navRelocatingName}
          move_tool={!!current && !current.missing && !githubRoot && !cloudRoot && !selection && !choosing} disabled={busy || loading} can_enter={navCanEnter} can_drag={navCanDrag}
          name={(item) => item.node ? item.node.name + (item.node.kind === 'directory' ? '/' : '') : dropLabel(item.id)}
          onselect={(id) => { void navigate(id); }} onmove={moveNav}>
          {#snippet tools()}
            <Action label="search" onSelect={() => { searchMenu = true; }} disabled={loading || busy} />
            <Action label="window management" iconOnly onSelect={() => windowPanes.manage(paneTab ?? HOST_TAB)} disabled={loading}><Icon name="window-split" /></Action>
            {#if selection}
              <Menu label={`config ${itemCount(selection.length)}`} open={panel !== null} disabled={(busy || loading || choosing) && panel === null}
                onopen={() => { void togglePanel('selection'); }} onclose={() => { panel = null; }}>
                {#snippet children()}{@render panelContents()}{/snippet}
              </Menu>
            {:else if current}
              <Menu label={`configure ${resourceType}`} open={panel !== null && panel !== 'history'} disabled={(busy || loading) && panel === null}
                onopen={() => { void togglePanel('configure'); }} onclose={() => { panel = null; }}>
                {#snippet children()}{@render panelContents()}{/snippet}
              </Menu>
              {#if fileHistory && !choosing}
                <Menu label="file history" open={panel === 'history'} disabled={(busy || loading) && panel === null}
                  onopen={() => { panel = 'history'; }} onclose={() => { if (panel === 'history') panel = null; }}>
                  {#snippet children()}{#key current!.uri}<FileHistory history={fileHistory!} name={current!.name} {wrapLines} />{/key}{/snippet}
                </Menu>
              {/if}
              {#if current.kind === 'directory'}
                <Action label="+ file/folder" onSelect={startCreating} disabled={loading || busy || !canCreateHere} />
              {/if}
            {:else}
              <Action label="open assistant" onSelect={openAssistant} disabled={busy || loading} />
              {#if diary.config.installed}<Action label="diary" onSelect={openDiary} disabled={busy || loading || choosing} />{/if}
              <Action label="app settings" onSelect={() => { void showSettings(null); }} disabled={busy || loading} />
              <Action label="+ file/folder" onSelect={startCreating} disabled={loading || busy || !canCreateHere} />
            {/if}
          {/snippet}
          {#snippet up()}
            <!-- Rows dragged by the mouse land here too: .. is the way up itself, home is marked. -->
            <div data-tree-target={ROOT}><Action label="home" iconOnly onSelect={() => navigate(ROOT)} disabled={busy || loading} dropFolder={ROOT} dropActive={dropHover === ROOT}>
              <svg class="action-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path d="m3 11 9-8 9 8" /><path d="M5 10v11h14V10" /><path d="M9 21v-7h6v7" />
              </svg>
            </Action></div>
            <Action label=".." onSelect={() => navigate(parentId(current!))} disabled={busy || loading}
              dropFolder={parentId(current!)} dropActive={dropHover === parentId(current!)} />
          {/snippet}
          {#snippet find()}
            <!-- While relocating: find the destination, or make one. -->
            <Action label="search" onSelect={() => { searchMenu = true; }} disabled={loading || busy} />
            {#if !current || current.kind === 'directory'}<Action label="+ file/folder" onSelect={startCreating} disabled={loading || busy || !canCreateHere} />{/if}
          {/snippet}
          {#snippet row(item, info)}
            <!-- The outline's top is the current place, which the page shows below. -->
            {#if item.node && info.depth > 1}
              {@const node = item.node}
              {@const folder = deeperParent.get(node.id)}
              {@const label = node.name + (node.kind === 'directory' ? '/' : '')}
              <!-- Deeper entries show their name; their action names the folder they are in. -->
              <div class="action" class:missing-resource={node.missing} data-action={folder ? `${label} in ${folder.name}/` : label}>
                <Control onclick={() => { void navigate(node.id); }} disabled={busy || loading}>{label}{#if folder}<span class="visually-hidden"> in {folder.name}/</span>{/if}</Control>
              </div>
            {:else if item.node && info.depth > 0}
            {@const node = item.node}
          {#if linking}
            <div class="file-navigation-row">
              <Action label="choose" onSelect={() => chooseLinkTarget(node)} disabled={busy || loading || node.id === (linkOrigin?.id ?? ROOT)} />
              <Action label={entryLabel(node)} missing={node.missing} unavailable={unavailableGitHub.has(node.sourceId)} onSelect={() => navigate(node.id)} disabled={busy || loading}
                dropFolder={node.kind === 'directory' ? node.id : undefined} dropActive={node.kind === 'directory' && dropHover === node.id} />
            </div>
          {:else if folderPick && node.kind === 'directory'}
            <div class="file-navigation-row">
              <Action label="choose" onSelect={() => finishFolderPick(node)} disabled={busy || loading} />
              <Action label={entryLabel(node)} missing={node.missing} unavailable={unavailableGitHub.has(node.sourceId)} onSelect={() => navigate(node.id)} disabled={busy || loading} />
            </div>
          {:else if assistantPick && node.kind === 'directory'}
            <div class="file-navigation-row">
              <Action label="choose" onSelect={() => chooseAssistantFolder(node)} disabled={busy || loading} />
              <Action label={entryLabel(node)} missing={node.missing} unavailable={unavailableGitHub.has(node.sourceId)} onSelect={() => navigate(node.id)} disabled={busy || loading} />
            </div>
          {:else if !choosing && selection}
            <div class="file-navigation-row" class:selected={selectedIds.has(node.id)}>
              <Action label={selectedIds.has(node.id) ? 'unselect' : 'select'} onSelect={() => toggleSelected(node)} disabled={busy || loading} />
              <Action label={node.name + (node.kind === 'directory' ? '/' : '')} missing={node.missing} unavailable={unavailableGitHub.has(node.sourceId)} onSelect={() => navigate(node.id)} disabled={busy || loading}
                dropFolder={node.kind === 'directory' ? node.id : undefined} dropActive={node.kind === 'directory' && dropHover === node.id} />
            </div>
          {:else if !choosing && node.kind === 'file' && !node.missing && directChildIds.has(node.id) && (!current || current.kind === 'directory')}
            <div class="file-navigation-row">
              <Action label="open" onSelect={() => { void openNode(node); }} disabled={busy || loading} />
              <Action label={entryLabel(node)} missing={node.missing} unavailable={unavailableGitHub.has(node.sourceId)} onSelect={() => navigate(node.id)} disabled={busy || loading} />
            </div>
          {:else if !choosing && node.kind === 'directory' && directChildIds.has(node.id) && mainFiles.has(node.id)}
            {@const main = mainFiles.get(node.id)!}
            <div class="file-navigation-row">
              <Action label="open" onSelect={() => { void openNode(main); }} disabled={busy || loading} />
              <Action label={entryLabel(node)} missing={node.missing} unavailable={unavailableGitHub.has(node.sourceId)} onSelect={() => navigate(node.id)} disabled={busy || loading}
                dropFolder={node.id} dropActive={dropHover === node.id} />
            </div>
          {:else}
            <Action label={entryLabel(node)} missing={node.missing} unavailable={unavailableGitHub.has(node.sourceId)} onSelect={() => navigate(node.id)} disabled={busy || loading}
              dropFolder={node.kind === 'directory' ? node.id : undefined} dropActive={node.kind === 'directory' && dropHover === node.id} />
          {/if}
            {/if}
          {/snippet}
        </TreeEditor>
      </nav>

      {#if loading}<p class="muted" role="status">opening workspace…</p>{/if}
      {#if !supported}
        <p class="notice" role="status">local filesystem access needs Chrome or Edge on HTTPS or localhost. open Notework there to select files and folders from your computer.</p>
      {/if}
      {#if storageMessage}<p class="notice" role="status">{storageMessage}</p>{/if}
      {#if updateInstalled}
        <div class="notice" role="status">
          <p>a newer Notework build is installed. restart to use it.</p>
          <Action label="restart" onSelect={() => { void restartNativeUpdate(); }} disabled={busy} />
        </div>
      {/if}
      {#if githubError && panel !== 'github'}<StorageNotice error={githubError} role="status" />{/if}
      {#if message}<StorageNotice error={message} />{/if}

      <section class="state-display" class:drop-active={dropHover !== undefined && dropHover === dropFallback} aria-label="current state" tabindex="-1" bind:this={displayElement}>
        {#if current}
          <h1 aria-label={current.name + (current.kind === 'directory' ? '/' : '')}>
            {#if current.kind === 'file' && !choosing && !current.missing}
              <span data-action="open"><Control onclick={() => openFile()} disabled={busy || loading}>open: {current.name}</Control></span>
              {#if /\.ora$/i.test(current.name)}<Action label="open as visual document" onSelect={() => { void openAsVisual(); }} disabled={busy || loading} />{/if}
            {:else}{current.name}{current.kind === 'directory' ? '/' : ''}{/if}
          </h1>
          <p class="path">{workspace.label(current)} · {current.storage === 'local' ? 'computer' : storageLabel(current.storage)} · {current.kind === 'directory' ? 'folder' : 'file'}</p>
          {#if linking && current.id !== linkOrigin?.id}
            <Action label="choose" onSelect={() => chooseLinkTarget(current!)} disabled={busy || loading} />
          {/if}
          {#if current.missing}
            <p class="notice">this {resourceType} is missing. open configure {resourceType} to reconnect it or delete its saved connection.</p>
          {:else if unavailableGitHub.has(current.sourceId)}
            <p class="notice">this GitHub resource is unavailable. open configure {resourceType} to reconnect its token or delete the resource.</p>
          {:else if current.kind === 'file' && !choosing}
            {#key `${current.uri}:${githubPullRevision}`}
              <FilePreview {workspace} node={current} {wrapLines} {prettyFontSize} {prettyMargin} {showLineNumbers}
                onOpen={openFile} onOpenReference={(id, location) => { void workspace.node(id).then((node) => openNode(node, location)).catch((error) => { message = error; }); }} disabled={busy || loading} />
            {/key}
          {:else if current.kind === 'directory'}
            <p class="muted">{children.length} direct {children.length === 1 ? 'child' : 'children'} · {edges.length} reachable {edges.length === 1 ? 'state' : 'states'}</p>
          {/if}
        {:else}
          <h1>home</h1>
          {#if assistantPick === 'scope'}<Action label="choose home" onSelect={() => chooseAssistantFolder(null)} disabled={busy || loading} />
          {:else if folderPick?.allowHome}<Action label="choose home" onSelect={() => finishFolderPick(null)} disabled={busy || loading} />{/if}
          <p class="path">virtual folder · {edges.length} {edges.length === 1 ? 'item' : 'items'} from connected sources</p>
        {/if}
      </section>
      {/if}
      {/if}
    </main>
  </Document>
  </WindowStage>
  <dialog use:dialogShortcuts class="local-picker editor-exit" bind:this={renameDialog} aria-labelledby="rename-title"
    oncancel={(event) => { if (busy) event.preventDefault(); }}>
    <h2 id="rename-title">rename {renameTarget?.kind === 'directory' ? 'folder' : 'file'}</h2>
    <form bind:this={renameForm} use:submitOnEnter onsubmit={(event) => { event.preventDefault(); void renameCurrent(); }}>
      <label class="field">new name <input bind:value={() => renameName, (value) => {
        renameName = stripFilenameEditingArtifacts(value); renameError = '';
      }} required maxlength="255" disabled={busy || loading} /></label>
      {#if renameError}<StorageNotice error={renameError} />{/if}
      <div class="editor-controls">
        <Control onclick={() => renameForm.requestSubmit()} disabled={busy || loading}>rename and update links</Control>
        <Control exit aria-label="cancel" onclick={() => renameDialog.close()} disabled={busy || loading} />
      </div>
    </form>
  </dialog>
  <dialog use:dialogShortcuts class="local-picker editor-exit" bind:this={relocateDialog} aria-labelledby="relocate-heading"
    onclose={() => { if (!busy) endDrop(); }}
    oncancel={(event) => { if (busy) event.preventDefault(); }}>
    {#if relocateTargets.length > 1}
      <h2 id="relocate-heading">relocate {itemCount(relocateTargets.length)} to {storageLabel(relocateDestination?.storage ?? homeStorage)}?</h2>
      <p class="muted">items from other storage are created in {storageLabel(relocateDestination?.storage ?? homeStorage)} at {relocateDestination ? workspace.label(relocateDestination) : 'home'}, with all their contents, then the originals are deleted.</p>
    {:else}
      <h2 id="relocate-heading">relocate {relocateTarget?.kind === 'directory' ? 'folder' : 'file'} to {storageLabel(relocateDestination?.storage ?? homeStorage)}?</h2>
      <p class="muted">this creates “{relocateTarget?.name}”{relocateTarget?.kind === 'directory' ? ' and all its contents' : ''} in {storageLabel(relocateDestination?.storage ?? homeStorage)} at {relocateDestination ? workspace.label(relocateDestination) : 'home'}, then deletes the original from {storageLabel(relocateTarget?.storage ?? homeStorage)}.</p>
    {/if}
    <div class="editor-controls">
      <Control onclick={() => relocateDialog.close()} disabled={busy || loading}>no</Control>
      <Control onclick={finishRelocate} disabled={busy || loading}>yes</Control>
    </div>
  </dialog>
  <dialog use:dialogShortcuts class="local-picker editor-exit" bind:this={convertDialog} aria-labelledby="convert-heading"
    oncancel={(event) => { if (busy) event.preventDefault(); }}>
    <h2 id="convert-heading">convert {convertTarget?.name}?</h2>
    <p class="muted">this puts an ordinary .ntw file with the same name and text in place of the Google Doc, and moves the Google Doc to your Google Drive trash. images, comments, headers, fonts, version history and sharing stay only in the trashed document.</p>
    {#if convertError}<StorageNotice error={convertError} />{/if}
    <div class="editor-controls">
      <Control exit aria-label="cancel" onclick={() => convertDialog.close()} disabled={busy || loading} />
      <Control onclick={convertCurrent} disabled={busy || loading}>convert to .ntw</Control>
    </div>
  </dialog>
  <dialog use:dialogShortcuts class="local-picker editor-exit" bind:this={deleteDialog} aria-labelledby="delete-heading"
    onclose={() => { deleteTarget = null; }} oncancel={(event) => { if (busy) event.preventDefault(); }}>
    <h2 id="delete-heading">delete {deleteTarget?.name}?</h2>
    <p class="muted">{deleteTarget?.missing ? 'this removes the missing resource and its saved links from Notework.' : deleteTarget?.kind === 'directory' ? 'this permanently deletes the folder and everything inside it.' : 'this permanently deletes the file.'}</p>
    <div class="editor-controls">
      <Control exit aria-label="cancel" onclick={() => deleteDialog.close()} disabled={busy || loading} />
      <Control onclick={deleteCurrent} disabled={busy || loading}>delete {deleteTarget?.kind === 'directory' ? 'folder' : 'file'}</Control>
    </div>
  </dialog>
  <dialog use:dialogShortcuts class="local-picker editor-exit" bind:this={deleteManyDialog} aria-labelledby="delete-many-heading"
    oncancel={(event) => { if (busy) event.preventDefault(); }}>
    <h2 id="delete-many-heading">delete {itemCount(selection?.length ?? 0)}?</h2>
    <p class="muted">this permanently deletes {selection?.length === 1 ? `“${selection[0].name}”` : 'the selected files and folders'}{selection?.some((node) => node.kind === 'directory') ? ', including everything inside the folders' : ''}.</p>
    <div class="editor-controls">
      <Control exit aria-label="cancel" onclick={() => deleteManyDialog.close()} disabled={busy || loading} />
      <Control onclick={deleteSelection} disabled={busy || loading}>delete {itemCount(selection?.length ?? 0)}</Control>
    </div>
  </dialog>
  <dialog use:dialogShortcuts class="local-picker editor-exit" bind:this={openDialog} aria-labelledby="open-heading"
    oncancel={(event) => { event.preventDefault(); if (!busy) skipOpen(); }}>
    {#if opens[0]}
      {@const request = opens[0]}
      {@const name = request.path.replace(/[/\\]+$/, '').split(/[/\\]/).at(-1) || request.path}
      <h2 id="open-heading">add “{name}” to home?</h2>
      <p class="muted">{request.path}</p>
      <p class="muted">this {request.kind === 'directory' ? 'folder' : 'file'} is not in Notework yet. add it to keep it in home, or {request.kind === 'directory' ? 'open' : 'edit'} it only now: Notework can no longer read it once you leave it.</p>
      <div class="editor-controls">
        <Control onclick={() => answerOpen(true)} disabled={busy || loading}>add to home</Control>
        <Control onclick={() => answerOpen(false)} disabled={busy || loading}>{request.kind === 'directory' ? 'open only' : 'edit only'}</Control>
        <Control exit aria-label="cancel" onclick={skipOpen} disabled={busy} />
      </div>
    {/if}
  </dialog>
  <dialog use:dialogShortcuts class="local-picker editor-exit" bind:this={dropDialog} aria-labelledby="drop-heading"
    onclose={() => { pendingDrop = undefined; }} oncancel={(event) => { if (busy) event.preventDefault(); }}>
    <h2 id="drop-heading">allow Notework to edit {pendingDrop?.target.name}/?</h2>
    <p class="muted">copying {pendingDrop?.items.length === 1 ? `“${pendingDrop.items[0].name}”` : `${pendingDrop?.items.length ?? 0} items`} into this folder on your computer needs permission to change it.</p>
    <div class="editor-controls">
      <Control exit aria-label="cancel" onclick={() => dropDialog.close()} disabled={busy || loading} />
      <Control onclick={allowDrop} disabled={busy || loading}>allow and copy</Control>
    </div>
  </dialog>
  <dialog use:dialogShortcuts class="local-picker editor-exit" bind:this={approvalDialog} aria-labelledby="agent-approval-heading"
    oncancel={(event) => { event.preventDefault(); approvals[0]?.answer(false); }}>
    {#if approvals[0]}
      {@const { request } = approvals[0]}
      <h2 id="agent-approval-heading">allow {request.profile} to {request.action}?</h2>
      <p class="muted">{request.summary}</p>
      <p class="muted">an agent asked through the agent gateway. unanswered requests are denied after {APPROVAL_SECONDS} seconds.{approvals.length > 1 ? ` ${approvals.length - 1} more waiting.` : ''}</p>
      <div class="editor-controls">
        <Control onclick={() => approvals[0]?.answer(false)}>deny</Control>
        <Control onclick={() => approvals[0]?.answer(true)}>allow</Control>
      </div>
    {/if}
  </dialog>
  {#if dropHover !== undefined}<aside class="drop-hint" aria-live="polite">drop to copy into {dropLabel(dropHover)}</aside>{/if}
  <AppKeyboard enabled={virtualKeyboard} choice={keyboardChoice} />
  <!-- Sync stays silent while editing; nav mode shows progress because the app may be closed from there. -->
  {#if !(editing && current)}<GitHubSyncProgress />{/if}
  {#if heldModifier && !globalSearch && !contentSearch && !tagSearch && !searchMenu}<aside class="modifier-hints" aria-label="Command and Control shortcuts">C · copy &nbsp; V · paste &nbsp; F · search text in folder children &nbsp; P · search file in folder children &nbsp; Shift+F · search text in all files &nbsp; Shift+P · search file in all files &nbsp; S · {editing ? 'save' : 'search tags in all files'}{#if !editing} &nbsp; Shift+S · search tags in folder children{/if}{#if isNativeApp()} &nbsp; T · new tab &nbsp; Shift+T · new window{/if}</aside>{/if}
  {#if searchMenu}<SearchMenu onChoose={beginSearch} onClose={closeSearchMenu} />{/if}
  {#if contentSearch && contentIndex}<ContentSearchDialog {workspace} index={contentIndex} from={searchFrom}
    label={searchLabel} {graphRevision}
    onOpen={async (node, position) => {
      if (editing && !await activeEditor?.saveForNavigation()) throw new Error('save could not finish. exit search to resolve the editor’s save message.');
      editing = false;
      await navigate(node.id);
      if (currentId === node.id) {
        contentSearch = false;
        if (!choosing) await openFile({ kind: 'text', position });
      }
    }} onClose={() => { contentSearch = false; }} />{/if}
  {#if tagSearch && contentIndex}<TagSearch {workspace} index={contentIndex} from={searchFrom}
    label={searchLabel} everywhere={searchEverywhere} {graphRevision}
    onOpen={async (node, position) => {
      if (editing && !await activeEditor?.saveForNavigation()) throw new Error('save could not finish. exit search to resolve the editor’s save message.');
      editing = false;
      await navigate(node.id);
      if (currentId === node.id) {
        tagSearch = false;
        if (!choosing) await openFile({ kind: 'text', position });
      }
    }} onClose={() => { tagSearch = false; }} />{/if}
  {#if globalSearch}<GlobalSearch {workspace} from={searchFrom} everywhere={searchEverywhere} scopeLabel={searchLabel} {graphRevision} relocating={choosing} chooseFiles={linking}
    onChoose={chooseGlobalLocation} onSelect={selectGlobalResult} onClose={() => { globalSearch = false; }} />{/if}
  {#if picking}
    {#if isNativeApp()}
      <NativeFolderBrowser onSelect={add} onCancel={cancelPicking} />
    {:else}
      <LocalPicker onSelect={add} onCancel={cancelPicking} />
    {/if}
  {/if}
  {#if githubConflict}
    <GitHubConflictDialog conflict={githubConflict.conflict} onChoose={finishGitHubConflict} {stylusOnly} autosaveMs={autosaveSeconds * 1000} />
  {/if}
  {#if githubReconnect}
    {@const { id, connection } = githubReconnect}
    <GitHubReconnectDialog {connection} onSave={(token) => updateGitHubToken(id, token)} onClose={finishGitHubReconnect} />
  {/if}
</Keyflow>

{#snippet settingsContents()}
  {#if settingsSection}
    {@const section = settingsSections.find((item) => item.id === settingsSection)!}
    <div class="settings-controls">
      <Action label={settingsBack} keys={relocateTarget || navMoving ? undefined : 'esc'} onSelect={() => { void showSettings(settingsParent, settingsSection); }} />
      <Action label="close app settings" onSelect={() => { void closeSettings(); }} />
    </div>
    <section class="panel" aria-labelledby="settings-heading">
      <h1 id="settings-heading">{section.label}</h1>
      <p class="muted">{section.description}</p>
      {#if settingsSection === 'sources'}
        {#if isNativeApp() || supported}
          <Action label="local filesystem" onSelect={() => { panel = null; picking = true; }} disabled={!supported || loading || busy} />
        {/if}
        <Action label="GitHub" onSelect={() => { void showGitHubSettings(); }} disabled={loading || busy} />
        <Action label="Google Drive" onSelect={() => { void showCloudSettings('google'); }} disabled={loading || busy} />
        <Action label="OneDrive" onSelect={() => { void showCloudSettings('microsoft'); }} disabled={loading || busy} />
        {#if isNativeApp()}
          <p class="muted">native storage · new items at home are saved in Notework’s own folder on this device.</p>
        {:else if capacity}
          <p class="muted">native storage · {(capacity.usage / 1048576).toFixed(1)} MB used · {(capacity.quota / 1073741824).toFixed(1)} GB estimated quota · {capacity.persistent ? 'persistent storage' : 'best-effort storage'}</p>
        {/if}
        {#if storageStatus}<p class="muted" role="status">{storageStatus}</p>{/if}

        <h2>root transitions</h2>
        {#if !rootIds.length}<p class="muted">home has no items. connect a source here or create an item from home.</p>{/if}
        {#each rootIds as id (id)}
          <div class="config-row"><span>{label(id)}</span><Control class="small-button" onclick={() => remove(ROOT, id)} aria-label={`remove ${label(id)} from root`}>remove from root</Control></div>
        {/each}
        <p class="muted">removing a transition never deletes the original file or folder.</p>

        {#if connectedSources.length}
          <h2>connected sources</h2>
          <div class="source-list">
            {#each connectedSources as grant (grant.id)}
              <div class="config-row"><span>{grant.handle.name} · {grant.storage !== 'local' ? storageLabel(grant.storage ?? 'local') : permissions[grant.id] === 'granted' ? 'read access granted' : 'needs permission'}</span></div>
              {#if grant.storage === 'local' && permissions[grant.id] !== 'granted'}
                <Action label={`reconnect ${grant.handle.name}`} onSelect={() => reconnect(grant.id)} disabled={busy || loading} />
              {/if}
              {#if !rootIds.includes(nodeId(grant.id))}
                <Control class="small-button config-row" onclick={() => { workspace.link(ROOT, nodeId(grant.id)); void persist(); }}>add {grant.handle.name} to root</Control>
              {/if}
            {/each}
          </div>
        {/if}
        {#if appStorage}
          <h2>introduction</h2>
          <p class="muted">{INTRODUCTION} explains navigation, file types, and connecting agents. restore it at home if you deleted it.</p>
          <Action label="restore introduction" onSelect={() => { void restoreIntroduction(); }} disabled={busy || loading} />
        {/if}
        <NtwConversion {workspace} editing={editing && current ? current.id : undefined} disabled={busy || loading}
          onRenamed={async (remap) => { followMove(remap); await refresh(); }} />
      {:else if settingsSection === 'extensions'}
        <ExtensionSettings {workspace} pickFolder={pickFolder} />
      {:else if settingsSection === 'appearance'}
        <ChoiceMenu label="color theme" value={themeChoice} choices={themeChoices.map((id) => ({ id, label: id }))}
          onchange={(value) => chooseTheme(value as ThemeChoice)} />
        <Action label="smaller type" onSelect={() => min_box.set(Math.max(24, min_box.value - 4))} />
        <Action label="larger type" onSelect={() => min_box.set(Math.min(72, min_box.value + 4))} />
        <ChoiceMenu label="app font" value={fonts.choices.app} choices={fonts.menu('app')}
          onchange={(value) => fonts.choose('app', value)} />
        {@render fontLibrary()}
      {:else if settingsSection === 'date-time' || settingsSection === 'time-zone' || settingsSection === 'time-format'}
        <DateTimeSettings section={settingsSection} onSection={(section) => { void showSettings(section, settingsSection); }} />
      {:else if settingsSection === 'keyboard'}
        <Action label={`key labels: ${keypath_visibility.visible ? 'shown' : 'hidden'}`} onSelect={() => keypath_visibility.toggle()} />
        <p class="muted">shown by default on computers and hidden on phones and tablets. key colors stay, and shortcuts keep working while labels are hidden.</p>
        <ChoiceMenu label="shortcut input space" value={shortcutAlphabet}
          choices={[{ id: 'alphanumeric', label: 'Alphanumeric (A–Z, 0–9)' }, { id: 'letters', label: 'letters (A–Z)' }]}
          onchange={(value) => {
            shortcutAlphabet = value;
            set_available_keys(value === 'letters' ? key_presets.letters : key_presets.alphanumeric);
            try { localStorage.setItem('notework:shortcut-alphabet', value); } catch { /* Session only. */ }
          }} />
        <Action label={`virtual keyboard: ${virtualKeyboard ? 'on' : 'off'}`} onSelect={() => {
          virtualKeyboard = !virtualKeyboard; saveAppearancePreference('notework:virtual-keyboard', virtualKeyboard);
        }} />
        <ChoiceMenu label="virtual keyboard layout" value={keyboardChoice} choices={keyboardChoices}
          onchange={(value) => {
            if (!isKeyboardChoice(value)) return;
            keyboardChoice = value;
            try { localStorage.setItem('notework:keyboard-layout', value); } catch { /* Session only. */ }
          }} />
        <p class="muted">off by default. when enabled, use the selected Keyflow keyboard instead of the system text keyboard. flick alpha supports directional gestures during text editing.</p>
        <p class="muted">use the colored key labels (when shown) or click a button. Tab and Enter also work. scrolling is native.</p>
      {:else if settingsSection === 'text-editor'}
        <ChoiceMenu label="text editor font" value={fonts.choices.editor} choices={fonts.menu('editor')}
          onchange={(value) => fonts.choose('editor', value)} />
        {@render fontLibrary()}
        <Action label={`line numbers: ${showLineNumbers ? 'on' : 'off'}`} onSelect={() => {
          showLineNumbers = !showLineNumbers; saveAppearancePreference('notework:line-numbers', showLineNumbers);
        }} />
        <Action label={`line index mod 4: ${showLineIndex ? 'on' : 'off'}`} onSelect={() => {
          showLineIndex = !showLineIndex; saveAppearancePreference('notework:line-index', showLineIndex);
        }} />
        <p class="muted">zero-based line index in spare margins: gray/gray = 0, transparent/gray = 1, gray/transparent = 2, transparent/transparent = 3.</p>
        <Action label={`Vim mode: ${vimMode ? 'on' : 'off'}`} onSelect={() => {
          vimMode = !vimMode;
          saveAppearancePreference('notework:vim-mode', vimMode);
        }} />
        <Action label={`navigate with physical key: ${vimNavigatePhysical ? 'on' : 'off'}`} onSelect={() => {
          vimNavigatePhysical = !vimNavigatePhysical;
          saveAppearancePreference('notework:vim-navigate-physical', vimNavigatePhysical);
        }} />
        <p class="muted">on by default. Vim commands follow their familiar physical key positions; inserted text, searches, and character targets such as f + ê use committed text from the active language or input method.</p>
        <Action label={`wrap long lines: ${wrapLines ? 'on' : 'off'}`} onSelect={() => {
          wrapLines = !wrapLines;
          saveAppearancePreference('notework:wrap-lines', wrapLines);
        }} />
        <Action label={`pretty font sizing: ${prettyFontSize ? 'on' : 'off'}`} onSelect={() => {
          prettyFontSize = !prettyFontSize;
          saveAppearancePreference('notework:pretty-font-size', prettyFontSize);
        }} />
        <Action label={`pretty margin: ${prettyMargin ? 'on' : 'off'}`} onSelect={() => {
          prettyMargin = !prettyMargin;
          saveAppearancePreference('notework:pretty-margin', prettyMargin);
        }} />
      {:else if settingsSection === 'image-editor'}
        <Action label={`draw with only physical stylus: ${stylusOnly ? 'enabled' : 'disabled'}`} onSelect={() => {
          stylusOnly = !stylusOnly;
          saveAppearancePreference('notework:stylus-only', stylusOnly);
        }} />
        <h2>brush slots</h2>
        <label class="field"><span>brush slots on the drawing toolbar (1–{MAX_BRUSH_SLOTS})</span>
          <input type="number" min="1" max={MAX_BRUSH_SLOTS} step="1" value={brushSlotSettings.count}
            onchange={(event) => { setBrushSlotCount(event.currentTarget.value); event.currentTarget.value = String(brushSlotSettings.count); }} />
        </label>
        <p class="muted">default: {DEFAULT_BRUSH_SLOTS}. each slot is its own brush: color, brush type, size and opacity, kept on this device. choose a slot again for its settings.</p>
      {:else if settingsSection === 'saving'}
        <h2>autosave</h2>
        <label class="field"><span>autosave at most every (seconds)</span>
          <input type="number" min={MIN_AUTOSAVE_SECONDS} step="1" value={autosaveSeconds}
            oninput={(event) => updateAutosaveInterval(event.currentTarget)} />
        </label>
        <p class="muted">default: {DEFAULT_AUTOSAVE_SECONDS} seconds. exit saves first and queues GitHub sync in the background. local files may ask for write access when you exit.</p>
        <h2>GitHub updates</h2>
        <label class="field"><span>GitHub check interval (seconds)</span>
          <input type="number" min="1" step="any" value={githubPollSeconds} oninput={(event) => updateGitHubInterval(event.currentTarget)} />
        </label>
        <p class="muted">default: 4 seconds. checks pause while offline or the app is hidden. unchanged repositories use conditional requests; rate limits pause checks automatically. open drafts are preserved.</p>
        <p class="muted">Google Drive and OneDrive folders check for changes at most every 30 seconds, or at this interval when it is longer.</p>
      {:else if settingsSection === 'agents'}
        <AgentSettings {workspace} {graphRevision} />
      {:else if settingsSection === 'models'}
        <ModelConnections {workspace} onChanged={() => { graphRevision++; }} />
      {:else if settingsSection === 'export'}
        <p class="muted" id="pdf-margin-units">each side defaults to 1 min-box. set 0 for no margin; fractions are allowed.</p>
        {#each pdfMarginSides as side}
          <label class="field"><span>{side} margin (min-box)</span>
            <input type="number" min="0" step="any" value={pdfMargins[side]} aria-describedby="pdf-margin-units"
              oninput={(event) => updatePdfMargin(side, event.currentTarget)} />
          </label>
        {/each}
      {/if}
    </section>
  {:else}
    <Action label="close app settings" keys={relocateTarget || navMoving ? undefined : 'esc'} onSelect={() => { void closeSettings(); }} />
    <section class="panel" aria-labelledby="settings-heading">
      <h1 id="settings-heading">app settings</h1>
      {#each settingsSections.filter((section) => !section.parent) as section (section.id)}
        <Action label={section.label} onSelect={() => { void showSettings(section.id); }}>{#if section.icon}&nbsp;<Icon name={section.icon} />{/if}</Action>
      {/each}
      {#if guideIndex === null}
        <Action label="start guide" onSelect={() => goToGuideStep(0)} disabled={busy || loading} />
      {/if}
    </section>
  {/if}
{/snippet}
{#snippet fontLibrary()}
  <h2>fonts</h2>
  <p class="muted">included: Noto Sans (default) and Noto Sans Mono. choose any font installed on this computer, or upload a font file (TTF, OTF, WOFF or WOFF2). uploaded fonts stay on this device.</p>
  <input class="visually-hidden" type="file" accept={FONT_FILE_TYPES} multiple tabindex="-1" aria-hidden="true"
    bind:this={fontInput} onchange={(event) => { void uploadFonts(event.currentTarget); }} />
  <Action label="upload font" onSelect={() => fontInput?.click()} />
  {#if fonts.system === undefined && fonts.canListSystem && !isNativeApp()}
    <Action label="list installed fonts" onSelect={() => { void fonts.listSystem(); }} />
  {:else if fonts.system}
    <p class="muted">{fonts.system.length} installed font{fonts.system.length === 1 ? '' : 's'} listed.</p>
  {:else if !fonts.canListSystem}
    <p class="muted">this browser cannot list installed fonts. use Chrome or the Notework app, or upload a font file.</p>
  {/if}
  {#if fonts.systemStatus}<p class="muted" role="status">{fonts.systemStatus}</p>{/if}
  {#if fontMessage}<p class="muted" role="status">{fontMessage}</p>{/if}
  {#if fonts.uploaded.length}
    <h2>uploaded fonts</h2>
    {#each fonts.uploaded as font (font.id)}
      <div class="config-row" data-uploaded-font={font.name}><span style={`font-family: ${fonts.stack(`uploaded:${font.id}`)}`}>{font.name}</span>
        <Control class="small-button" onclick={() => { void deleteFont(font); }} aria-label={`delete ${font.name}`}>delete</Control></div>
    {/each}
  {/if}
{/snippet}
{#snippet cloudContents()}
  <Action label={current ? `back to configure ${resourceType}` : 'back to link resource'} keys={current || relocateTarget || navMoving ? undefined : 'esc'} onSelect={() => { if (current) void togglePanel('configure'); else void showSettings('sources'); }} disabled={busy || loading} />
  {#key cloudProvider}
    <CloudSettings provider={cloudProvider} sources={cloudSources} {busy} error={cloudError} onLink={linkCloud} onDisconnect={disconnectCloud} />
  {/key}
{/snippet}
{#snippet githubContents()}
  <Action label={current ? `back to configure ${resourceType}` : 'back to link resource'} keys={current || relocateTarget || navMoving ? undefined : 'esc'} onSelect={() => { if (current) void togglePanel('configure'); else void showSettings('sources'); }} disabled={busy || loading} />
  <GitHubSettings sources={githubSources} {busy} error={githubError}
    onConnect={connectGitHub} onLink={linkGitHub} onUpdate={reconnectGitHub} onDisconnect={disconnectGitHub} />
{/snippet}
