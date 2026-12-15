// The new-user guide: a tour of the introduction's files and of each app settings screen.
// Each step names a place in the app. The person goes there themselves, with the next
// button highlighted, or chooses show me; the step's explanation appears once they arrive.

/** Where a step takes place: home, a resource below notework.introduction, or app settings. */
export type GuidePlace =
  | { kind: 'home' }
  | { kind: 'introduction'; path: string[]; edit?: boolean }
  | { kind: 'settings'; section: string | null };

export interface GuideStep {
  title: string;
  /** How to get there. */
  todo: string;
  /** What this place is, shown on arrival. */
  about: string;
  place: GuidePlace;
}

const tutorial = (name: string) => ['notework.tutorial', `notework.tutorial.${name}.ntw`];
const settings = (section: string, title: string, about: string): GuideStep => ({
  title, todo: `choose ${title} in app settings.`, about, place: { kind: 'settings', section }
});

export const guideSteps: GuideStep[] = [
  {
    title: 'welcome', todo: 'go home with the house button.', place: { kind: 'home' },
    about: 'this guide visits the files Notework starts with and each part of app settings. each step says where to go: press the highlighted button, or choose show me. in a folder or file’s config, the ? beside each option explains what it does.'
  },
  {
    title: 'notework.introduction', todo: 'open notework.introduction/ at home.', place: { kind: 'introduction', path: [] },
    about: 'every app starts with this folder. it is yours to edit or delete; app settings → link resource → restore introduction adds a fresh copy.'
  },
  {
    title: 'notework.tutorial', todo: 'open notework.tutorial/.', place: { kind: 'introduction', path: ['notework.tutorial'] },
    about: 'four short pages: navigation, file types, knowledge, and the assistant. each ends with a link to the next.'
  },
  {
    title: 'navigation', todo: 'select notework.tutorial.navigation.ntw.', place: { kind: 'introduction', path: tutorial('navigation') },
    about: 'selecting a file shows a read-only preview. this page covers key paths, home and folders, history, search, and links between files.'
  },
  {
    title: 'editing', todo: 'choose open: notework.tutorial.navigation.ntw. in the editor, press Esc to reach the toolbar, then exit to come back.',
    place: { kind: 'introduction', path: tutorial('navigation'), edit: true },
    about: 'files save on their own while you type, and Ctrl+S or Cmd+S saves at once. clicking a point in the preview opens the editor right there.'
  },
  {
    title: 'file types', todo: 'go back with .. and select notework.tutorial.filetypes.ntw.', place: { kind: 'introduction', path: tutorial('filetypes') },
    about: 'which files Notework edits (text, markdown, drawings, images, visual documents, page folders), which it only shows (media), and which stay hidden.'
  },
  {
    title: 'knowledge', todo: 'go back with .. and select notework.tutorial.knowledge.ntw.', place: { kind: 'introduction', path: tutorial('knowledge') },
    about: 'tags, aliases, and summaries written in the document text itself, and how to search by tag.'
  },
  {
    title: 'assistant', todo: 'go back with .. and select notework.tutorial.assistant.ntw.', place: { kind: 'introduction', path: tutorial('assistant') },
    about: 'connecting a model for the built-in assistant, what it saves, and what it sends.'
  },
  {
    title: 'work with agents', todo: 'go back to notework.introduction/ and select notework.work.with.agent.ntw.', place: { kind: 'introduction', path: ['notework.work.with.agent.ntw'] },
    about: 'how Claude Code, Codex, and other MCP clients can read and change your notes through the desktop app’s local gateway, with a profile for each agent.'
  },
  {
    title: 'commands', todo: 'select notework.commands.ntw in notework.introduction/.', place: { kind: 'introduction', path: ['notework.commands.ntw'] },
    about: 'every \\ command a document can use: directives such as \\page and \\pretty, \\visual with its sizes and \\inline, links, and symbols. agents receive the same list.'
  },
  {
    title: 'app settings', todo: 'go home and choose app settings.', place: { kind: 'settings', section: null },
    about: 'app settings hold everything that applies to the whole app. the next steps visit each group; back to app settings (Esc) returns here.'
  },
  settings('sources', 'link resource', 'link a folder or file from this computer or a GitHub repository. root transitions choose what home shows: removing one never deletes the original. restore introduction is here too.'),
  settings('extensions', 'extensions', 'install verified local support for more file types.'),
  settings('appearance', 'appearance', 'color theme (dark, light, or following the system), type size, and the app font. you can also upload fonts.'),
  settings('keyboard', 'keyboard', 'show or hide key labels, choose whether shortcuts use letters and digits or letters only, and turn on the virtual keyboard.'),
  settings('text-editor', 'text editor', 'editor font, line numbers, the line index, Vim mode, line wrapping, and pretty display sizing and margins.'),
  settings('image-editor', 'image editor', 'draw only with a physical stylus, and choose how many brush slots the drawing toolbar shows.'),
  settings('saving', 'saving and sync', 'how often autosave writes your changes, and how often linked GitHub repositories are checked for updates.'),
  settings('export', 'export', 'the margins of exported PDF pages.'),
  settings('models', 'model connections', 'add Ollama, Anthropic, or OpenAI-compatible models for the built-in assistant and choose a default. API keys stay in the system credential store or this browser.'),
  settings('agents', 'agent access', 'turn on the local MCP gateway and make a profile for each agent, with what it may do and which resources it may use.'),
  {
    title: 'done', todo: 'close app settings and go home.', place: { kind: 'home' },
    about: 'that is the tour. app settings → start guide runs it again whenever you like.'
  }
];
