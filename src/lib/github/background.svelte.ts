import { createContext } from 'svelte';
import { GitHubChanged, GitHubEditCancelled, GitHubFile, type GitHubRepository, type ResolveGitHubConflict } from './repository';
import { readSyncJobs, updateSyncJobs, type GitHubSyncJob } from './storage';
import { saveWorkspace } from '../persistence';
import { wikiCatalog, wikiTokens, prepareWikiSave } from '../wiki';
import { svgPageNames } from '../drawing';
import { visualNames } from '../visual-embeds';
import { onlineUrl } from '../online-resources';
import { prepareSvgPages } from '../drawing-files';
import type { StateNode, Workspace } from '../workspace';

class ConflictPending extends Error {}
export class BackgroundSync {
  running = $state(false);
  pending = $state(0);
  completed = $state(0);
  problem = $state.raw<unknown>();
  conflict = $state(false);
  private jobs = new Map<string, GitHubSyncJob[]>();
  private saving = Promise.resolve();
  private deferred = Promise.resolve();
  private stopped = false;
  private working?: Promise<void>;
  private retryAt = 0;
  constructor(private workspace: () => Workspace, private resolve: ResolveGitHubConflict, private changed: () => void) {}
  private repository(id: string) { return this.workspace().github(id); }
  async restore() {
    for (const source of this.workspace().data.sources) {
      if (source.storage === 'github') this.jobs.set(source.id, await readSyncJobs(source.id));
    }
    this.count();
    void this.run();
  }
  private count() {
    this.pending = [...this.jobs.values()].reduce((sum, jobs) => sum + jobs.length, 0);
    for (const [id, jobs] of this.jobs) {
      const repository = this.repository(id);
      if (!repository) continue;
      repository.queuedPaths.clear();
      for (const job of jobs) repository.queuedPaths.add(job.path);
    }
  }
  async enqueue(node: StateNode, file: GitHubFile, text = false, createTokens: string[] = [], createPages: string[] = []) {
    const draft = file.repository.draft(file.path);
    if (!draft) return;
    const job: GitHubSyncJob = { id: crypto.randomUUID(), nodeId: node.id, path: file.path, name: file.name, draft, text, createTokens, createPages };
    await this.queue(file, job);
  }
  /** Delete a published file in the background, after any queued edit of it. */
  async enqueueRemoval(node: StateNode, file: GitHubFile) {
    const base = file.repository.editBase(file.path);
    if (base === null && !file.repository.queuedPaths.has(file.path)) return;
    await this.queue(file, { id: crypto.randomUUID(), nodeId: node.id, path: file.path, name: file.name, remove: true,
      draft: { id: crypto.randomUUID(), base, content: new Blob(), modified: Date.now() }, text: false, createTokens: [], createPages: [] });
  }
  private async queue(file: GitHubFile, job: GitHubSyncJob) {
    // Serialize persistence so concurrent drawing/text exits cannot lose a job.
    const next = this.saving.then(async () => {
      if (this.repository(file.repository.id) !== file.repository) return;
      const queue = await updateSyncJobs(file.repository.id, (jobs) =>
        jobs.some((item) => item.draft.id === job.draft.id) ? jobs : [...jobs, job]);
      this.jobs.set(file.repository.id, queue); this.count();
    });
    this.saving = next.catch(() => {});
    await next;
    this.retryAt = 0;
    void this.run();
  }
  async forget(ids: string[]) {
    if (!ids.length) return;
    for (const id of ids) this.jobs.delete(id);
    this.count();
    this.problem = undefined; this.conflict = false;
    await this.saving;
    for (const id of ids) this.jobs.delete(id);
    this.count();
  }

  /**
   * Queue sync work from an editor transition without blocking it. The local
   * draft is the source of truth, so a failure here stays silent: the draft is
   * kept and the next transition or Exit queues it again.
   */
  defer(task: () => Promise<unknown>) {
    const next = this.deferred.then(task).then(() => {}, (error) => {
      console.warn('notework: could not queue a GitHub sync job; the draft stays in this browser.', error);
    });
    this.deferred = next;
    return next;
  }

  retry(review = false) { this.retryAt = 0; void this.run(review); }
  stop() { this.stopped = true; }
  private run(review = false): Promise<void> {
    if (this.working) return this.working;
    if (this.stopped || !navigator.onLine || Date.now() < this.retryAt) return Promise.resolve();
    this.working = this.drain(review).finally(() => { this.working = undefined; });
    return this.working;
  }
  private async drain(review: boolean) {
    this.running = true; this.problem = undefined; this.conflict = false;
    let workingId: string | undefined;
    let conflicted = false;
    try {
      for (const [id] of this.jobs) {
        workingId = id;
        // A conflict on one file must not hold back other files (for example a
        // drawing and the note that embeds it). Later jobs for the same path
        // still wait so edits publish in order.
        const blocked = new Set<string>();
        let job: GitHubSyncJob | undefined;
        while (!this.stopped && (job = this.jobs.get(id)?.find((item) => !blocked.has(item.path)))) {
          const repository = this.repository(id);
          if (!repository) break;
          // Web Locks also prevent two tabs from publishing the same queued job.
          const publish = async () => {
            const persisted = await readSyncJobs(id);
            const latest = persisted.find((item) => item.id === job!.id);
            if (!latest || this.repository(id) !== repository) return false;
            job = latest;
            return this.publish(repository, latest, review);
          };
          let rebase: boolean | undefined;
          try { rebase = await repository.exclusive(publish); }
          catch (error) {
            if (review || !(error instanceof ConflictPending)) throw error;
            blocked.add(job.path); conflicted = true;
            continue;
          }
          await this.saving;
          if (this.repository(id) !== repository) break;
          const queue = await updateSyncJobs(id, (jobs) => jobs.filter((item) => item.id !== job!.id).map((item) =>
            rebase && item.path === job!.path && item.draft.base === job!.draft.base ? { ...item, draft: { ...item.draft, base: repository.editBase(item.path) } } : item));
          this.jobs.set(id, queue); this.completed++; this.count(); this.changed();
          review = false;
        }
      }
      if (conflicted) throw new ConflictPending();
    } catch (error) {
      if (workingId && !this.repository(workingId)) {
        setTimeout(() => this.retry(), 0);
        return;
      }
      this.conflict = error instanceof ConflictPending || error instanceof GitHubEditCancelled;
      this.problem = this.conflict ? 'a GitHub file changed. review the versions when convenient; your draft is safe.' : error;
      this.retryAt = this.conflict ? Infinity : Date.now() + 30_000;
    } finally { this.running = false; }
  }
  private async publishRemoval(repository: GitHubRepository, job: GitHubSyncJob) {
    await repository.sync();
    const base = repository.editBase(job.path);
    // Already gone, or changed on GitHub since: a newer version is not ours to delete.
    if (base === null || base !== job.draft.base) return false;
    const checkpoint = repository.checkpoint();
    try {
      repository.remove(job.path, false);
      await repository.commit(checkpoint, `delete: ${job.name}`);
    } catch (error) {
      repository.restore(checkpoint);
      if (error instanceof GitHubChanged) return false;
      throw error;
    }
    // Undo may have brought the layer back meanwhile: its draft now creates the file.
    await repository.acknowledgeDraft(job.path, job.draft);
    if (!repository.draft(job.path)) {
      const workspace = this.workspace();
      workspace.forget(job.nodeId);
      await saveWorkspace(workspace.data);
    }
    return true;
  }
  private async publish(repository: GitHubRepository, job: GitHubSyncJob, review: boolean) {
    const workspace = this.workspace();
    if (job.remove) return this.publishRemoval(repository, job);
    for (let attempt = 0; attempt < 3; attempt++) {
      const chosen = await repository.reconcile(job.path, job.draft, review ? this.resolve : async () => { throw new ConflictPending(); });
      const checkpoint = repository.checkpoint();
      let wiki: Awaited<ReturnType<typeof prepareWikiSave>> | undefined;
      let pages: Awaited<ReturnType<typeof prepareSvgPages>> | undefined, shown: typeof pages;
      try {
        if (!chosen.unchanged) repository.stage(job.path, chosen.content);
        if (chosen.content && job.text) {
          const node = await workspace.node(job.nodeId);
          const file = new GitHubFile(repository, job.path);
          const { inspectTextFile, decodedChunks } = await import('../text-resource');
          const blob = new File([chosen.content], job.name);
          const format = await inspectTextFile(blob);
          if (format) {
            let text = '';
            for await (const part of decodedChunks(blob, format)) text += part;
            const lines = text.replace(/\r\n?/g, '\n').split('\n');
            const files = await wikiCatalog(workspace, new AbortController().signal);
            wiki = await prepareWikiSave(workspace, node, file, wikiTokens(lines), files,
              (token) => !chosen.unchanged && job.createTokens.includes(token), false, chosen.unchanged);
            pages = await prepareSvgPages(workspace, node, file, svgPageNames(lines),
              (name) => !chosen.unchanged && job.createPages.includes(name), false, files, chosen.unchanged);
            shown = await prepareSvgPages(workspace, node, file, visualNames(lines, (name) => !!onlineUrl(name)), () => false, false, files, true);
          }
        }
        await repository.commit(checkpoint, `edit: ${job.name}`, chosen.head);
      } catch (error) {
        await pages?.rollback(); await wiki?.rollback(); repository.restore(checkpoint);
        if (error instanceof GitHubChanged && attempt < 2) continue;
        throw error;
      }
      // Acknowledgement is conditional: never erase a newer autosave.
      const rebase = chosen.content === job.draft.content;
      await repository.acknowledgeDraft(job.path, job.draft, rebase);
      if (job.text && wiki) workspace.replaceWikiLinks(job.nodeId, { ...wiki?.targets, ...shown?.targets, ...pages?.targets });
      await saveWorkspace(workspace.data);
      return rebase;
    }
  }
}
export const [getBackgroundSync, setBackgroundSync] = createContext<BackgroundSync>();
