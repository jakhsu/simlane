/**
 * Xcode keeps one DerivedData folder per workspace path, several gigabytes for a React Native
 * app, and `git worktree remove` leaves it behind.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DERIVED_DATA = join(homedir(), "Library/Developer/Xcode/DerivedData");

// Only per-workspace folders carry this hash suffix. The others, such as
// ModuleCache.noindex, are caches shared by every project.
const PROJECT_FOLDER = /-[a-z]{28}$/;

export type Folder = { name: string; workspace: string };

/**
 * Folders to delete: their workspace is gone, and it was inside `within` when given. A folder that
 * names no workspace stays, because a build that is still running may own it.
 */
export function planRemoval(
  folders: Folder[],
  exists: (path: string) => boolean,
  within?: string,
): Folder[] {
  return folders.filter((folder) => {
    if (!PROJECT_FOLDER.test(folder.name)) return false;
    if (!folder.workspace || exists(folder.workspace)) return false;
    return within === undefined || isInside(folder.workspace, within);
  });
}

function isInside(path: string, directory: string) {
  const parent = directory.replace(/\/+$/, "");
  return path === parent || path.startsWith(`${parent}/`);
}

function readFolders(root: string): Folder[] {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => PROJECT_FOLDER.test(name) && lstatSync(join(root, name)).isDirectory())
    .map((name) => {
      const result = spawnSync(
        "/usr/libexec/PlistBuddy",
        ["-c", "Print :WorkspacePath", join(root, name, "info.plist")],
        { encoding: "utf8" },
      );
      return { name, workspace: result.status === 0 ? result.stdout.trim() : "" };
    });
}

function size(path: string) {
  return spawnSync("du", ["-sh", path], { encoding: "utf8" }).stdout.split("\t")[0] || "?";
}

/** Deletes or, with `dryRun`, lists the orphaned folders. Does nothing off macOS. */
export function cleanDerivedData(options: { worktree?: string; dryRun?: boolean; quiet?: boolean } = {}) {
  if (process.platform !== "darwin") return;
  const within = options.worktree === undefined ? undefined : resolve(options.worktree);
  const remove = planRemoval(readFolders(DERIVED_DATA), existsSync, within);
  for (const folder of remove) {
    const path = join(DERIVED_DATA, folder.name);
    const line = `${path} (${size(path)}, workspace ${folder.workspace})`;
    if (options.dryRun) {
      console.log(`Would delete ${line}.`);
      continue;
    }
    try {
      rmSync(path, { recursive: true, force: true });
      console.log(`Deleted ${line}.`);
    } catch (error) {
      console.log(`Kept ${path}: ${error}`);
    }
  }
  if (remove.length === 0 && !options.quiet) console.log("No orphaned DerivedData folders.");
}
