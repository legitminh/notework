// The diary setup form's draft. It lives outside the form, so choosing a folder in nav mode
// (which closes app settings) comes back to the same choices.
import { DEFAULT_AUTOLOG, DEFAULT_BOTLOG, DEFAULT_LONGFORM, DIARY_FOLDER, type DiaryConfig } from '../diary-config.svelte';
import { ROOT, parentId, type Workspace } from '../workspace';

/** A chosen folder; `null` is the default inside extension/diary, created on add. */
export interface FolderChoice { id: string | null; label: string }

const base = DIARY_FOLDER.join('/');
export const defaultLongform = (): FolderChoice => ({ id: null, label: `${base}/${DEFAULT_LONGFORM}` });
export const defaultParent = (): FolderChoice => ({ id: null, label: base });

class DiarySetup {
  open = $state(false);
  longform = $state<FolderChoice[]>([defaultLongform()]);
  autologParent = $state<FolderChoice>(defaultParent());
  autologName = $state(DEFAULT_AUTOLOG);
  botlogParent = $state<FolderChoice>(defaultParent());
  botlogName = $state(DEFAULT_BOTLOG);

  reset() {
    this.longform = [defaultLongform()];
    this.autologParent = defaultParent(); this.autologName = DEFAULT_AUTOLOG;
    this.botlogParent = defaultParent(); this.botlogName = DEFAULT_BOTLOG;
  }

  /** Start from the saved choices, or the defaults when the diary is not added. */
  async load(workspace: Workspace, config: DiaryConfig) {
    this.reset();
    if (!config.installed) return;
    const choice = async (id: string): Promise<FolderChoice | undefined> => {
      if (id === ROOT) return { id, label: 'home' };
      const node = await workspace.node(id).catch(() => undefined);
      return node?.kind === 'directory' ? { id, label: workspace.label(node) } : undefined;
    };
    this.longform = (await Promise.all(config.longform.map(choice))).filter((item): item is FolderChoice => !!item);
    for (const kind of ['autolog', 'botlog'] as const) {
      const id = config[kind];
      const node = id ? await workspace.node(id).catch(() => undefined) : undefined;
      if (node?.kind !== 'directory') continue;
      const parent = await choice(parentId(node));
      if (!parent) continue;
      this[`${kind}Parent`] = parent; this[`${kind}Name`] = node.name;
    }
  }
}
export const diarySetup = new DiarySetup();
