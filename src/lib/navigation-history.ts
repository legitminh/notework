/** A new visit after going back discards the forward branch. */
export class NavigationHistory {
  private entries: string[];
  private index: number;
  constructor(initial?: string) {
    this.entries = initial ? [initial] : [];
    this.index = this.entries.length - 1;
  }
  visit(id: string) {
    if (this.entries[this.index] === id) return;
    this.entries = [...this.entries.slice(0, this.index + 1), id];
    this.index = this.entries.length - 1;
  }
  forget(matches: (id: string) => boolean) { this.rewrite((id) => matches(id) ? undefined : id); }
  /** Follow resources that were renamed or moved. */
  remap(remap: (id: string) => string) { this.rewrite(remap); }
  /** Replace or drop entries, merging neighbours that became the same so every step goes somewhere. */
  private rewrite(change: (id: string) => string | undefined) {
    const entries: string[] = [];
    let index = -1;
    for (const [i, entry] of this.entries.entries()) {
      const id = change(entry);
      if (id !== undefined && id !== entries.at(-1)) entries.push(id);
      if (i === this.index) index = entries.length - 1;
    }
    this.entries = entries;
    this.index = index;
  }
  target(delta: number) { return this.entries[this.index + delta]; }
  move(delta: number) { if (this.target(delta)) this.index += delta; }
}

/**
 * Where resources went this session. The browser's own history keeps the ids it was given, so
 * going back to a renamed or deleted resource is redirected instead of reported as missing.
 */
export class MovedResources {
  private changes: ((id: string) => string)[] = [];
  moved(remap: (id: string) => string) { this.changes.push(remap); }
  deleted(matches: (id: string) => boolean, destination: string) { this.changes.push((id) => matches(id) ? destination : id); }
  /** Ask only about an id that no longer resolves: a new resource may have taken an old name. */
  follow(id: string) { return this.changes.reduce((current, change) => change(current), id); }
}
