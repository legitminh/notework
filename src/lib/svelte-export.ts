// Export a Notework document (a .ntw file, or a page folder through its main document) as
// a folder of Svelte 5 components built from Keyflow: <LineText> per line, <Indent> per
// outline level, <Heading> for pretty headings, <Image> for image pages and <Link> for
// links. Every embedded page becomes its own component, imported where it is embedded, and
// every image is copied into assets/. The folder drops into any Svelte project that uses
// @legitminh/keyflow, inside its <Keyflow><Document>.
import { pageReferencePattern } from './page-pattern';
import { svgPagePattern, serializeDrawing } from './drawing';
import { wikiPattern, resolveFileReference } from './wiki';
import { renderSymbolShorthands } from './symbol-shorthand';
import { compileFunctions } from './functions';
import { cssSize, lineVisuals, onlyVisuals, type VisualEmbed } from './visual-embeds';
import { readDocumentMetadata } from './document-metadata';
import { onlineUrl, onlineKindFromName } from './online-resources';
import { loadDrawingReference } from './drawing-files';
import { canvasBlob, composite } from './images';
import { mediaKind } from './media';
import { lineStyles, styleCss } from './text-styles';
import { listItems, textBlocks } from './text-blocks';
import { findMainFile, isMainName, withoutNtw } from './notework-files';
import { decodedChunks, inspectTextFile } from './text-resource';
import type { LocalFile } from './filesystem';
import type { StateNode, Workspace } from './workspace';

export interface ExportedFile { path: string; content: string | Uint8Array }
export interface SvelteExport { name: string; main: string; files: ExportedFile[] }
export interface SvelteExportOptions {
  /** Whether a dependency may be included; others are left out with a note. */
  canRead?: (node: StateNode) => boolean;
  /** The main document's text, when it differs from its saved file (an unsaved draft). */
  text?: string;
  signal?: AbortSignal;
}

const MAX_DEPTH = 8;
const modeSwitch = /^[ \t]*\\(pretty|unpretty|prettify|unprettify)(?:\[\])?[ \t]*$/i;
const blockOpen = /^[ \t]*\\(pretty1|unpretty1)\[[ \t]*$/i;
const metadataLine = /^[ \t]*\\(?:(tag|alias|summary|index)(?:\[.*\]|[ \t]+.+)|extension[ \t]+[a-z][a-z0-9-]*[ \t]*\[.*\].*)[ \t]*$/i;
const browserImages = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico']);

/** Text safe inside Svelte markup: braces start expressions there. */
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');
const literal = (value: string) => JSON.stringify(value);
/** Shown text: symbols drawn, and a doubled backslash (a command kept as text) shown as one. */
const shownText = (text: string) => escape(renderSymbolShorthands(text).replace(/\\(?=\\[A-Za-z])/g, ''));
const columns = (indent: string) => [...indent].reduce((total, char) => total + (char === '\t' ? 2 - total % 2 : 1), 0);

/** A component name from a file name: `cs2112.01.intro.ntw` → `Cs211201Intro`. */
function componentName(name: string) {
  const words = withoutNtw(name).replace(/\.[^.]+$/, (extension) => /^\.(md|txt)$/i.test(extension) ? '' : extension)
    .split(/[^A-Za-z0-9]+/).filter(Boolean);
  const pascal = words.map((word) => word[0].toUpperCase() + word.slice(1)).join('') || 'Page';
  return /^[0-9]/.test(pascal) ? `Page${pascal}` : pascal;
}

async function readText(workspace: Workspace, node: StateNode) {
  const file = await (await workspace.handle(node.id) as LocalFile).getFile();
  const format = await inspectTextFile(file, workspace.format(node.id));
  if (!format) return undefined;
  let text = '';
  for await (const chunk of decodedChunks(file, format)) text += chunk;
  return text.replace(/\r\n?/g, '\n');
}

export async function exportSvelte(workspace: Workspace, target: StateNode, catalog: StateNode[], options: SvelteExportOptions = {}): Promise<SvelteExport> {
  const canRead = options.canRead ?? (() => true);
  // A page folder exports through its main document, named after the folder.
  const main = target.kind === 'directory' ? await findMainFile(workspace, target) : target;
  if (!main) throw new Error(`${target.name} is an ordinary folder. add a .main.ntw document to export it.`);
  const files: ExportedFile[] = [];
  const names = new Set<string>();
  const components = new Map<string, string>();
  const assets = new Map<string, string>();
  const unique = (base: string, taken: Set<string>) => {
    let name = base;
    for (let count = 2; taken.has(name.toLowerCase()); count++) name = `${base}${count}`;
    taken.add(name.toLowerCase());
    return name;
  };
  const assetNames = new Set<string>();
  async function asset(key: string, name: string, content: () => Promise<Uint8Array | string>) {
    let path = assets.get(key);
    if (!path) {
      const dot = name.lastIndexOf('.');
      const base = (dot > 0 ? name.slice(0, dot) : name).replace(/[^A-Za-z0-9._-]+/g, '-') || 'image';
      const extension = dot > 0 ? name.slice(dot).toLowerCase() : '';
      let file = base + extension;
      for (let count = 2; assetNames.has(file.toLowerCase()); count++) file = `${base}-${count}${extension}`;
      assetNames.add(file.toLowerCase());
      path = `assets/${file}`;
      assets.set(key, path);
      files.push({ path, content: await content() });
    }
    return path;
  }

  /** The component for a document, generated once for each inherited formatting mode. */
  async function component(node: StateNode, text: string | undefined, pretty: boolean, ancestors: string[], label?: string): Promise<string> {
    const key = `${node.id}\0${pretty}`;
    const existing = components.get(key);
    if (existing) return existing;
    options.signal?.throwIfAborted();
    const name = unique(componentName(label ?? node.name), names);
    components.set(key, name);
    const source = text ?? await readText(workspace, node);
    if (source === undefined) throw new Error(`${node.name} is not a text file.`);
    files.push({ path: `${name}.svelte`, content: await render(node, source, pretty, [...ancestors, node.id], name) });
    return name;
  }

  async function render(node: StateNode, text: string, inheritedPretty: boolean, ancestors: string[], name: string) {
    const used = new Set<string>(['LineText']);
    const imports = new Map<string, string>();
    const markdown = /\.md$/i.test(node.name);
    const out: string[] = [];
    let open = 0;
    const indent = (level: number) => {
      while (open > level) { open--; out.push(`${'  '.repeat(open + 1)}</Indent>`); }
      while (open < level) { out.push(`${'  '.repeat(open + 1)}<Indent>`); open++; used.add('Indent'); }
    };
    const line = (markup: string) => out.push(`${'  '.repeat(open + 1)}${markup}`);

    /** A line's text with its styles as spans and its visuals as images. */
    async function inline(raw: string): Promise<string> {
      let result = '', position = 0;
      for (const item of markdown ? [] : lineStyles(raw)) {
        result += await visuals(raw.slice(position, item.from)) + `<span style=${literal(styleCss(item))}>${await inline(raw.slice(item.textFrom, item.textTo))}</span>`;
        position = item.to;
      }
      return result + await visuals(raw.slice(position));
    }

    async function visuals(raw: string) {
      let result = '', position = 0;
      for (const visual of lineVisuals(raw)) {
        result += await links(raw.slice(position, visual.from)) + await visualMarkup(visual);
        position = visual.to;
      }
      return result + await links(raw.slice(position));
    }

    /** A \\visual as a Keyflow Image, sized as written: on its own row, or inline in the text. */
    async function visualMarkup(visual: VisualEmbed) {
      const href = await image(visual.name);
      if (!href) return `(${escape(visual.name)} is unavailable)`;
      used.add('Image');
      const { width, height, inline } = visual;
      const size = width && height ? `width=${literal(cssSize(width))} height=${literal(cssSize(height))} fit="contain"`
        : width ? `width=${literal(cssSize(width))}` : height ? `height=${literal(cssSize(height))}` : inline ? 'height="1lh"' : 'width="100%"';
      return `<Image class=${literal(inline ? 'notework-visual-inline' : 'notework-visual')} href={${href}} alt={${literal(visual.name)}} ${size} maxWidth="100%" maxHeight="none" />`;
    }

    async function links(raw: string) {
      let result = '', position = 0;
      for (const match of raw.matchAll(new RegExp(wikiPattern))) {
        result += shownText(raw.slice(position, match.index));
        const token = match[1].trim();
        let linked: StateNode | undefined;
        try { linked = await resolveFileReference(workspace, node, token, catalog); } catch { linked = undefined; }
        const shown = escape(linked ? withoutNtw(linked.name) : token);
        // A host site passes `links` to make a link go somewhere; otherwise it reads as text.
        const keyName = literal(linked ? withoutNtw(workspace.label(linked)) : token);
        used.add('Link');
        result += `{#if links[${keyName}]}<Link href={links[${keyName}]}>${shown}</Link>{:else}${shown}{/if}`;
        position = match.index! + match[0].length;
      }
      return result + shownText(raw.slice(position));
    }

    async function image(reference: string) {
      const url = onlineUrl(reference);
      if (url) return literal(url.href);
      let resource;
      try {
        const handle = await workspace.handle(node.id) as LocalFile;
        resource = await loadDrawingReference(workspace, node, handle, reference, catalog);
      } catch { resource = undefined; }
      if (!resource) return undefined;
      const fileName = resource.handle.name;
      const extension = fileName.split('.').at(-1)!.toLowerCase();
      let path: string;
      if (resource.visual || (resource.image && !browserImages.has(extension))) {
        // HEIC, OpenRaster and layered documents export as their flattened picture.
        const picture = resource.image!;
        path = await asset(`${node.id}\0${reference}`, `${fileName.replace(/\.[^.]+$/, '')}.png`,
          async () => new Uint8Array(await (await canvasBlob(await composite(picture))).arrayBuffer()));
      } else if (resource.image) {
        path = await asset(`${node.id}\0${reference}`, fileName, async () => new Uint8Array(await resource.file.arrayBuffer()));
      } else {
        const strokes = resource.strokes;
        path = await asset(`${node.id}\0${reference}`, fileName.endsWith('.svg') ? fileName : `${fileName}.svg`, async () => serializeDrawing(strokes));
      }
      const existing = [...imports].find(([, from]) => from === `./${path}`)?.[0];
      if (existing) return existing;
      const id = `asset${[...imports.keys()].filter((key) => key.startsWith('asset')).length}`;
      imports.set(id, `./${path}`);
      return id;
    }

    let pretty = inheritedPretty;
    const restore: boolean[] = [];
    // Pretty headings: a line whose next line is more indented. Depth counts enclosing levels.
    const ancestry: number[] = [];
    // Like compiling a Typst file: apply functions first, then read the result.
    const compiled = compileFunctions(text), lines = compiled.split('\n');
    const blocks = new Map((markdown ? [] : textBlocks(compiled)).map((block) => [block.from, block]));
    let offset = 0;
    for (let index = 0; index < lines.length; index++) {
      const raw = lines[index], start = offset;
      offset += raw.length + 1;
      options.signal?.throwIfAborted();
      const listed = blocks.get(start);
      if (listed) {
        indent(0); ancestry.length = 0;
        const said = async (spans: { from: number; to: number }[]) => (await Promise.all(spans.flatMap(({ from, to }) => compiled.slice(from, to).split('\n'))
          .map((part) => inline(part.replace(/\\([[\]])/g, '$1'))))).join('<br />');
        if (listed.type === 'list') for (const { item, list } of listItems(listed)) {
          line(`<LineText><span class="notework-item" style="--level: ${list.level}"><span>${item.marker}</span><span>${await said(item.lines)}</span></span></LineText>`);
        } else {
          line(`<div class="notework-table" style="--columns: ${listed.columns}">`);
          for (const row of listed.rows) for (const [column, cell] of row.cells.entries()) line(`  <div style="grid-column: ${column % listed.columns + 1}">${await said([cell.text])}</div>`);
          line('</div>');
        }
        while (offset <= listed.to) offset += lines[++index].length + 1;
        continue;
      }
      const toggle = modeSwitch.exec(raw);
      if (toggle) { pretty = /^(pretty|prettify)$/i.test(toggle[1]); ancestry.length = 0; continue; }
      const block = blockOpen.exec(raw);
      if (block) { restore.push(pretty); pretty = block[1].toLowerCase() === 'pretty1'; ancestry.length = 0; continue; }
      if (restore.length && /^[ \t]*\][ \t]*$/.test(raw)) { pretty = restore.pop()!; ancestry.length = 0; continue; }
      if (metadataLine.test(raw)) continue;
      const leading = /^[ \t]*/.exec(raw)![0];
      const content = raw.slice(leading.length);
      const level = pretty ? Math.floor(columns(leading) / 2) : 0;
      while (ancestry.length && ancestry.at(-1)! >= columns(leading)) ancestry.pop();
      const depth = ancestry.length;

      const page = pageReferencePattern.exec(raw);
      const drawing = page ? null : svgPagePattern.exec(raw);
      if (!content.trim()) { indent(0); line('<LineText><br /></LineText>'); ancestry.length = 0; continue; }
      if (pretty) indent(level); else indent(0);

      if (drawing) {
        const href = await image(drawing[1]);
        used.add('Image');
        line(href ? `<LineText><Image href={${href}} alt={${literal(drawing[1])}} maxWidth="100%" maxHeight="none" /></LineText>`
          : `<LineText>(${escape(drawing[1])} is unavailable)</LineText>`);
        continue;
      }
      if (page) {
        const token = page[2].trim();
        const url = onlineUrl(token);
        if (url) {
          if (onlineKindFromName(url) === 'image') { used.add('Image'); line(`<LineText><Image href={${literal(url.href)}} alt={${literal(url.href)}} maxWidth="100%" maxHeight="none" /></LineText>`); }
          else { used.add('Link'); line(`<LineText><Link href={${literal(url.href)}}>${escape(url.href)}</Link></LineText>`); }
          continue;
        }
        let embedded: StateNode | undefined;
        try { embedded = await resolveFileReference(workspace, node, token, catalog); } catch { embedded = undefined; }
        if (!embedded) { line(`<LineText>(${escape(token)} is unavailable)</LineText>`); continue; }
        if (!canRead(embedded)) { line(`<LineText>(${escape(withoutNtw(embedded.name))} is not shared)</LineText>`); continue; }
        if (ancestors.includes(embedded.id) || ancestors.length > MAX_DEPTH) { line(`<LineText>(${escape(withoutNtw(embedded.name))} embeds itself)</LineText>`); continue; }
        if (embedded.drawing || mediaKind(embedded.name)) {
          const href = await image(token);
          if (href) { used.add('Image'); line(`<LineText><Image href={${href}} alt={${literal(embedded.name)}} maxWidth="100%" maxHeight="none" /></LineText>`); }
          else line(`<LineText>(${escape(embedded.name)} cannot be shown here)</LineText>`);
          continue;
        }
        const child = await component(embedded, undefined, pretty, ancestors);
        imports.set(child, `./${child}.svelte`);
        line(`<${child} depth={depth + ${depth}} {links} />`);
        if (pretty) ancestry.push(columns(leading));
        continue;
      }

      if (onlyVisuals(content)) { line(`<LineText>${await inline(content)}</LineText>`); if (pretty) ancestry.push(columns(leading)); continue; }
      const next = lines.slice(index + 1).find((candidate) => !modeSwitch.test(candidate) && !metadataLine.test(candidate));
      const heading = markdown ? /^(#{1,6})\s+(.*)$/.exec(content)
        : pretty && next !== undefined && next.trim() && columns(/^[ \t]*/.exec(next)![0]) > columns(leading) ? [content, '', content] : null;
      if (heading) {
        used.add('Heading');
        const order = markdown ? heading[1].length - 1 : depth;
        line(`<LineText><Heading level={depth + ${order + 1}}>${await inline(heading[2])}</Heading></LineText>`);
      } else if (pretty || markdown) line(`<LineText>${await inline(content)}</LineText>`);
      else line(`<LineText><span class="notework-raw">${await inline(raw)}</span></LineText>`);
      if (pretty) ancestry.push(columns(leading));
    }
    indent(0);

    const metadata = readDocumentMetadata(text);
    const keyflow = [...used].sort();
    const script = [
      `<script module lang="ts">`,
      `  // ${name}: exported from Notework (${node.name}). Its visible metadata, for search or page titles.`,
      `  export const metadata = ${JSON.stringify(metadata)};`,
      `</script>`,
      ``,
      `<script lang="ts">`,
      `  import { ${keyflow.join(', ')} } from '@legitminh/keyflow';`,
      ...[...imports].map(([id, path]) => `  import ${id} from ${literal(path)};`),
      ``,
      `  // depth offsets heading levels when this page is embedded under a heading.`,
      `  // links maps a linked page's Notework path (without .ntw) to a URL on your site.`,
      `  let { depth = 0, links = {} }: { depth?: number; links?: Record<string, string> } = $props();`,
      `</script>`,
      ``
    ];
    return [...script, `<section class="notework-page" data-notework=${literal(withoutNtw(node.name))}>`, ...out, `</section>`, ``,
      `<style>`, `  .notework-raw { white-space: pre-wrap; }`,
      `  .notework-item { display: flex; gap: 1ch; padding-left: calc(var(--level) * 3ch); }`,
      `  .notework-table { display: grid; grid-template-columns: repeat(var(--columns), minmax(0, 1fr)); gap: 0 1ch; overflow-wrap: anywhere; }`,
      `  /* visuals: on their own row, or inline like a large character. */`,
      `  :global(.notework-visual) { display: block; }`, `  :global(.notework-visual-inline) { display: inline-block; vertical-align: text-top; }`,
      `</style>`, ``].join('\n');
  }

  // A page folder's main document is named after its folder, however it is exported.
  const folder = main.path.at(-2) ?? workspace.data.sources.find((source) => source.id === main.sourceId)?.handle.name;
  const label = target.kind === 'directory' ? target.name : folder && isMainName(main.name, folder) ? folder : main.name;
  const name = await component(main, options.text, false, [], label);
  files.unshift({ path: 'README.md', content: readme(name, label) });
  return { name, main: `${name}.svelte`, files };
}

function readme(name: string, source: string) {
  return `# ${name}

Exported from Notework (${source}). Each file is a Svelte 5 component built from Keyflow; embedded pages are their own components, and images are in assets/.

\`\`\`svelte
<script lang="ts">
  import { Keyflow, Document } from '@legitminh/keyflow';
  import '@legitminh/keyflow/styles.css';
  import ${name} from './${name}/${name}.svelte';
</script>

<Keyflow>
  <Document>
    <${name} links={{ /* 'notes/other page': '/other' */ }} />
  </Document>
</Keyflow>
\`\`\`

Needs \`@legitminh/keyflow\` with \`Heading\` (Keyflow main from 754e346, or the release after 0.27.2). \`links\` makes [[links]] go to pages on your site, keyed by the linked page's Notework path without .ntw; links without a URL read as text. \`depth\` offsets heading levels when you place the page under a heading of your own.
`;
}
