import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attempt, firstFreePort, listeningProcess, say, startServer, waitFor } from "./process.ts";
import { acceptsToken } from "./serve-sim.ts";
import { CACHE, type RemoteState } from "./session.ts";

const TAILSCALE = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
const FIRST_PORT = 7300;

export type Tailnet = { cli: string; host: string; https: boolean };

/** What `tailscale status --json` says of this Mac. Throws when it is not on a tailnet. */
export function parseTailnet(json: string, cli: string, allowHttps = true): Tailnet {
  const status = JSON.parse(json) as {
    BackendState?: string;
    Self?: { DNSName?: string };
    CertDomains?: string[] | null;
  };
  const host = status.Self?.DNSName?.replace(/\.$/, "");
  if (status.BackendState !== "Running" || !host) {
    throw new Error("--remote needs Tailscale to be connected. Open Tailscale and sign in.");
  }
  return { cli, host, https: allowHttps && (status.CertDomains ?? []).includes(host) };
}

export function tailnet(): Tailnet {
  for (const cli of TAILSCALE) {
    const result = attempt([cli, "status", "--json"]);
    if (result.missing) continue;
    if (!result.stdout.trim().startsWith("{")) {
      throw new Error(`\`${cli} status\` failed.\n${result.output}`);
    }
    return parseTailnet(result.stdout, cli, process.env.SIMLANE_REMOTE_HTTPS !== "0");
  }
  throw new Error("--remote needs Tailscale, on this Mac and on the phone: https://tailscale.com/download");
}

/**
 * One token for every lane on this Mac. Browsers share a cookie between the ports of a host, so
 * with a token per lane, opening one lane would sign the phone out of the others.
 */
export function remoteToken(cache = CACHE): string {
  const file = join(cache, "remote-token");
  if (!existsSync(file)) {
    mkdirSync(cache, { recursive: true });
    try {
      writeFileSync(file, randomBytes(24).toString("hex"), { mode: 0o600, flag: "wx" });
    } catch (error) {
      // Another lane's `up` can create it first.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  return readFileSync(file, "utf8").trim();
}

/** The token is in the fragment, which a browser never sends, so no log holds it. */
export const remoteLink = (remote: RemoteState) => `${remote.url}/#token=${remoteToken()}`;

/** True only while the process that simlane started still shares this port. */
export function isShared(remote: RemoteState | undefined): remote is RemoteState {
  if (!remote) return false;
  const command = attempt(["ps", "-o", "command=", "-p", String(remote.group)]).stdout;
  return command.includes(`/remote-serve.ts `) && command.includes(` ${remote.port} ${remote.target} `);
}

/**
 * Shows serve-sim's page to the devices of the tailnet. `tailscale serve` in the foreground keeps
 * no setting: the page is gone when the process ends. serve-sim stays on loopback, so the macOS
 * firewall, which blocks each new Homebrew Node without a word, does not matter.
 */
export async function share(options: {
  tailnet: Tailnet;
  target: string;
  /** Without a connected device. 0 is for ever. */
  hours: number;
  /** The lane's, where a connected device counts as use. */
  directory: string;
  known: RemoteState | undefined;
  log: string;
  save: (remote: RemoteState) => void;
}): Promise<RemoteState> {
  const { target, hours, directory, known, log, save } = options;
  const { cli, host, https } = options.tailnet;
  const scheme = https ? "https" : "http";
  const live = isShared(known);
  const same = live && known.target === target && known.hours === hours;
  if (same && known.url.startsWith(`${scheme}://${host}:`)) return known;
  if (live) await unshare(known);
  // The same port again when it is free, so the page on the phone only needs a reload.
  const port = firstFreePort(
    known?.port ?? FIRST_PORT,
    (candidate) => listeningProcess(candidate) !== undefined,
  );
  const group = await startServer({
    argv: [
      ...[process.execPath, join(import.meta.dir, "remote-serve.ts")],
      ...[cli, scheme, String(port), target, String(hours), directory],
    ],
    cwd: "/",
    env: {},
    log,
    ready: /Available within your tailnet/,
    timeoutMs: 30_000,
  });
  const remote = { group, port, target, url: `${scheme}://${host}:${port}`, hours };
  save(remote);
  // The first HTTPS request waits for the certificate, so it is made here and not on the phone.
  const token = remoteToken();
  await waitFor(
    async () => (await acceptsToken(remote.url, token)) || undefined,
    60_000,
    () => "no answer",
  ).then(
    () => say("Remote", `shared on the tailnet, port ${port}`),
    () => say("Remote", `this Mac cannot open ${remote.url} itself; try it on the phone. Log: ${log}`),
  );
  return remote;
}

export async function unshare(remote: RemoteState | undefined): Promise<boolean> {
  if (!isShared(remote)) return false;
  const { port } = remote;
  process.kill(-remote.group, "SIGTERM");
  await waitFor(
    () => (listeningProcess(port) === undefined ? true : undefined),
    15_000,
    () => `\`tailscale serve\` did not stop. Its process group is ${remote.group}.`,
  );
  say("Remote", `no longer shared (port ${port})`);
  return true;
}
