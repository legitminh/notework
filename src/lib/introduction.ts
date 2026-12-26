// notework.introduction: the folder every Notework app starts with at home. The person
// may delete it; app settings → link resource → restore introduction adds a fresh copy.
import { appBucket } from './create-asset';
import { writeResourceContent } from './resource-content';
import type { LocalDirectory, LocalFile } from './filesystem';
import { ROOT, type StateNode, type Workspace } from './workspace';
import { COMMANDS_FILE, commandReferenceDocument } from './command-reference';

export const INTRODUCTION = 'notework.introduction';
const ADDED = 'notework:introduction';

const agents = `\\pretty
work with agents
  Notework can let agents such as Claude Code and Codex read and change your notes through a local MCP server. it runs inside the desktop app, listens only on this computer, and answers only while Notework is open.

  turn on the gateway
    open app settings → agent access and turn on the agent gateway.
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

  agent instructions
    when an agent connects, Notework tells it how to work with your notes, what its profile may do, and the \\ commands documents use.
    read them under the profile in app settings → agent access → show agent instructions.
    to add your own notes, choose use … as instructions on a text document there. its text is sent to that agent each time it connects.

  media
    agents can add and replace images, video, audio, and PDF files, and see the images they read.

  tools
    list, read, search, retrieve, metadata, create, write, edit, rename, move, link, unlink, and delete. resources are named by their Notework URI.
    recent calls are listed under each profile in app settings → agent access.
`;

const navigation = `\\pretty
navigation
  every button shows a key path: press its letters to use it, or click it.
  the buttons above the line are tools: search, app settings, and add file/folder.
  the buttons below the line move through your notes.
  in a folder or file's config, the ? beside each option explains what it does. app settings → start guide tours these files and app settings.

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
    \\page[https://…] shows an online page, image, video, or audio instead, and \\pngpage[https://…] shows an online image as a page. online resources are read-only: you can view them but not edit them.

  more
    Cmd/Ctrl+T opens a new tab showing what this one shows. Cmd/Ctrl+Shift+T opens another window at home.
    in a terminal, notework [path] opens a file or folder in the app.

next: [[notework.tutorial.filetypes.ntw]]
`;

const filetypes = `\\pretty
file types
  text files
    Notework text files end in .ntw, like this one. any other text file (.txt, code, and more) opens too.
    a new text file gets .ntw unless its name already has a type, such as notes.md.
    \\pretty on its own line turns indented lines into an outline: a line becomes a heading when the next line is more indented. \\unpretty turns it off.
    \\alpha and other shorthands show as symbols, and [[links]] connect files.
    \\visual[a file] shows an image or drawing inside the text, sized with \\width and \\height, or placed inline with \\inline.
    every command is listed in [[notework.commands.ntw]] at the top of notework.introduction.

  markdown files (.md)
    headings (#), bold, italic, code, quotes, lists, and links show formatted while you write.
    the syntax shows again on the line you are editing.

  drawings
    .svg files open as drawings. draw… in a text file adds a drawing inside it.

  images
    PNG, JPEG, HEIC, and ORA files open in the image editor.

  visual documents and page folders
    a visual document is a folder with a .visual file: a canvas with pages and layers.
    a page folder is a folder with a .main.ntw file, opened as one document. .main.ntw has the same name in every page folder: the folder gives it its meaning.

  media
    GIF, WebP, AVIF, and other images, video, audio, and PDF files open read-only: you can view or play them, but not edit them.

  hidden
    other files Notework cannot read as text or media, and .git folders, stay hidden.
`;

const knowledge = `\\pretty
knowledge and retrieval
  visible metadata
    metadata stays in the document text, so the source files can rebuild search and retrieval without a hidden database.
    use \\tag[CS, math] for topics, \\alias[AI, artificial intelligence] for alternate names, and \\summary[a short description] for a retrieval-focused summary.
    \\index[exclude] keeps a document out of assistant retrieval. remove it, or use \\index[include], to include the document again.

  document folders
    a page folder keeps its metadata in its .main.ntw file. a visual document keeps it in its .visual file.
    an ordinary folder has no metadata document until it contains a .main.ntw file.

  search by tag
    open text search and write tag:CS. combine tags with spaces for AND, such as tag:CS tag:math.
    use -tag:draft to exclude a tag. quote a tag containing spaces: tag:"applied math".
    combine filters with literal text: compiler tag:CS -tag:draft.

  agents
    the MCP metadata tool adds and removes tags and aliases, sets summaries, and controls retrieval without making the agent compose or rewrite metadata syntax.
    the retrieve tool returns compact ranked passages with their source URI, visible metadata, and line number.
`;

const assistant = `\\pretty
the built-in assistant
  connect a model
    open app settings → model connections. add as many Ollama, Anthropic, or OpenAI-compatible endpoints as you want and choose a default.
    for Ollama, the usual endpoint is http://127.0.0.1:11434. enter the installed model name exactly, such as qwen3:8b.
    for a cloud or OpenAI-compatible service, use its HTTPS base URL and model name, then add its API key.

  what is saved
    portable connection settings are visible in app.assistant/connections. API keys are referenced there but their values stay in the operating system credential store in the desktop app, or this browser profile in the PWA.
    conversations are ordinary text files in app.assistant/chats. delete, move, search, or export them like other resources.
    the retrieval index is temporary and rebuilds from document text. it is not a second hidden copy of your knowledge.

  ask Notework
    at home, choose open assistant. Notework retrieves compact relevant passages, shows their sources, and sends the question plus those passages to the selected model.
    Ollama stays local when its endpoint is on this computer. a remote model receives the question and retrieved passages named in the assistant status.
    source actions open the cited document. save last answer as knowledge creates an ordinary text file at home with a visible summary.

  external agents
    Codex, Claude Code, and other MCP clients use app settings → agent access instead. the retrieve and metadata tools give them the same compact knowledge access without making them rewrite metadata syntax.
`;

/** The introduction folder's files: names below the folder, then their text. */
const contents: [string[], string][] = [
  [[COMMANDS_FILE], commandReferenceDocument()],
  [['notework.work.with.agent.ntw'], agents],
  [['notework.tutorial', 'notework.tutorial.navigation.ntw'], navigation],
  [['notework.tutorial', 'notework.tutorial.filetypes.ntw'], filetypes],
  [['notework.tutorial', 'notework.tutorial.knowledge.ntw'], knowledge],
  [['notework.tutorial', 'notework.tutorial.assistant.ntw'], assistant]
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
