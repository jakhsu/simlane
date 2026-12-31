import { existsSync } from "node:fs";
import { allLanes } from "./down.ts";
import { attempt, isRunning } from "./process.ts";
import { isShared, remoteLink } from "./remote.ts";
import { watchPages } from "./serve-sim.ts";
import { hoursSince, lastUsed } from "./session.ts";
import { listSimulators } from "./simulators.ts";

/** Memory in GB and process count, or undefined without simslim. */
export function measure(udid: string): { processes: number; gigabytes: number } | undefined {
  const match = /(\d+) processes, ([\d.]+) (GB|MB)/.exec(attempt(["simslim", "measure", udid]).stdout);
  if (!match) return undefined;
  const size = Number(match[2]);
  return { processes: Number(match[1]), gigabytes: match[3] === "MB" ? size / 1024 : size };
}

export function status() {
  const lanes = new Map(allLanes().map((entry) => [entry.lane.simulator, entry]));
  const watches = new Map(allLanes().map((entry) => [entry.lane.watch, entry]));
  const simulators = listSimulators();
  const pages = watchPages(
    simulators.filter(({ state }) => state === "Booted").map(({ udid }) => udid),
  );
  for (const { name, udid, state, lastUsedAt } of simulators) {
    const own = lanes.get(name);
    if (state !== "Booted" && !own) continue;
    const watchOf = watches.get(name);
    const memory = state === "Booted" ? measure(udid) : undefined;
    const servers = own
      ? Object.entries({ ...own.state.servers, Metro: own.state.metro })
          .filter(([, server]) => isRunning(server))
          .map(([server, info]) => `${server} :${info!.port}`)
      : [];
    const used = own && lastUsed(own.lane.directory);
    const remote = own ? own.state.remote : watchOf?.state.watchRemote;
    const running = state === "Booted" || servers.length > 0;
    const notes = [
      state === "Shutdown" && lastUsedAt
        ? `shutdown, last booted ${lastUsedAt.slice(0, 10)}`
        : state.toLowerCase(),
      memory && `${memory.gigabytes.toFixed(1)} GB in ${memory.processes} processes`,
      running && used && `idle for ${hoursSince(used).toFixed(1)} hours`,
      ...servers,
      pages.has(udid) && `watch it: ${pages.get(udid)}`,
      isShared(remote) && `on your phone: ${remoteLink(remote)}`,
      (own ?? watchOf)?.state.checkout ?? "not a lane",
      own && !existsSync(own.state.checkout) && "checkout is gone; `simlane clean` deletes it",
    ].filter(Boolean);
    console.log(`${name} (${udid})\n  ${notes.join(" · ")}`);
  }
}
