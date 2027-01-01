import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { findConfig, loadProject } from "./config.ts";
import { cleanDerivedData } from "./derived-data.ts";
import { currentLane } from "./lanes.ts";
import { isRunning, say, simctl, stopServer, trySimctl } from "./process.ts";
import { isShared, unshare } from "./remote.ts";
import { stopHelper } from "./serve-sim.ts";
import {
  CACHE,
  hoursSince,
  lane,
  lastUsed,
  readState,
  recordEvent,
  writeState,
  type Lane,
  type State,
} from "./session.ts";
import {
  checkouts,
  deleteSimulator,
  idleSimulators,
  listSimulators,
  type Simulator,
} from "./simulators.ts";

/** Stops one lane's servers, serve-sim and simulator. Never another lane's. */
async function stopLane(own: Lane, state: State): Promise<boolean> {
  let stopped = await stopServer("Metro", state.metro);
  for (const [name, server] of Object.entries(state.servers)) {
    stopped = (await stopServer(name, server)) || stopped;
  }
  stopped = (await unshare(state.remote)) || stopped;
  stopped = (await unshare(state.watchRemote)) || stopped;
  if (state.serveSim && (await stopHelper(state.serveSim))) {
    say("Input", "serve-sim stopped");
    stopped = true;
  }
  if (state.watchServeSim) await stopHelper(state.watchServeSim);
  delete state.serveSim;
  delete state.serveSimUrl;
  delete state.watchServeSim;
  writeState(own.directory, state);
  for (const { udid, name, state: power } of listSimulators()) {
    if (power !== "Booted" || (name !== own.simulator && name !== own.watch)) continue;
    simctl("shutdown", udid);
    say("Simulator", `shut down ${name}`);
    stopped = true;
  }
  return stopped;
}

export async function down() {
  const { lane: own, state } = await currentLane();
  if (!existsSync(own.directory) || !(await stopLane(own, state))) {
    console.log("Nothing is running.");
  }
}

/** Every lane with a state folder, of every project on this Mac. */
export function allLanes(cache = CACHE): { project: string; lane: Lane; state: State }[] {
  const root = join(cache, "lanes");
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((project) =>
    readdirSync(join(root, project)).flatMap((id) => {
      const state = readState(join(root, project, id));
      return state.checkout ? [{ project, lane: lane(project, state.checkout, cache), state }] : [];
    }),
  );
}

/**
 * Lanes of `candidates` whose simulator is booted, but not by `simlane up`, for example by
 * `simctl boot`. They have no state, and would hold a place under the limit for ever. A lane with
 * state is not one of them, even when an old simlane did not record when it was used.
 */
export function strayLanes(
  candidates: readonly Lane[],
  simulators: readonly Simulator[],
): { lane: Lane; simulator: Simulator; used: Date }[] {
  return candidates.flatMap((own) => {
    if (readState(own.directory).checkout) return [];
    const simulator = simulators.find(
      ({ name, state }) => name === own.simulator && state === "Booted",
    );
    if (!simulator?.lastUsedAt) return [];
    // `tap` and `shot` record their use without `simlane up` too.
    const times = [Date.parse(simulator.lastUsedAt), lastUsed(own.directory)?.getTime() ?? 0];
    return [{ lane: own, simulator, used: new Date(Math.max(...times)) }];
  });
}

/** A lane for each worktree of this repository, and of every repository that has a lane. */
async function worktreeLanes(): Promise<Lane[]> {
  const roots = new Map(
    allLanes().flatMap(({ project, state }) =>
      existsSync(state.checkout) ? [[project, state.checkout] as const] : [],
    ),
  );
  if (findConfig(process.cwd())) {
    const { config, checkout } = await loadProject();
    roots.set(config.name, checkout);
  }
  return [...roots].flatMap(([project, root]) => {
    try {
      return checkouts(root).map((path) => lane(project, path));
    } catch {
      return []; // No longer a Git repository.
    }
  });
}

type RunningLane = {
  id: string;
  simulator: string;
  booted: boolean;
  /** For a message: where it is, or how it started. */
  origin: string;
  /** Undefined when an old simlane did not record it. */
  used: () => Date | undefined;
  shared: () => boolean;
  stop: () => Promise<void>;
  stray?: true;
};

/** Every lane, of every project, with a booted simulator or a running server. */
async function runningLanes(): Promise<RunningLane[]> {
  const simulators = listSimulators();
  const booted = new Set(
    simulators.flatMap(({ name, state }) => (state === "Booted" ? [name] : [])),
  );
  const lanes = allLanes().flatMap(({ lane: own, state }): RunningLane[] => {
    const servers = [state.metro, ...Object.values(state.servers)];
    if (!booted.has(own.simulator) && !servers.some((server) => isRunning(server))) return [];
    return [
      {
        id: own.id,
        simulator: own.simulator,
        booted: booted.has(own.simulator),
        origin: state.checkout,
        used: () => lastUsed(own.directory),
        shared: () => isShared(state.remote) || isShared(state.watchRemote),
        stop: async () => void (await stopLane(own, state)),
      },
    ];
  });
  const strays = strayLanes(await worktreeLanes(), simulators).map(
    ({ lane: own, simulator, used }): RunningLane => ({
      id: own.id,
      simulator: own.simulator,
      booted: true,
      origin: "booted without `simlane up`",
      used: () => {
        const now = lastUsed(own.directory);
        return now && now > used ? now : used;
      },
      shared: () => false,
      stop: async () => {
        for (const { udid, name, state } of simulators) {
          if (state === "Booted" && (udid === simulator.udid || name === own.watch)) {
            trySimctl("shutdown", udid);
          }
        }
      },
      stray: true,
    }),
  );
  return [...lanes, ...strays];
}

const describeIdle = ({ simulator, origin }: RunningLane, hours: number) =>
  `${simulator}: idle for ${hours.toFixed(1)} hours (${origin})`;

/**
 * Stops the running lanes, of every project, that nobody used for `hours`. A simulator keeps its
 * app and data, so `simlane up` in that checkout brings the lane back in a minute or two.
 */
export async function stopIdleLanes(options: {
  hours: number;
  dryRun?: boolean;
  /** The id of a lane to leave alone. */
  except?: string;
}): Promise<number> {
  let count = 0;
  for (const running of await runningLanes()) {
    if (running.id === options.except) continue;
    // Read just before the stop: stopping the lanes before this one takes seconds.
    const used = running.used();
    if (!used || hoursSince(used) < options.hours) continue;
    count += 1;
    const idle = describeIdle(running, hoursSince(used));
    if (options.dryRun) {
      console.log(`Would stop ${idle}.`);
      continue;
    }
    say("Idle", `stopping ${idle}`);
    await running.stop();
    const { id, stray } = running;
    recordEvent({ event: "idle-stop", lane: id, hours: hoursSince(used), stray });
  }
  return count;
}

/** The lane to stop when another needs its place: the one idle for longest, if long enough. */
export function laneToReclaim<
  T extends Pick<RunningLane, "id" | "simulator" | "booted" | "used" | "shared">,
>(
  lanes: readonly T[],
  options: { hours: number; except: string; starting: readonly string[] },
): T | undefined {
  return lanes
    .flatMap((entry) => {
      const used = entry.used();
      const spare =
        entry.booted && entry.id !== options.except && !options.starting.includes(entry.simulator);
      return spare && used && hoursSince(used) >= options.hours ? [{ entry, used }] : [];
    })
    .sort((left, right) => left.used.getTime() - right.used.getTime())
    .find(({ entry }) => !entry.shared())?.entry;
}

/** Stops one lane that nobody used for `hours`, so another can boot. Says whether it did. */
export async function reclaimPlace(options: {
  hours: number;
  except: string;
  starting: readonly string[];
}): Promise<boolean> {
  const running = laneToReclaim(await runningLanes(), options);
  const used = running?.used();
  if (!running || !used) return false;
  const hours = hoursSince(used);
  say("Limit", `every place is taken; stopping ${describeIdle(running, hours)}`);
  await running.stop();
  recordEvent({ event: "reclaim", lane: running.id, hours, stray: running.stray });
  return true;
}

/**
 * Stops and deletes the lanes whose checkout is gone, or only the one of `worktree`, which a
 * cleanup script passes just before it removes that worktree.
 */
export async function clean(options: { worktree?: string; dryRun: boolean; quiet?: boolean }) {
  const simulators = listSimulators();
  const targets = allLanes().filter(({ state }) =>
    options.worktree ? state.checkout === options.worktree : !existsSync(state.checkout),
  );
  if (options.worktree && targets.length === 0 && findConfig(process.cwd())) {
    // The state can be lost while the simulator remains, and its name follows from the path.
    const { config } = await loadProject();
    const own = lane(config.name, options.worktree);
    if (simulators.some(({ name }) => name === own.simulator)) {
      targets.push({ project: config.name, lane: own, state: readState("", options.worktree) });
    }
  }
  for (const { lane: own, state } of targets) {
    if (options.dryRun) {
      console.log(`Would delete ${own.simulator} (${state.checkout}).`);
      continue;
    }
    await stopLane(own, state);
    for (const { udid, name } of simulators) {
      if (name === own.simulator || name === own.watch) deleteSimulator(udid);
    }
    rmSync(own.directory, { recursive: true, force: true });
    console.log(`Deleted ${own.simulator}.`);
  }
  if (targets.length === 0 && !options.quiet) console.log("No lanes to delete.");
  cleanDerivedData(options);
}

/**
 * Deletes this project's simulators that nobody booted for `days`. Their worktrees stay, and so
 * does a copy of the app, so a new lane still needs no build.
 */
export async function cleanIdle(options: { days: number; dryRun: boolean; quiet?: boolean }) {
  const project = await loadProject();
  const names = checkouts(project.checkout).flatMap((path) => {
    const { simulator, watch } = lane(project.config.name, path);
    return [simulator, watch];
  });
  const simulators = listSimulators();
  const before = new Date(Date.now() - options.days * 24 * 60 * 60 * 1000);
  const idle = idleSimulators(simulators, new Set(names), before);
  for (const { udid, name, lastUsedAt } of idle) {
    const used = `last booted ${lastUsedAt!.slice(0, 10)}`;
    if (options.dryRun) {
      console.log(`Would delete ${name}: ${used}.`);
    } else {
      deleteSimulator(udid);
      console.log(`Deleted ${name}: ${used}.`);
    }
  }
  if (idle.length === 0 && !options.quiet) console.log(`No shut-down simulator to delete: each was booted in the last ${options.days} days.`);
}
