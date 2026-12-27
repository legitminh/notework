import { tree_find, tree_parent, tree_update, tree_walk, type TreeNode } from '@legitminh/keyflow';

/**
 * Tabs inside one app window. Layouts are branches that split their area among their children,
 * side by side (horizontal) or stacked (vertical); tabs are leaves showing one place in Notework.
 * `size` is a node's share of its layout, relative to its siblings, so moving one border changes
 * only the two nodes beside it.
 */
export type Direction = 'horizontal' | 'vertical';
export interface Route { open?: string; edit?: boolean }
export interface LayoutNode extends TreeNode { kind: 'layout'; direction: Direction; size: number; children: WindowNode[] }
/** `host` is the window's own page; every other tab is a frame of the app. */
export interface TabNode extends TreeNode { kind: 'tab'; size: number; route: Route; host?: true; children?: undefined }
export type WindowNode = LayoutNode | TabNode;

export interface Rect { x: number; y: number; width: number; height: number }
/** The border between children `index` and `index + 1` of a layout. */
export interface Border { layout: string; index: number; direction: Direction; rect: Rect; /** The layout's own area. */ area: Rect }

export const ROOT_LAYOUT = 'root';
export const HOST_TAB = 'host';
/** No tab or layout gets narrower than this share of its layout. */
const MIN_SHARE = 0.05;

let counter = 0;
export const windowId = (kind: 'tab' | 'layout') => `${kind}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export const defaultWindow = (): LayoutNode => ({ id: ROOT_LAYOUT, kind: 'layout', direction: 'horizontal', size: 1,
  children: [{ id: HOST_TAB, kind: 'tab', size: 1, route: {}, host: true }] });

export const tabs = (root: LayoutNode) => tree_walk<WindowNode>(root).map(({ node }) => node).filter((node): node is TabNode => node.kind === 'tab');
export const layoutOf = (root: LayoutNode, id: string): LayoutNode | undefined => {
  const node = tree_find<WindowNode>(root, id);
  return node?.kind === 'layout' ? node : tree_parent<WindowNode>(root, id) as LayoutNode | undefined;
};

/** Each tab's area, in fractions of the window. */
export function tabRects(root: LayoutNode): Map<string, Rect> {
  const rects = new Map<string, Rect>();
  const place = (node: WindowNode, rect: Rect) => {
    if (node.kind === 'tab') { rects.set(node.id, rect); return; }
    for (const [child, area] of split(node, rect)) place(child, area);
  };
  place(root, { x: 0, y: 0, width: 1, height: 1 });
  return rects;
}

function split(layout: LayoutNode, rect: Rect): [WindowNode, Rect][] {
  const total = layout.children.reduce((sum, child) => sum + child.size, 0) || 1;
  let offset = 0;
  return layout.children.map((child) => {
    const share = child.size / total;
    const area = layout.direction === 'horizontal'
      ? { x: rect.x + offset * rect.width, y: rect.y, width: share * rect.width, height: rect.height }
      : { x: rect.x, y: rect.y + offset * rect.height, width: rect.width, height: share * rect.height };
    offset += share;
    return [child, area];
  });
}

/** Every border between two siblings, as a line in fractions of the window. */
export function borders(root: LayoutNode): Border[] {
  const found: Border[] = [];
  const walk = (node: WindowNode, rect: Rect) => {
    if (node.kind === 'tab') return;
    const areas = split(node, rect);
    areas.forEach(([child, area], index) => {
      if (index < areas.length - 1) found.push({ layout: node.id, index, direction: node.direction, area: rect, rect: node.direction === 'horizontal'
        ? { x: area.x + area.width, y: area.y, width: 0, height: area.height }
        : { x: area.x, y: area.y + area.height, width: area.width, height: 0 } });
      walk(child, area);
    });
  };
  walk(root, { x: 0, y: 0, width: 1, height: 1 });
  return found;
}

/** Where border `index` sits within its layout, from 0 (start) to 1 (end). */
export function borderPosition(root: LayoutNode, layout: string, index: number) {
  const node = tree_find<WindowNode>(root, layout);
  if (node?.kind !== 'layout') return 0;
  const total = node.children.reduce((sum, child) => sum + child.size, 0) || 1;
  return node.children.slice(0, index + 1).reduce((sum, child) => sum + child.size, 0) / total;
}

/**
 * Move border `index` of `layout` to `position` (0–1 within the layout). Only the two children
 * beside it change size, so every other border stays where it is.
 */
export function moveBorder(root: LayoutNode, layout: string, index: number, position: number): LayoutNode {
  return tree_update<WindowNode>(root, layout, (node) => {
    if (node.kind !== 'layout' || index < 0 || index >= node.children.length - 1) return node;
    const total = node.children.reduce((sum, child) => sum + child.size, 0) || 1;
    const before = node.children.slice(0, index).reduce((sum, child) => sum + child.size, 0) / total;
    const pair = (node.children[index].size + node.children[index + 1].size) / total;
    const first = Math.min(pair - MIN_SHARE, Math.max(MIN_SHARE, position - before));
    if (pair <= 2 * MIN_SHARE) return node;
    const children = node.children.map((child, at) => at === index ? { ...child, size: first * total }
      : at === index + 1 ? { ...child, size: (pair - first) * total } : child);
    return { ...node, children };
  }) as LayoutNode;
}

/** Give every child of `layout` the same share. */
export const evenLayout = (root: LayoutNode, layout: string) => tree_update<WindowNode>(root, layout, (node) =>
  node.kind === 'layout' ? { ...node, children: node.children.map((child) => ({ ...child, size: 1 })) } : node) as LayoutNode;

/** A new child takes the average share of its siblings, so a layout keeps splitting evenly. */
export const newShare = (layout: LayoutNode) => layout.children.length
  ? layout.children.reduce((sum, child) => sum + child.size, 0) / layout.children.length : 1;
