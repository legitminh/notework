// Every \ command a Notework document can use, in one place: agents receive it in their MCP
// instructions, and people read it as notework.commands.ntw in the introduction folder.
import { directiveReference } from './command-completion';
import { symbolShorthands } from './symbol-shorthand';
import { visualReference } from './visual-embeds';
import { blockReference } from './text-blocks';
import { styleReference } from './text-styles';
import { functionReference } from './functions';

export const COMMANDS_FILE = 'notework.commands.ntw';

/** The symbol shorthands, with capital Greek letters folded into one note. */
export function shorthandList() {
  const capital = ([name, symbol]: [string, string]) => name[0] !== name[0].toLowerCase() &&
    symbolShorthands.get(name[0].toLowerCase() + name.slice(1))?.toUpperCase() === symbol;
  const entries = [...symbolShorthands];
  const listed = entries.filter((entry) => !capital(entry)).map(([name, symbol]) => `\\${name} ${symbol}`).join(', ');
  return entries.some(capital) ? `${listed} (capitalize a Greek name for its capital: \\Gamma Γ)` : listed;
}

/** The reference as sections of [usage, what it does] entries. */
export function commandSections() {
  return [
    { title: 'on their own line', about: 'these directives work when they are the whole line.',
      entries: directiveReference.map(({ usage, detail, nextLine }) => [usage, detail + (nextLine ? ' (applies to the lines after it)' : '')]) },
    { title: 'visuals', about: 'visuals can go anywhere in a line. a URL (https://…) works in place of a file.',
      entries: visualReference.map(({ usage, detail }) => [usage, detail]) },
    { title: 'text styles', about: 'styles can go anywhere in a line and inside each other, e.g. \\bold[\\italic[text]].',
      entries: styleReference.map(({ usage, detail }) => [usage, detail]) },
    { title: 'lists and tables', about: 'these span several lines and start on their own line. write \\[ and \\] for brackets that have no partner.',
      entries: blockReference.map(({ usage, detail }) => [usage, detail]) },
    { title: 'functions', about: 'functions can go anywhere in a document.',
      entries: functionReference.map(({ usage, detail }) => [usage, detail]) },
    { title: 'anywhere in a line', about: '',
      entries: [
        ['[[a file name]]', 'link to another document'],
        ['\\name of a symbol', `show a symbol: ${shorthandList()}`],
        ['\\\\', 'a doubled backslash keeps a command as plain text, shown with one backslash']
      ] },
    { title: 'files and URLs', about: '',
      entries: [
        ['a file name', 'a file beside this document, a path such as notes/a.ntw, or a Notework URI'],
        ['https://…', 'an online page, image, video, or audio in place of a file. online resources are read-only'],
        ['markdown (.md)', 'markdown documents use ordinary markdown instead']
      ] }
  ];
}

/** The reference as plain lines, for agent instructions. */
export function commandReferenceLines() {
  return commandSections().flatMap(({ title, about, entries }) => [
    `${title}${about ? `: ${about}` : ''}`, ...entries.map(([usage, detail]) => `- ${usage}: ${detail}`)
  ]);
}

/** Write a command as plain text: a doubled backslash, which shows as one. */
const literal = (text: string) => text.replace(/\\(?=[A-Za-z])/g, '\\\\');

/** The reference as a Notework document. Its commands are written as plain text, so it never runs them. */
export function commandReferenceDocument() {
  return ['\\pretty', 'Notework commands',
    '  every \\ command a document can use. agents connected over MCP receive this same list.',
    ...commandSections().flatMap(({ title, about, entries }) => ['', `  ${title}`, ...(about ? [`    ${literal(about)}`] : []),
      // A bullet first, so a usage such as \tag[…] or \pretty is never itself a directive line.
      ...entries.map(([usage, detail]) => `    · ${literal(usage)}: ${literal(detail)}`)]),
    ''].join('\n');
}
