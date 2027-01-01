import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "./config.ts";
import { attempt, say, waitFor } from "./process.ts";

/** The pinned copy that simlane depends on. `npx serve-sim` would start slower and could drift. */
export function serveSimBinary(from = import.meta.dir): string {
  for (let directory = from; ; directory = dirname(directory)) {
    const file = join(directory, "node_modules/serve-sim/dist/serve-sim.js");
    if (existsSync(file)) return file;
    if (dirname(directory) === directory) {
      throw new Error("serve-sim is not installed. Run `bun install` where simlane is installed.");
    }
  }
}

export function serveSim(argv: readonly string[], env?: Env) {
  return attempt(["node", serveSimBinary(), ...argv], { env });
}

export function serveSimJson<T>(argv: readonly string[], env?: Env): T {
  const { ok, output, stdout } = serveSim(argv, env);
  if (!ok) throw new Error(`\`serve-sim ${argv.join(" ")}\` failed.\n${output}`);
  return JSON.parse(stdout) as T;
}

/** One accessibility read straight from the helper at `url`, without starting node for it. */
export async function readScreen<T>(url: string, udid: string): Promise<T> {
  const response = await fetch(new URL(`/helper/${udid}/ax/snapshot`, url), {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`serve-sim answered ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

type Entry = { device?: string; url?: string; pid?: number };
export type Helper = { url: string; pid: number };

/**
 * `serve-sim --list -q` prints one helper as an object and several as `streams`. Its device
 * argument does not filter, and `--kill <UDID>` stops every helper when that device has none, so
 * this picks the UDID's entry, and helpers are stopped by their own pid.
 */
export function helperFromList(json: string, udid: string): Helper | undefined {
  const list = JSON.parse(json) as Entry & { running?: boolean; streams?: Entry[] };
  const entries = list.streams ?? (list.running ? [list] : []);
  const entry = entries.find((candidate) => candidate.device === udid);
  return entry?.url && entry.pid ? { url: entry.url, pid: entry.pid } : undefined;
}

function listHelpers(): string {
  const { ok, stdout, output } = serveSim(["--list", "-q"]);
  if (!ok) throw new Error(`\`serve-sim --list\` failed.\n${output}`);
  return stdout;
}

export function findHelper(udid: string): Helper | undefined {
  return helperFromList(listHelpers(), udid);
}

/** The page that shows each simulator live, in a browser on this Mac. */
export function watchPages(udids: readonly string[]): ReadonlyMap<string, string> {
  if (udids.length === 0) return new Map();
  const list = listHelpers();
  return new Map(
    udids.flatMap((udid) => {
      const helper = helperFromList(list, udid);
      return helper ? [[udid, helper.url] as const] : [];
    }),
  );
}

export async function stopHelper(udid: string): Promise<boolean> {
  const helper = findHelper(udid);
  if (!helper) return false;
  process.kill(helper.pid, "SIGTERM");
  await waitFor(
    () => (findHelper(udid) ? undefined : true),
    15_000,
    () => `serve-sim did not stop. Its pid is ${helper.pid}.`,
  );
  return true;
}

/** Whether a request from another device gets in with `token`. The header marks it as one. */
export async function acceptsToken(url: string, token: string): Promise<boolean> {
  const headers = { Authorization: `Bearer ${token}`, "X-Forwarded-For": "simlane" };
  const signal = AbortSignal.timeout(20_000);
  return fetch(url, { headers, signal }).then(
    ({ ok }) => ok,
    () => false,
  );
}

/** Mbps. What serve-sim itself uses for a tunnel. */
const REMOTE_BITRATE = "5";

/**
 * After an input repair the old helper keeps the lost connection, so it starts again. With a
 * `token` it also answers other devices; requests from this Mac never need the token.
 */
export async function startHelper(udid: string, restart: boolean, token?: string): Promise<string> {
  const running = findHelper(udid);
  if (running && !restart && (!token || (await acceptsToken(running.url, token)))) {
    return running.url;
  }
  if (running) await stopHelper(udid);
  const { url } = serveSimJson<{ url: string }>(
    ["--detach", "-q", "--exit-on-simulator-shutdown", udid],
    // In the environment, because every user of the Mac can read a command line.
    token
      ? {
          SERVE_SIM_AUTH_TOKEN: token,
          SERVE_SIM_MAX_BITRATE: process.env.SERVE_SIM_MAX_BITRATE || REMOTE_BITRATE,
        }
      : undefined,
  );
  say("Input", `serve-sim started (${url})`);
  return url;
}
