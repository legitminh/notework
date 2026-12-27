// \func[name param1 param2 …][body] defines a function, shown as nothing. After it, until the
// ] that closes the brackets it is written in (or the end of the document), each `name`
// takes the next tokens as its arguments, one per parameter, and shows as the body with each
// parameter replaced by its argument. A dash right before a function or parameter name keeps
// that name literal.
//
// Text is read as tokens, like a programming language: a run of letters (any script), digits,
// \ _ and . is one token ("hi", "你好", "foo_1", "\lol"); any other character is a token by
// itself (":p" is ":" and "p"). Spaces and line breaks only separate tokens.

export interface Token { from: number; to: number; text: string }
export interface FunctionDefinition { from: number; to: number; name: string; params: string[]; body: string; bodyFrom: number; scopeEnd: number }
export interface FunctionCall { from: number; to: number; text: string }
export interface FunctionLayout { definitions: FunctionDefinition[]; calls: FunctionCall[]; escapes: number[] }

const word = /[\p{L}\p{M}\p{N}\\_.]/u;
const space = /\s/;
/** Deeper calls show as written, so a function that calls itself forever still displays. */
const MAX_DEPTH = 24;

export function tokenize(text: string, offset = 0): Token[] {
  const tokens: Token[] = [];
  const chars = [...text];
  let at = 0;
  for (let index = 0; index < chars.length;) {
    const char = chars[index];
    if (space.test(char)) { at += char.length; index++; continue; }
    const start = at;
    if (word.test(char)) {
      while (index < chars.length && word.test(chars[index])) { at += chars[index].length; index++; }
    } else { at += char.length; index++; }
    tokens.push({ from: offset + start, to: offset + at, text: text.slice(start, at) });
  }
  return tokens;
}

/** Where each [ closes, for the whole text; an unclosed [ closes at the end. */
function closings(text: string) {
  const close = new Map<number, number>(), open: number[] = [];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '[') open.push(index);
    else if (text[index] === ']' && open.length) close.set(open.pop()!, index);
  }
  return { close, unclosed: open };
}

function definitionsIn(text: string): FunctionDefinition[] {
  if (!/\\func\[/i.test(text)) return [];
  const { close } = closings(text);
  const found: FunctionDefinition[] = [];
  const start = /(?<!\\)\\func\[/gi;
  for (let match = start.exec(text); match; match = start.exec(text)) {
    const head = match.index + match[0].length - 1, headEnd = close.get(head);
    if (headEnd === undefined || text[headEnd + 1] !== '[') continue;
    const bodyEnd = close.get(headEnd + 1);
    if (bodyEnd === undefined) continue;
    const [name, ...params] = tokenize(text.slice(head + 1, headEnd)).map((token) => token.text);
    if (!name) continue;
    // Its scope ends where the innermost bracket around the definition closes.
    let scopeEnd = text.length;
    for (const [open, end] of close) if (open < match.index && end > bodyEnd && end < scopeEnd) scopeEnd = end;
    found.push({ from: match.index, to: bodyEnd + 1, name, params, body: text.slice(headEnd + 2, bodyEnd), bodyFrom: headEnd + 2, scopeEnd });
    start.lastIndex = bodyEnd + 1;
  }
  return found;
}

interface Piece { text: string; gap: string; literal: boolean; translated: boolean; adjacent?: boolean }
type Scope = Map<string, FunctionDefinition>;

/** Join pieces with their original spacing; a translated piece always has a space on each side. */
function render(pieces: Piece[]) {
  let out = '';
  pieces.forEach((piece, index) => {
    const previous = pieces[index - 1];
    const gap = index === 0 ? '' : piece.gap || (piece.translated || previous.translated ? ' ' : '');
    out += gap + piece.text;
  });
  return out;
}

/** Mark a dash right before a function or parameter name as keeping that name literal. */
function escape(pieces: Piece[], meaningful: (text: string) => boolean) {
  const out: Piece[] = [];
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index], next = pieces[index + 1];
    if (piece.text === '-' && !piece.literal && next && next.adjacent && !next.literal && meaningful(next.text)) {
      out.push({ ...next, gap: piece.gap, literal: true }); index++;
    } else out.push(piece);
  }
  return out;
}

function evaluate(pieces: Piece[], scope: Scope, depth: number): Piece[] {
  const out: Piece[] = [];
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index], fn = piece.literal ? undefined : scope.get(piece.text);
    if (!fn || index + fn.params.length >= pieces.length || depth >= MAX_DEPTH) { out.push(piece); continue; }
    const args = pieces.slice(index + 1, index + 1 + fn.params.length).map((arg) => arg.text);
    out.push({ text: render(expand(fn, args, scope, depth + 1)), gap: piece.gap, literal: true, translated: true });
    index += fn.params.length;
  }
  return out;
}

function expand(fn: FunctionDefinition, args: string[], scope: Scope, depth: number): Piece[] {
  const tokens = tokenize(fn.body);
  let pieces: Piece[] = tokens.map((token, index) => ({
    text: token.text, gap: index ? fn.body.slice(tokens[index - 1].to, token.from) : '', literal: false, translated: false,
    adjacent: index > 0 && tokens[index - 1].to === token.from
  }));
  pieces = escape(pieces, (text) => fn.params.includes(text) || scope.has(text));
  pieces = pieces.map((piece) => {
    const at = piece.literal ? -1 : fn.params.indexOf(piece.text);
    return at < 0 ? piece : { ...piece, text: args[at], literal: true, translated: true };
  });
  return evaluate(pieces, scope, depth);
}

/** The document's function definitions, the calls to show expanded, and the dashes to hide. */
export function layoutFunctions(text: string): FunctionLayout {
  const definitions = definitionsIn(text);
  if (!definitions.length) return { definitions, calls: [], escapes: [] };
  const tokens = tokenize(text).filter((token) => !definitions.some((definition) => token.from >= definition.from && token.from < definition.to));
  const calls: FunctionCall[] = [], escapes: number[] = [];
  // The functions in effect at a position: defined before it, and not past their scope. Later definitions shadow earlier ones.
  const scopeAt = (at: number) => {
    const scope: Scope = new Map();
    for (const definition of definitions) if (definition.to <= at && at < definition.scopeEnd) scope.set(definition.name, definition);
    return scope;
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index], scope = scopeAt(token.from);
    const next = tokens[index + 1];
    if (token.text === '-' && next && next.from === token.to && scope.has(next.text)) { escapes.push(token.from); index++; continue; }
    const fn = scope.get(token.text);
    if (!fn || index + fn.params.length >= tokens.length) continue;
    const args: string[] = [];
    let last = index, cursor = index + 1;
    for (; args.length < fn.params.length && cursor < tokens.length; cursor++) {
      const arg = tokens[cursor], after = tokens[cursor + 1];
      // An escaped name is one argument.
      if (arg.text === '-' && after && after.from === arg.to && scope.has(after.text)) { args.push(after.text); cursor++; }
      else args.push(arg.text);
      last = cursor;
    }
    if (args.length < fn.params.length) continue;
    const end = tokens[last].to;
    const shown = render(expand(fn, args, scope, 1));
    // The expansion is translated text: keep a space between it and touching text on either side.
    const before = token.from > 0 && !space.test(text[token.from - 1]) ? ' ' : '';
    const after = end < text.length && !space.test(text[end]) ? ' ' : '';
    calls.push({ from: token.from, to: end, text: before + shown + after });
    index = last;
  }
  return { definitions, calls, escapes };
}

export const functionReference = [
  { usage: '\\func[name param1 param2 …][body]', detail: 'define a function, which shows as nothing. after it, until the ] that closes the brackets it is written in (or the end of the document), each name takes the next tokens as its arguments, one per parameter, and shows as the body with each parameter replaced by its argument. bodies may call functions' },
  { usage: 'tokens', detail: 'text is read as tokens: a run of letters (any script), digits, \\, _ and . is one token (hi, 你好, foo_1, \\lol); any other character is a token by itself (:p is : and p). spaces and line breaks only separate tokens, so arguments may continue on the next line. a replaced token always has a space on each side' },
  { usage: '-name', detail: 'a dash right before a function or parameter name keeps that name literal, and the dash does not show. other dashes are ordinary text' },
  { usage: 'example', detail: 'after \\func[minh is cool][hi, -minh is cool is], the text minh read3, shows as hi, minh read3 , read3' }
] as const;

/**
 * The text with every function applied, as an exporter reads it: definitions (and lines of
 * only definitions) removed, calls replaced by their expansions, escaping dashes dropped.
 * Commands an expansion produces, such as \visual, are then read like any other text.
 */
export function compileFunctions(text: string) {
  const { definitions, calls, escapes } = layoutFunctions(text);
  if (!definitions.length) return text;
  const cuts: { from: number; to: number; text: string }[] = [];
  for (const definition of definitions) {
    const lineFrom = text.lastIndexOf('\n', definition.from - 1) + 1;
    const lineEnd = text.indexOf('\n', definition.to - 1);
    const lineTo = lineEnd < 0 ? text.length : lineEnd;
    let rest = text.slice(lineFrom, lineTo);
    for (const other of definitions) if (other.from >= lineFrom && other.to <= lineTo) rest = rest.slice(0, other.from - lineFrom) + ' '.repeat(other.to - other.from) + rest.slice(other.to - lineFrom);
    if (definition.to <= lineTo && !rest.trim()) {
      if (!cuts.some((cut) => cut.from === lineFrom)) cuts.push({ from: lineFrom, to: Math.min(text.length, lineTo + 1), text: '' });
    } else cuts.push({ from: definition.from, to: definition.to, text: '' });
  }
  cuts.push(...calls, ...escapes.map((at) => ({ from: at, to: at + 1, text: '' })));
  cuts.sort((a, b) => a.from - b.from);
  let out = '', at = 0;
  for (const cut of cuts) {
    if (cut.from < at) continue;
    out += text.slice(at, cut.from) + cut.text;
    at = cut.to;
  }
  return out + text.slice(at);
}
