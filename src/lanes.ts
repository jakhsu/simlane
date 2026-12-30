import { loadProject, type Project } from "./config.ts";
import { lane, markUsed, readState, type Lane, type State } from "./session.ts";
import { listSimulators, type Simulator } from "./simulators.ts";

export type Current = { project: Project; lane: Lane; state: State };

export async function currentLane(from?: string): Promise<Current> {
  const project = await loadProject(from);
  const own = lane(project.config.name, project.checkout);
  return { project, lane: own, state: readState(own.directory, project.checkout) };
}

export function bootedSimulator(current: Current, watch = false): Simulator {
  const wanted = watch ? current.lane.watch : current.lane.simulator;
  const own = listSimulators().find(({ name }) => name === wanted);
  if (own?.state !== "Booted") {
    throw new Error(
      `This checkout's simulator (${wanted}) is not booted. Run \`simlane up${watch ? " --watch" : ""}\`.`,
    );
  }
  markUsed(current.lane.directory);
  return own;
}

/** The lane of `checkout`, from its own `simlane.config.ts`. */
export async function laneOf(checkout: string): Promise<Lane> {
  return (await currentLane(checkout)).lane;
}

/** The Metro that `simlane up` last started for `checkout`. It may have stopped since. */
export async function laneMetro(
  checkout: string,
): Promise<{ port: number; url: string } | undefined> {
  const { state } = await currentLane(checkout);
  if (!state.metro || !state.host) return undefined;
  return { port: state.metro.port, url: `http://${state.host}:${state.metro.port}` };
}

/** A CDP socket to the app's JavaScript, through the Metro of `checkout`. */
export async function openDebugger(checkout?: string): Promise<WebSocket> {
  const metro = await laneMetro(checkout ?? process.cwd());
  if (!metro) throw new Error("This checkout has no Metro. Run `simlane up`.");
  const targets = await debuggerTargets(metro.port).catch(() => {
    throw new Error(`Metro does not answer on port ${metro.port}. Run \`simlane up\`.`);
  });
  const target = targets.at(-1);
  if (!target) throw new Error("The app is not connected to Metro. Run `simlane up`.");
  // Metro accepts the socket only from its own origin.
  return new WebSocket(target.webSocketDebuggerUrl, { headers: { Origin: metro.url } } as never);
}

type Target = { appId?: string; deviceName?: string; webSocketDebuggerUrl: string };

export async function debuggerTargets(port: number): Promise<Target[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(5000),
  });
  return (await response.json()) as Target[];
}
