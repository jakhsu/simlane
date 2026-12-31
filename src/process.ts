import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, statSync } from "node:fs";
import type { Env } from "./config.ts";
import type { ServerState } from "./session.ts";

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function say(name: string, message: string) {
  console.log(`${name}: ${message}`);
}

/** Output only. For a command that may fail as part of normal work. */
export function attempt(argv: readonly string[], options: { cwd?: string; env?: Env } = {}) {
  const [executable, ...args] = argv;
  const result = spawnSync(executable!, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    ok: !result.error && result.status === 0,
    status: result.status,
    missing: (result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT",
    stdout: result.stdout ?? "",
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim(),
  };
}

export function run(argv: readonly string[], options: { cwd?: string; env?: Env } = {}): string {
  const result = attempt(argv, options);
  if (result.missing) throw new Error(`\`${argv[0]}\` is not installed. Run \`simlane doctor\`.`);
  if (!result.ok) throw new Error(`\`${argv.join(" ")}\` failed.\n${result.output}`);
  return result.stdout;
}

/** Shows the command's own output, for builds. */
export function runVisible(argv: readonly string[], options: { cwd?: string; env?: Env } = {}) {
  const [executable, ...args] = argv;
  const result = spawnSync(executable!, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`\`${argv.join(" ")}\` failed.`);
}

export const simctl = (...args: string[]) => run(["xcrun", "simctl", ...args]);
export const trySimctl = (...args: string[]) => attempt(["xcrun", "simctl", ...args]);

const plain = (text: string) => text.replace(/\u001B\[[0-9;]*m/g, "");

export function logSize(file: string): number {
  return existsSync(file) ? statSync(file).size : 0;
}

export function logSince(file: string, offset: number): string {
  return existsSync(file) ? plain(readFileSync(file).subarray(offset).toString("utf8")) : "";
}

export function tail(file: string, lines = 15): string {
  return logSince(file, 0).trimEnd().split("\n").slice(-lines).join("\n");
}

/** Runs `check` twice a second until it returns a value. It may throw to stop early. */
export async function waitFor<T>(
  check: () => T | undefined | Promise<T | undefined>,
  timeoutMs: number,
  message: () => string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(message());
    await sleep(500);
  }
}

export function listeningProcess(port: number): number | undefined {
  const found = attempt(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
  const pid = Number(found.stdout.trim().split("\n")[0]);
  return pid > 0 ? pid : undefined;
}

function processGroup(pid: number): number | undefined {
  const group = Number(attempt(["ps", "-o", "pgid=", "-p", String(pid)]).stdout.trim());
  return group > 0 ? group : undefined;
}

/** True only for a server simlane started: its process group holds the port. */
export function isRunning(server: ServerState | undefined): server is ServerState {
  if (!server) return false;
  const pid = listeningProcess(server.port);
  return pid !== undefined && processGroup(pid) === server.group;
}

export async function stopServer(name: string, server: ServerState | undefined) {
  if (!isRunning(server)) return false;
  process.kill(-server.group, "SIGTERM");
  await waitFor(
    () => (listeningProcess(server.port) === undefined ? true : undefined),
    15_000,
    () => `${name} did not stop. Its process group is ${server.group}.`,
  );
  say(name, `stopped (port ${server.port})`);
  return true;
}

export function firstFreePort(
  preferred: number,
  taken: (port: number) => boolean,
  tries = 20,
): number {
  for (let port = preferred; port < preferred + tries; port += 1) {
    if (!taken(port)) return port;
  }
  throw new Error(`Ports ${preferred} to ${preferred + tries - 1} are all taken.`);
}

export async function startServer(options: {
  argv: readonly string[];
  cwd: string;
  env: Env;
  log: string;
  ready: RegExp;
  timeoutMs: number;
}): Promise<number> {
  const env: Env = { ...process.env, ...options.env };
  // CI turns off Metro's file watcher, so the app would keep showing old code.
  delete env.CI;
  const output = openSync(options.log, "w");
  const [executable, ...args] = options.argv;
  const child = spawn(executable!, args, {
    cwd: options.cwd,
    env,
    detached: true,
    stdio: ["ignore", output, output],
  });
  closeSync(output);
  child.unref();
  let exitCode: number | undefined;
  child.once("exit", (code) => {
    exitCode = code ?? 1;
  });
  const group = await new Promise<number>((done, reject) => {
    child.once("spawn", () => done(child.pid!));
    child.once("error", reject);
  });
  try {
    await waitFor(
      () => {
        if (options.ready.test(logSince(options.log, 0))) return true;
        if (exitCode !== undefined) throw new Error(`It exited with code ${exitCode}.`);
        return undefined;
      },
      options.timeoutMs,
      () => `It was not ready after ${options.timeoutMs / 1000} seconds.`,
    );
  } catch (error) {
    if (exitCode === undefined) process.kill(-group, "SIGTERM");
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${reason} Log: ${options.log}\n${tail(options.log)}`);
  }
  return group;
}

export function defaultBranch(repo: string): string {
  const head = attempt(["git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], {
    cwd: repo,
  });
  return head.ok ? head.stdout.trim().replace(/^origin\//, "") : "main";
}
