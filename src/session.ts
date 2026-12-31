import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export const CACHE = process.env.SIMLANE_HOME || join(homedir(), "Library/Caches/simlane");

/** `key` is what the server was started with. A different key means it must restart. */
export type ServerState = { port: number; group: number; key: string };
/**
 * `group` runs `remote-serve.ts`, which shows `target` at `url`, until no device was connected for
 * `hours`. `target` is the simulator's serve-sim, whose pid is `helper`: the page ends with it.
 */
export type RemoteState = {
  group: number;
  port: number;
  target: string;
  helper: number;
  url: string;
  hours: number;
};
export type State = {
  checkout: string;
  host?: string;
  servers: Record<string, ServerState>;
  metro?: ServerState;
  /** Simulator UDID to what the app's config remembered about it. */
  memory: Record<string, Record<string, string>>;
  /** The simulator whose serve-sim helper simlane started. */
  serveSim?: string;
  /** The same for the Watch. */
  watchServeSim?: string;
  /** The simulator's page on the tailnet. It stays here after a stop, to use the same port again. */
  remote?: RemoteState;
  /** The same for the Watch. */
  watchRemote?: RemoteState;
};

export type Lane = { id: string; simulator: string; watch: string; directory: string };

/** Logs and state outlive the command, and Metro watches the checkout, so they live outside it. */
export function lane(project: string, checkout: string, cache = CACHE): Lane {
  const hash = createHash("sha256").update(checkout).digest("hex").slice(0, 8);
  const id = `${basename(checkout)}-${hash}`;
  const simulator = `${project[0]!.toUpperCase()}${project.slice(1)} ${id}`;
  return {
    id,
    simulator,
    watch: `${simulator} Watch`,
    directory: join(cache, "lanes", project, id),
  };
}

export function readState(directory: string, checkout = ""): State {
  const file = join(directory, "state.json");
  const empty: State = { checkout, servers: {}, memory: {} };
  if (!existsSync(file)) return empty;
  return { ...empty, ...(JSON.parse(readFileSync(file, "utf8")) as Partial<State>) };
}

export function writeState(directory: string, state: State) {
  writeJson(join(directory, "state.json"), state);
}

const USED = "used";

export function markUsed(directory: string) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, USED), "");
}

/**
 * When somebody last ran a command on the lane, or its servers last wrote a log: Metro writes one
 * when a file changes, and nothing while the app sits still. Undefined for a lane of a simlane
 * that did not record its commands, because it can be in use without a trace.
 */
export function lastUsed(directory: string): Date | undefined {
  if (!existsSync(join(directory, USED))) return undefined;
  const times = readdirSync(directory)
    .filter((name) => name === USED || name.endsWith(".log"))
    .map((name) => statSync(join(directory, name)).mtimeMs);
  return new Date(Math.max(...times));
}

const HOUR = 60 * 60 * 1000;

export function hoursSince(date: Date, now = Date.now()): number {
  return (now - date.getTime()) / HOUR;
}

function hoursSetting(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const hours = Number(value);
  if (!(hours >= 0)) throw new Error(`${name} must be 0 or more, not "${value}".`);
  return hours;
}

/** After how many hours `simlane up` stops another lane, also when there is room. 0 turns it off. */
export const idleHours = (value: string | undefined) =>
  hoursSetting("SIMLANE_IDLE_HOURS", value, 4);

/** After how many hours without a connected device a shared simulator is shared no more. */
export const remoteIdleHours = (value: string | undefined) =>
  hoursSetting("SIMLANE_REMOTE_IDLE_HOURS", value, 2);

export function writeJson(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** A local history of runs and refusals, so limits can be set from numbers. Never sent anywhere. */
export function recordEvent(event: Record<string, unknown>, cache = CACHE) {
  mkdirSync(cache, { recursive: true });
  appendFileSync(
    join(cache, "events.jsonl"),
    `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`,
  );
}
