import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { claimDirectory, isClaimed, type DirectoryLock } from "./directory-lock.ts";
import { sleep } from "./process.ts";
import { CACHE } from "./session.ts";

const MINUTE = 60 * 1000;
/** A lock older than this was left by a killed `up` whose process ID something else now has. */
const STALE_MS = 30 * MINUTE;

/** Simulators that an `up` is about to boot. Each holds a place under the limit already. */
export function startingSimulators(cache = CACHE): string[] {
  const root = join(cache, "starting");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((entry) => isClaimed(join(root, entry), STALE_MS))
    .map(decodeURIComponent);
}

/**
 * Holds a place under the limit for `simulator`, and waits for one when all are taken. Only the
 * first in the queue looks for a place, so a later `up` cannot take it. Without the lock that
 * this returns, two that start together would both see the last free place.
 */
export async function reservePlace(options: {
  simulator: string;
  /** Why there is no place now, or undefined. It may make one by stopping an idle lane. */
  refusal: (starting: readonly string[]) => string | undefined | Promise<string | undefined>;
  waitMs: number;
  onWait: (reason: string) => void;
  cache?: string;
  pollMs?: number;
  graceMs?: number;
}): Promise<DirectoryLock | undefined> {
  const { simulator, refusal, waitMs, onWait, cache = CACHE, pollMs = 5000, graceMs = 5000 } = options;
  const started = Date.now();
  const starting = () => startingSimulators(cache).filter((name) => name !== simulator);
  let first: DirectoryLock | undefined;
  let told = false;
  try {
    for (;;) {
      first ??= claimDirectory(join(cache, "queue"), waitMs + STALE_MS);
      const reason = first
        ? await refusal(starting())
        : "Another `simlane up` is first in the queue for a simulator.";
      if (first && reason === undefined) {
        // Undefined when a second `up` of the same checkout runs: it needs no place of its own.
        return claimDirectory(join(cache, "starting", encodeURIComponent(simulator)), STALE_MS);
      }
      // When there is a place, the first holds the queue only while it looks.
      const waited = Date.now() - started;
      if (waited >= (first ? waitMs : Math.max(waitMs, graceMs))) throw new Error(reason);
      if (!told && (first || waited > graceMs)) {
        told = true;
        onWait(reason!);
      }
      await sleep(first ? pollMs : Math.min(pollMs, 250));
    }
  } finally {
    first?.release();
  }
}

/**
 * Lets one lane at a time start its servers, boot, install and bundle: that takes most of the CPU for
 * a minute, and several together slow each other and every session. After `waitMs` it goes ahead anyway, because
 * the one before it can be in a build of ten minutes.
 */
export async function takeTurn(options: {
  waitMs: number;
  onWait: () => void;
  cache?: string;
  pollMs?: number;
}): Promise<DirectoryLock | undefined> {
  const { waitMs, onWait, cache = CACHE, pollMs = 500 } = options;
  const deadline = Date.now() + waitMs;
  for (let told = false; ; told = true) {
    const turn = claimDirectory(join(cache, "turn"), STALE_MS);
    if (turn || Date.now() >= deadline) return turn;
    if (!told) onWait();
    await sleep(pollMs);
  }
}

/** How many minutes `up` waits for a place under the limit. 0 refuses at once. */
export const waitMinutes = (value: string | undefined) =>
  minutesSetting("SIMLANE_WAIT_MINUTES", value, 10);

/** After how many idle minutes a lane gives its place to one that needs it. 0 turns it off. */
export const reclaimMinutes = (value: string | undefined) =>
  minutesSetting("SIMLANE_RECLAIM_MINUTES", value, 30);

function minutesSetting(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const minutes = Number(value);
  if (!(minutes >= 0)) throw new Error(`${name} must be 0 or more, not "${value}".`);
  return minutes;
}
