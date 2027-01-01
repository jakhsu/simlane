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
 * `group` runs `remote-serve.ts`, which shows `target` at `url`, and stops the lane when nobody used
 * it for `hours`. `target` is the simulator's serve-sim, whose pid is `helper`: the page ends with it.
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
  /** Where that helper answers. */
  serveSimUrl?: string;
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
/** Written by `remote-serve.ts`, which would keep its own lane in use with them. */
const NOT_USE = ["remote.log", "watchRemote.log"];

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
    .filter((name) => name === USED || (name.endsWith(".log") && !NOT_USE.includes(name)))
    .map((name) => statSync(join(directory, name)).mtimeMs);
  return new Date(Math.max(...times));
}

const HOUR = 60 * 60 * 1000;

export function hoursSince(date: Date, now = Date.now()): number {
  return (now - date.getTime()) / HOUR;
}

/**
 * After how many hours `simlane up` stops another lane, also when there is room, and a shared lane
 * stops itself. 0 turns it off.
 */
export function idleHours(value: string | undefined): number {
  if (value === undefined || value === "") return 1;
  const hours = Number(value);
  if (!(hours >= 0)) throw new Error(`SIMLANE_IDLE_HOURS must be 0 or more, not "${value}".`);
  return hours;
}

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
