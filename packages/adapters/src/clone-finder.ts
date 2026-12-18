import { cloneRepo } from '@jidoka/core';

export interface FoundClone { repo: string; path: string }

/** Just enough of the file system to look around, so the search is tested with a made-up folder tree. */
export interface FinderFs {
  /** The folders directly inside one; an unreadable folder is empty. */
  folders(dir: string): Promise<string[]>;
  /** The text of a file, or undefined when there is none. */
  read(file: string): Promise<string | undefined>;
}

/** Folders that hold no clones, or far too much to walk. */
const SKIP = new Set(['node_modules', 'Library', 'Applications', 'AppData', 'Music', 'Movies', 'Pictures', 'Videos', 'Photos Library.photoslibrary', 'OneDrive', 'iCloud Drive']);

/**
 * The clones of the person's GitHub repositories under the folders given (usually their home folder): a folder with
 * a .git folder whose origin is on that GitHub. Shallow folders first, three levels down at most, and never inside a clone.
 * It reads git's own config file and runs nothing. A budget on folders looked at keeps a huge home folder from stalling Settings;
 * `complete` says whether everything was looked at.
 */
export async function findClones(o: { roots: string[]; host?: string; fs: FinderFs; join: (a: string, b: string) => string; depth?: number; budget?: number; skip?: string[] }): Promise<{ clones: FoundClone[]; complete: boolean }> {
  const depth = o.depth ?? 3, skip = new Set(o.skip ?? []);
  let budget = o.budget ?? 4000;
  const clones: FoundClone[] = [];
  let level = o.roots.filter((r) => !skip.has(r));
  for (let d = 0; d <= depth && level.length; d++) {
    const next: string[] = [];
    for (const dir of level) {
      if (budget-- <= 0) return { clones, complete: false };
      if (d > 0) {
        const config = await o.fs.read(o.join(o.join(dir, '.git'), 'config'));
        if (config !== undefined) {
          const repo = cloneRepo(config, o.host);
          if (repo) clones.push({ repo, path: dir });
          continue; // a clone's own folders are its code, not more clones
        }
      }
      if (d === depth) continue;
      for (const name of await o.fs.folders(dir)) {
        const child = o.join(dir, name);
        if (!name.startsWith('.') && !SKIP.has(name) && !skip.has(child)) next.push(child);
      }
    }
    level = next;
  }
  return { clones, complete: true };
}
