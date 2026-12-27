// Notework text files end in .ntw. A page folder's main document is `.main.ntw`: the
// same name in every page folder, read in the context of the folder that holds it.
// Names Notework wrote before .ntw (no extension, or `folder.main`) still open.
import { imageFormat } from './images';
import { mediaKind } from './media';
import { nodeId, type StateNode, type Workspace } from './workspace';

export const NTW = '.ntw';
export const MAIN_FILE = '.main.ntw';

// Real file types, which keep their own extension. Anything else after a name's last
// dot is part of a Notework name (`cs2112.01.intro`, `python.uvicorn.hat`).
const KNOWN = new Set(`ntw md markdown mdx txt text rst adoc org tex bib typ csv tsv json jsonc json5 yaml yml toml ini cfg conf env properties xml html htm xhtml css scss sass less
js mjs cjs jsx ts mts cts tsx vue svelte astro py pyi ipynb r rmd jl java kt kts scala groovy gradle c h cc cpp cxx hpp hh m mm cs fs go rs rb php pl pm lua swift dart
sh bash zsh fish ps1 bat cmd sql graphql gql proto dockerfile makefile mk cmake lock log jsonl ndjson diff patch gitignore gitattributes gitkeep gitmodules editorconfig npmrc nvmrc
prettierrc eslintrc babelrc srt vtt ics vcf svg visual vbrush`.split(/\s+/));

const extension = (name: string) => { const index = name.lastIndexOf('.'); return index < 0 ? '' : name.slice(index + 1).toLowerCase(); };

/** Whether a name already ends in a real file type's extension. */
export const hasKnownExtension = (name: string) => KNOWN.has(extension(name)) || !!imageFormat(name) || !!mediaKind(name);

/** A new text file's name: `.ntw` is added unless the name already says its type. */
export const noteworkName = (name: string) => name && !hasKnownExtension(name) ? name + NTW : name;

/** The name without `.ntw`, as links may write it. */
export const withoutNtw = (name: string) => name.toLowerCase().endsWith(NTW) ? name.slice(0, -NTW.length) : name;

/** A folder's main document: `.main.ntw`, or `folder.main` from before .ntw. */
export const isMainName = (name: string, folder?: string) => name === MAIN_FILE || (folder !== undefined && name === `${folder}.main`);

/** Names a document folder's main file may have, in the order Notework looks for them. */
export const mainNames = (folder: string) => [`${folder}.visual`, MAIN_FILE, `${folder}.main`];

/** The main file of a document folder (page folder or visual document), if it has one. */
export async function findMainFile(workspace: Workspace, folder: StateNode) {
  for (const name of mainNames(folder.name)) {
    try {
      const main = await workspace.node(nodeId(folder.sourceId, [...folder.path, name]));
      if (main.kind === 'file') return main;
    } catch { /* Missing or unreadable: try the next name. */ }
  }
  return undefined;
}

/** A text file Notework names itself, as `base.ntw` or the `base` written before .ntw. */
export async function findTextFile(workspace: Workspace, folder: StateNode, base: string) {
  for (const name of [base + NTW, base]) {
    try { return await workspace.node(nodeId(folder.sourceId, [...folder.path, name])); }
    catch { /* Try the older name. */ }
  }
  return undefined;
}

/** The .ntw name a file should have, or undefined when its name is already right. */
export function convertedName(node: StateNode, folder?: string) {
  if (node.kind !== 'file' || node.drawing || node.media) return undefined;
  if (folder !== undefined && node.name === `${folder}.main`) return MAIN_FILE;
  return hasKnownExtension(node.name) ? undefined : node.name + NTW;
}
