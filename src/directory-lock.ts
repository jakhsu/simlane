import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

export type DirectoryLock = { release(): void };

const LOCK_FILE = ".lock";

/**
 * Creates `path` and locks it for this process. A lock whose process is gone, such as one left by
 * a killed build, is taken over. Returns undefined while a live process holds the lock.
 */
export function claimDirectory(path: string): DirectoryLock | undefined {
  mkdirSync(path, { recursive: true });
  const lockFile = join(path, LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFile, "wx");
      writeSync(fd, `${process.pid}\n`);
      closeSync(fd);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (isAlive(readPid(lockFile))) return undefined;
      rmSync(lockFile, { force: true });
      continue;
    }
    let held = true;
    return {
      release() {
        if (!held) return;
        held = false;
        rmSync(lockFile, { force: true });
      },
    };
  }
  return undefined;
}

function readPid(lockFile: string): number | undefined {
  try {
    const pid = Number.parseInt(readFileSync(lockFile, "utf8"), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function isAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
