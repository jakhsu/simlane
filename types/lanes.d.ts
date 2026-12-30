import { type Project } from "./config.ts";
import { type Lane, type State } from "./session.ts";
import { type Simulator } from "./simulators.ts";
export type Current = {
    project: Project;
    lane: Lane;
    state: State;
};
export declare function currentLane(from?: string): Promise<Current>;
export declare function bootedSimulator(current: Current, watch?: boolean): Simulator;
/** The lane of `checkout`, from its own `simlane.config.ts`. */
export declare function laneOf(checkout: string): Promise<Lane>;
/** The Metro that `simlane up` last started for `checkout`. It may have stopped since. */
export declare function laneMetro(checkout: string): Promise<{
    port: number;
    url: string;
} | undefined>;
/** A CDP socket to the app's JavaScript, through the Metro of `checkout`. */
export declare function openDebugger(checkout?: string): Promise<WebSocket>;
type Target = {
    appId?: string;
    deviceName?: string;
    webSocketDebuggerUrl: string;
};
export declare function debuggerTargets(port: number): Promise<Target[]>;
export {};
