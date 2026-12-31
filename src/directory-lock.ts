import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";

export type DirectoryLock = { release(): void };

const LOCK_FILE = ".lock";

/**
 * Creates `path` and locks it for this process. A lock whose process is gone, such as one left by
 * a killed build, is taken over, and so is one older than `staleMs`: another process can have the
 * ID by now. Returns undefined while a live process holds the lock.
 */
export function claimDirectory(path: string, staleMs = Infinity): DirectoryLock | undefined {
  mkdirSync(path, { recursive: true });
  const lockFile = join(path, LOCK_FILE);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockFile, "wx");
      writeSync(fd, `${process.pid}\n`);
      closeSync(fd);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (isHeld(lockFile, staleMs)) return undefined;
      rmSync(lockFile, { force: true });
      continue;
    }
    let held = true;
    return {
      release() {
        if (!held) return;
        held = false;
        // Not when another process took it over as stale.
        if (readPid(lockFile) === process.pid) rmSync(lockFile, { force: true });
      },
    };
  }
  return undefined;
}

/** Whether a live process holds the lock of `path`, without taking it. */
export function isClaimed(path: string, staleMs = Infinity): boolean {
  return isHeld(join(path, LOCK_FILE), staleMs);
}

function isHeld(lockFile: string, staleMs: number): boolean {
  const written = statSync(lockFile, { throwIfNoEntry: false })?.mtimeMs;
  if (written === undefined || Date.now() - written > staleMs) return false;
  // Its owner writes the ID just after it creates the file.
  const pid = readPid(lockFile);
  return pid === undefined ? Date.now() - written < 1000 : isAlive(pid);
}

function readPid(lockFile: string): number | undefined {
  try {
    const pid = Number.parseInt(readFileSync(lockFile, "utf8"), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
