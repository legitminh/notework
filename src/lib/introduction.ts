// notework.introduction: the folder every Notework app starts with at home. The person
// may delete it; app settings → link resource → restore introduction adds a fresh copy.
import { appBucket } from './create-asset';
import { writeResourceContent } from './resource-content';
import type { LocalDirectory, LocalFile } from './filesystem';
import { ROOT, type StateNode, type Workspace } from './workspace';

export const INTRODUCTION = 'notework.introduction';
const ADDED = 'notework:introduction';

const agents = `\\pretty
work with agents
  Notework can let agents such as Claude Code and Codex read and change your notes through a local MCP server. it runs inside the desktop app, listens only on this computer, and answers only while Notework is open.

  turn on the gateway
    open app settings → agents and turn on the agent gateway.
    the default address is http://127.0.0.1:47821/mcp. you can change the port there.

  make a profile for each agent
    create a profile, such as "claude code". Notework shows its token once: copy it then.
    a profile sets what the agent may do (allow, ask, or never for each action) and which resources it may read or change.
    removed home items, .git folders, and files open in an editor stay out of reach.

  Claude Code
    after creating the profile, use copy command and run it in a terminal:
      claude mcp add --transport http notework http://127.0.0.1:47821/mcp --header "Authorization: Bearer YOUR_TOKEN"
    then start claude and ask it to list your Notework resources.

  Codex
    keep the token in an environment variable, such as NOTEWORK_TOKEN, and add this to ~/.codex/config.toml:
      [mcp_servers.notework]
      url = "http://127.0.0.1:47821/mcp"
      bearer_token_env_var = "NOTEWORK_TOKEN"

  other MCP clients
    any client that speaks MCP over HTTP can connect. open other MCP clients under the new profile for a JSON configuration:
      { "mcpServers": { "notework": { "type": "http", "url": "http://127.0.0.1:47821/mcp",
        "headers": { "Authorization": "Bearer YOUR_TOKEN" } } } }

  tools
    list, read, search, create, write, edit, rename, move, link, unlink, and delete. resources are named by their Notework URI.
    recent calls are listed under each profile in app settings → agents.
`;

const navigation = `\\pretty
navigation
  every button shows a key path: press its letters to use it, or click it.
  the buttons above the line are tools: search, app settings, and create new file/folder.
  the buttons below the line move through your notes.

  home and folders
    home is the folder you start in. it holds the folders and files you added or created.
    open a folder to see what is inside it. .. goes back to its containing folder.
    the house button returns home from anywhere.

  files
    selecting a file shows a preview. open it, or click a point in the preview, to edit from there.
    in the editor, press Esc to reach the toolbar, then exit (Ctrl+Esc) to return.
    files save on their own while you type. Ctrl+S or Cmd+S saves at once.

  history and search
    Cmd/Ctrl+[ goes back and Cmd/Ctrl+] goes forward.
    Cmd/Ctrl+P finds files by name and Cmd/Ctrl+F finds text in this folder.
    add Shift to search everything at home.

  links between files
    write [[a file name]] to link to another file. click the link, or follow it from the editor.
    write \\page[a file name] on its own line to show another file inside this one.

  more
    Cmd/Ctrl+Shift+T opens another window.
    in a terminal, notework [path] opens a file or folder in the app.

next: [[notework.tutorial.filetypes]]
`;

const filetypes = `\\pretty
file types
  text files
    files with no extension, like this one, and any other text file (.txt, code, and more).
    \\pretty on its own line turns indented lines into an outline: a line becomes a heading when the next line is more indented. \\unpretty turns it off.
    \\alpha and other shorthands show as symbols, and [[links]] connect files.

  markdown files (.md)
    headings (#), bold, italic, code, quotes, lists, and links show formatted while you write.
    the syntax shows again on the line you are editing.

  drawings
    .svg files open as drawings. draw… in a text file adds a drawing inside it.

  images
    PNG, JPEG, HEIC, and ORA files open in the image editor.

  visual documents and page folders
    a visual document is a folder with a .visual file: a canvas with pages and layers.
    a page folder is a folder with a .main file, opened as one document.

  hidden
    files Notework cannot read as text or images, and .git folders, stay hidden.
`;

/** The introduction folder's files: names below the folder, then their text. */
const contents: [string[], string][] = [
  [['notework.work.with.agent'], agents],
  [['notework.tutorial', 'notework.tutorial.navigation'], navigation],
  [['notework.tutorial', 'notework.tutorial.filetypes'], filetypes]
];

/** Whether the introduction was already added once (then it is only restored on request). */
export function introductionAdded() {
  try { return localStorage.getItem(ADDED) === 'added'; }
  catch { return true; }
}

/** Create a fresh introduction folder at home, in native storage. */
export async function addIntroduction(workspace: Workspace): Promise<StateNode> {
  const existing = (await workspace.reachable(ROOT)).nodes;
  if (existing.some((node) => node.name.toLowerCase() === INTRODUCTION)) throw new Error(`${INTRODUCTION} is already at home.`);
  const bucket = await appBucket();
  try {
    const folder = await bucket.directory.getDirectoryHandle(INTRODUCTION, { create: true }) as unknown as LocalDirectory;
    const storage = bucket.location(INTRODUCTION).storage;
    for (const [path, text] of contents) {
      let parent = folder;
      for (const name of path.slice(0, -1)) parent = await parent.getDirectoryHandle(name, { create: true });
      const file = await parent.getFileHandle(path.at(-1)!, { create: true });
      await writeResourceContent(file as LocalFile, storage, [text]);
    }
    const node = await workspace.connect(folder, ROOT, bucket.location(INTRODUCTION));
    try { localStorage.setItem(ADDED, 'added'); } catch { /* It is added again only if storage is unavailable. */ }
    return node;
  } catch (error) {
    await bucket.discard().catch(() => {});
    throw error;
  }
}
