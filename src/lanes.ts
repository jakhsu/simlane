import { loadProject, type Project } from "./config.ts";
import { lane, readState, type Lane, type State } from "./session.ts";
import { listSimulators, type Simulator } from "./simulators.ts";

export type Current = { project: Project; lane: Lane; state: State };

export async function currentLane(from?: string): Promise<Current> {
  const project = await loadProject(from);
  const own = lane(project.config.name, project.checkout);
  return { project, lane: own, state: readState(own.directory, project.checkout) };
}

export function bootedSimulator(current: Current): Simulator {
  const own = listSimulators().find(({ name }) => name === current.lane.simulator);
  if (own?.state !== "Booted") {
    throw new Error(
      `This checkout's simulator (${current.lane.simulator}) is not booted. Run \`simlane up\`.`,
    );
  }
  return own;
}

type Target = { appId?: string; deviceName?: string; webSocketDebuggerUrl: string };

export async function debuggerTargets(port: number): Promise<Target[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(5000),
  });
  return (await response.json()) as Target[];
}
