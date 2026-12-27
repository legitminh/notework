// Earlier versions of a file, from the service its folder syncs with. GitHub is the only
// such service today; another one needs only its own `FileHistory`.
import type { GitHubRepository } from './github/repository';

export interface FileVersion { id: string; message: string; author: string; date: number }
export interface FileHistory {
  /** Where the versions are kept, for display. */
  service: string;
  /** One page of versions, newest first. Pages start at 1. */
  versions(page: number): Promise<{ versions: FileVersion[]; more: boolean }>;
  /** The file's bytes in a version, or null when that version deleted it. */
  content(version: string): Promise<Blob | null>;
  /** Whether this device has changes that the service does not have yet. */
  unpublished(): boolean;
}

export const githubHistory = (repository: GitHubRepository, path: string): FileHistory => ({
  service: 'GitHub',
  versions: (page) => repository.history(path, page),
  content: (version) => repository.contentAt(path, version),
  unpublished: () => repository.queuedPaths.has(path) || !!repository.draft(path)
});
