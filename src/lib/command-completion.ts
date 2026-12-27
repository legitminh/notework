import { imageFormat } from './images';
import { symbolShorthands } from './symbol-shorthand';
import { pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { Transaction } from '@codemirror/state';
import { resourceProximity } from './resource-proximity';
import { wikiScore, wikiToken } from './wiki';
import type { StateNode, Workspace } from './workspace';

function drawingTargets(workspace: Workspace, source: StateNode, query: string, files: StateNode[], onlyDrawings = true): Completion[] {
  const distance = resourceProximity(workspace, source);
  const bindings = workspace.data.wiki?.[source.id];
  return files.map((file) => workspace.known.get(file.id))
    .filter((file): file is StateNode => !!file && (!onlyDrawings || !!file.drawing) && file.id !== source.id)
    .map((file) => {
      const path = workspace.label(file);
      return { file, path, score: Math.min(wikiScore(query, file.name), wikiScore(query, path)), ...distance(file) };
    })
    .filter(({ score }) => Number.isFinite(score))
    .sort((a, b) => a.score - b.score || (a.hops ?? Infinity) - (b.hops ?? Infinity) ||
      (a.upstream ?? Infinity) - (b.upstream ?? Infinity) || a.path.localeCompare(b.path))
    .slice(0, 8)
    .map(({ file, path }) => {
      const short = wikiToken(workspace, source, file, files);
      // Use a URI when a saved reference already owns this token or the
      // display path contains a bracket that would break the directive.
      const token = /[\[\]\r\n]/.test(short) ||
        (bindings && Object.hasOwn(bindings, short) && bindings[short] !== file.id) ? file.uri : short;
      return {
        label: file.name, detail: path, type: 'file',
        apply(editor, completion, from, to) {
          const line = editor.state.doc.lineAt(to);
          const suffix = editor.state.sliceDoc(to, line.to);
          // Replace the argument's own closing bracket, not one that closes an enclosing \width[…].
          const depth = (text: string) => { let open = 0; for (const char of text) open = char === '[' ? open + 1 : char === ']' ? Math.max(0, open - 1) : open; return open; };
          let closes = 0;
          for (const char of suffix) { if (char === '[') break; if (char === ']') closes++; }
          const existing = closes >= depth(editor.state.sliceDoc(line.from, from + 1)) ? /^[^\[\]]*\]/.exec(suffix) : null;
          const insert = `[${token}]`;
          editor.dispatch({
            changes: { from, to: to + (existing?.[0].length ?? 0), insert },
            selection: { anchor: from + insert.length },
            annotations: [pickedCompletion.of(completion), Transaction.userEvent.of('input.complete')]
          });
        }
      };
    });
}

function targetsFor(format: string): typeof drawingTargets {
  return (...args) => drawingTargets(...args).filter((option) => format === 'svg'
    ? option.label.toLowerCase().endsWith('.svg') : format === 'visual'
    ? option.label.toLowerCase().endsWith('.visual') : imageFormat(option.label) === format);
}

/** Files \visual can show: images, drawings, and visual documents. */
const visualFile = (name: string) => !!imageFormat(name) || /\.(?:svg|visual|gif|webp|avif|bmp)$/i.test(name);

interface EditorCommand {
  name: string;
  detail: string;
  targets?: typeof drawingTargets;
  placement?: 'next-line' | 'brackets' | 'lines';
  /** Written anywhere in a line, not only at its start. */
  inline?: boolean;
  /** How it is written, when the argument needs showing. */
  example?: string;
}

const directives: readonly EditorCommand[] = [
  { name: 'page', detail: 'Embed a read-only file', targets: (workspace, source, query, files) => drawingTargets(workspace, source, query, files, false) },
  ...['svg', 'png', 'jpeg', 'heic', 'ora'].map((format) => ({ name: `${format}page`, detail: `insert ${format === 'svg' || format === 'ora' ? 'an' : 'a'} ${format.toUpperCase()} page`, targets: targetsFor(format) })),
  { name: 'visualpage', detail: 'insert a layered visual document', targets: targetsFor('visual') },
  { name: 'prettify', detail: 'format and color parent lines', placement: 'next-line' },
  { name: 'pretty', detail: 'format the following lines', placement: 'next-line' },
  { name: 'unpretty', detail: 'return to regular text', placement: 'next-line' },
  { name: 'pretty1', detail: 'Format a block, then return to regular text', placement: 'brackets' },
  { name: 'unpretty1', detail: 'Use regular text in a block, then resume formatting', placement: 'brackets' },
  { name: 'tag', detail: 'add searchable topic tags', placement: 'brackets', example: '\\tag[CS, math]' },
  { name: 'alias', detail: 'add retrieval names and synonyms', placement: 'brackets', example: '\\alias[AI, artificial intelligence]' },
  { name: 'summary', detail: 'summarize this document for retrieval', placement: 'brackets', example: '\\summary[a short description]' },
  { name: 'index', detail: 'include or exclude this document from retrieval', placement: 'brackets', example: '\\index[exclude]' },
  { name: 'extension', detail: 'show this document in an added extension: the diary places it on its timeline at a time written as precisely as known (2026, 2026-12-19, 2026-12-19 14:05, or a span 14:05..15:30)', example: '\\extension diary[2026-12-19 14:05]' }
];
/** Written over several lines, with the cursor at their first item or cell. */
const blockCommands: readonly EditorCommand[] = [
  { name: 'list.bullet', detail: 'a list with bullets', placement: 'lines' },
  { name: 'list.indexed', detail: 'a numbered list from 0', placement: 'lines' },
  { name: 'list.oneindexed', detail: 'a numbered list from 1', placement: 'lines' },
  { name: 'table', detail: 'a table: \\table 2 [a, b] has 2 columns', placement: 'lines' }
];
const visualCommands: readonly EditorCommand[] = [
  { name: 'visual', detail: 'show an image, drawing, or visual document', inline: true,
    targets: (workspace, source, query, files) => drawingTargets(workspace, source, query, files, false).filter((option) => visualFile(option.label)) },
  { name: 'width', detail: 'set a visual’s width', placement: 'brackets', inline: true },
  { name: 'height', detail: 'set a visual’s height', placement: 'brackets', inline: true },
  { name: 'inline', detail: 'place a visual in the line like a large character', placement: 'brackets', inline: true },
  { name: 'func', detail: 'define a function: \\func[name params][body]', placement: 'brackets', inline: true }
];
const styleCommands: readonly EditorCommand[] = [
  { name: 'bold', detail: 'bold text', placement: 'brackets', inline: true },
  { name: 'italic', detail: 'italic text', placement: 'brackets', inline: true },
  { name: 'underline', detail: 'underlined text', placement: 'brackets', inline: true },
  { name: 'highlight', detail: 'highlighted text: \\highlight[text] or \\highlight[text, #9be7ff]', placement: 'brackets', inline: true },
  { name: 'color', detail: 'colored text: \\color[text, red]', placement: 'brackets', inline: true }
];
/** Sizes, offered only as the second part of \width[…, size] or \height[…, size]. */
const sizeCommands: readonly EditorCommand[] = [
  { name: 'minbox', detail: 'min-boxes', placement: 'brackets' }, { name: 'px', detail: 'pixels', placement: 'brackets' },
  { name: 'em', detail: 'text size', placement: 'brackets' }, { name: 'cm', detail: 'centimeters', placement: 'brackets' },
  { name: 'inch', detail: 'inches', placement: 'brackets' }
];
const commands: readonly EditorCommand[] = [...directives, ...blockCommands, ...visualCommands, ...styleCommands, ...sizeCommands, ...Array.from(symbolShorthands, ([name, symbol]) => ({ name, detail: symbol }))];

/** How each editor directive is written, for people and agents: `\tag[…]`, or `\pretty` before the lines it formats. */
export const directiveReference = directives.map(({ name, detail, targets, placement, example }) => ({
  usage: example ?? (targets ? `\\${name}[file or URL]` : placement === 'brackets' ? `\\${name}[…]` : `\\${name}`),
  detail: detail[0].toLowerCase() + detail.slice(1),
  nextLine: placement === 'next-line'
}));

const commandOptions = commands.map(({ name, detail, targets, placement }): Completion => ({
  label: `\\${name}`, detail, type: 'keyword', boost: name === 'pretty' ? 1 : 0,
  apply(editor, completion, from, to) {
    const suffix = editor.state.sliceDoc(to, editor.state.doc.lineAt(to).to);
    const rest = /^[a-z0-9-]*/i.exec(suffix)![0].length;
    const label = completion.label;
    if (placement === 'lines') {
      const indent = /^[ \t]*/.exec(editor.state.doc.lineAt(from).text)![0], table = name === 'table';
      const before = table ? `${label} 2 [\n${indent}` : `${label}[\n${indent}  `;
      editor.dispatch({
        changes: { from, to, insert: `${before}${table ? ', ' : ''}\n${indent}]` },
        selection: { anchor: from + before.length },
        annotations: [pickedCompletion.of(completion), Transaction.userEvent.of('input.complete')], scrollIntoView: true
      });
      return;
    }
    const brackets = !!targets || placement === 'brackets';
    const nextLine = placement === 'next-line';
    const end = to + (nextLine && /^(?:\[\])?[ \t]*$/.test(suffix.slice(rest)) ? suffix.length : rest);
    const insert = label + (nextLine ? '\n' : brackets && suffix[rest] !== '[' ? '[]' : '');
    editor.dispatch({
      changes: { from, to: end, insert },
      selection: { anchor: from + label.length + (brackets || nextLine ? 1 : 0) },
      annotations: [pickedCompletion.of(completion), Transaction.userEvent.of('input.complete')],
      scrollIntoView: true
    });
  }
}));
const isSize = (command: EditorCommand) => sizeCommands.includes(command);
const lineStartOptions = commandOptions.filter((_option, index) => !isSize(commands[index]));
const inlineOptions = commandOptions.filter((_option, index) => (!commands[index].placement || commands[index].inline) && !isSize(commands[index]));
const sizeOptions = commandOptions.filter((_option, index) => isSize(commands[index]));

/** Whether the text before the cursor ends in the second part of \width[…, or \height[…,. */
function inSizeField(before: string) {
  const open: { name: string; comma: boolean }[] = [];
  for (let index = 0; index < before.length; index++) {
    const char = before[index];
    if (char === '[') open.push({ name: /\\([a-z0-9-]*)$/i.exec(before.slice(0, index))?.[1].toLowerCase() ?? '', comma: false });
    else if (char === ']') open.pop();
    else if (char === ',' && open.length) open[open.length - 1].comma = true;
  }
  const last = open.at(-1);
  return !!last && last.comma && (last.name === 'width' || last.name === 'height');
}

export const opensCommandArguments = (option: Completion) =>
  commands.some(({ targets }, index) => !!targets && commandOptions[index] === option);

function commandArgument(context: CompletionContext) {
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, context.pos - line.from);
  const match = /^[ \t]*\\([a-z0-9-]+)\[([^\[\]]*)$/i.exec(before) ?? /(?<!\\)\\(visual)\[([^\[\]]*)$/i.exec(before);
  if (!match) return;
  const [, name, query] = match;
  const targets = commands.find((command) => command.name === name.toLowerCase())?.targets;
  // Include the opening bracket in the range so the list can stay open when
  // a user backspaces the last character of a nonempty query.
  if (targets) return { from: context.pos - query.length - 1, query: query.trim(), targets };
}

export function commandCompletion(workspace: Workspace, source: StateNode, catalog: () => Promise<StateNode[]>) {
  function argumentResult({ from, query, targets }: NonNullable<ReturnType<typeof commandArgument>>, files: StateNode[]): CompletionResult {
    return {
      from, options: targets(workspace, source, query, files), filter: false,
      update(_result, _from, _to, context) {
        const argument = commandArgument(context);
        return argument ? argumentResult(argument, files) : null;
      }
    };
  }
  return (context: CompletionContext) => {
    const argument = commandArgument(context);
    if (argument) return catalog().then((files) => context.aborted ? null : argumentResult(argument, files)).catch(() => null);
    const match = context.matchBefore(/\\(?:list\.[a-z]*|[a-z0-9-]*)$/i);
    if (!match) return null;
    const line = context.state.doc.lineAt(match.from);
    const before = line.text.slice(0, match.from - line.from);
    const options = inSizeField(before) ? sizeOptions : before.trim() ? inlineOptions : lineStartOptions;
    return { from: match.from, options, validFor: /^\\(?:list\.[a-z]*|[a-z0-9-]*)$/i };
  };
}
