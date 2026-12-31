import type { AppContext, FlagValues } from "./config.ts";
import { type Current } from "./lanes.ts";
import type { Simulator } from "./simulators.ts";
export declare class NativeCodeMismatch extends Error {
}
/** The context of the lane that `simlane up` left running. */
export declare function runningApp(current: Current, simulator: Simulator, relaunch?: boolean): AppContext;
export declare function appContext(options: {
    current: Current;
    udid: string;
    simulatorName: string;
    checkout: string;
    host: string;
    flags: FlagValues;
    say: AppContext["say"];
    run: AppContext["run"];
    metroPort: number;
    metroUrl: string;
    metroLog: string;
    servers: AppContext["servers"];
    relaunch: boolean;
    memory: Record<string, string>;
}): AppContext;
