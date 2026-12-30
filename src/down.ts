import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { findConfig, loadProject } from "./config.ts";
import { cleanDerivedData } from "./derived-data.ts";
import { currentLane } from "./lanes.ts";
import { say, simctl, stopServer } from "./process.ts";
import { stopHelper } from "./serve-sim.ts";
import { CACHE, lane, readState, writeState, type Lane, type State } from "./session.ts";
import { deleteSimulator, listSimulators } from "./simulators.ts";

/** Stops one lane's servers, serve-sim and simulator. Never another lane's. */
async function stopLane(own: Lane, state: State): Promise<boolean> {
  let stopped = await stopServer("Metro", state.metro);
  for (const [name, server] of Object.entries(state.servers)) {
    stopped = (await stopServer(name, server)) || stopped;
  }
  if (state.serveSim && (await stopHelper(state.serveSim))) {
    say("Input", "serve-sim stopped");
    stopped = true;
  }
  delete state.serveSim;
  writeState(own.directory, state);
  const simulator = listSimulators().find(({ name }) => name === own.simulator);
  if (simulator?.state === "Booted") {
    simctl("shutdown", simulator.udid);
    say("Simulator", `shut down ${simulator.name}`);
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
 * Stops and deletes the lanes whose checkout is gone, or only the one of `worktree`, which a
 * cleanup script passes just before it removes that worktree.
 */
export async function clean(options: { worktree?: string; dryRun: boolean }) {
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
    const simulator = simulators.find(({ name }) => name === own.simulator);
    if (options.dryRun) {
      console.log(`Would delete ${own.simulator} (${state.checkout}).`);
      continue;
    }
    await stopLane(own, state);
    if (simulator) deleteSimulator(simulator.udid);
    rmSync(own.directory, { recursive: true, force: true });
    console.log(`Deleted ${own.simulator}.`);
  }
  if (targets.length === 0) console.log("No lanes to delete.");
  cleanDerivedData(options);
}
