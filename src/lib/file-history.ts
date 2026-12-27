// Earlier versions of a file, from the service its folder syncs with: GitHub or Google Drive.
// Another service needs only its own `FileHistory`.
import type { CloudFile } from './cloud/drive';
import type { GitHubRepository } from './github/repository';

export interface FileVersion { id: string; /** What changed, where the service records it. */ message?: string; author: string; date: number }
export interface FileHistory {
  /** Where the versions are kept, for display. */
  service: string;
  /** What the service leaves out of the list. */
  note: string;
  /** One page of versions, newest first. Pages start at 1. */
  versions(page: number): Promise<{ versions: FileVersion[]; more: boolean }>;
  /** The file's bytes in a version, or null when that version deleted it. */
  content(version: string): Promise<Blob | null>;
  /** Whether this device has changes that the service does not have yet. */
  unpublished(): boolean;
}

export const githubHistory = (repository: GitHubRepository, path: string): FileHistory => ({
  service: 'GitHub',
  note: 'versions from before a rename or move are listed under the old name only.',
  versions: (page) => repository.history(path, page),
  content: (version) => repository.contentAt(path, version),
  unpublished: () => repository.queuedPaths.has(path) || !!repository.draft(path)
});

const DRIVE_PAGE = 30;
/** Versions of a Google Drive file. OneDrive files have none here yet. */
export function driveHistory({ drive, id }: CloudFile): FileHistory | undefined {
  // Google serves versions of its own formats only as edits on its site.
  if (!drive.keepsVersions || drive.item(id)?.exported) return undefined;
  // Drive's order is not documented, so the whole list is read before it is shown newest first.
  let all: Promise<FileVersion[]> | undefined;
  return {
    service: drive.label,
    note: 'Google Drive usually removes versions after 30 days, or sooner in files with over 100, unless they are marked keep forever there.',
    async versions(page) {
      if (page === 1) all = undefined;
      const versions = await (all ??= drive.versions(id).catch((error) => { all = undefined; throw error; }));
      return { versions: versions.slice((page - 1) * DRIVE_PAGE, page * DRIVE_PAGE), more: versions.length > page * DRIVE_PAGE };
    },
    content: (version) => drive.contentAt(id, version),
    // Saves go straight to Drive.
    unpublished: () => false
  };
}
