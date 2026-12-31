export declare const CACHE: string;
/** `key` is what the server was started with. A different key means it must restart. */
export type ServerState = {
    port: number;
    group: number;
    key: string;
};
/**
 * `group` runs `remote-serve.ts`, which shows `target` at `url`, until no device was connected for
 * `hours`. `target` is the simulator's serve-sim, whose pid is `helper`: the page ends with it.
 */
export type RemoteState = {
    group: number;
    port: number;
    target: string;
    helper: number;
    url: string;
    hours: number;
};
export type State = {
    checkout: string;
    host?: string;
    servers: Record<string, ServerState>;
    metro?: ServerState;
    /** Simulator UDID to what the app's config remembered about it. */
    memory: Record<string, Record<string, string>>;
    /** The simulator whose serve-sim helper simlane started. */
    serveSim?: string;
    /** The same for the Watch. */
    watchServeSim?: string;
    /** The simulator's page on the tailnet. It stays here after a stop, to use the same port again. */
    remote?: RemoteState;
    /** The same for the Watch. */
    watchRemote?: RemoteState;
};
export type Lane = {
    id: string;
    simulator: string;
    watch: string;
    directory: string;
};
/** Logs and state outlive the command, and Metro watches the checkout, so they live outside it. */
export declare function lane(project: string, checkout: string, cache?: string): Lane;
export declare function readState(directory: string, checkout?: string): State;
export declare function writeState(directory: string, state: State): void;
export declare function markUsed(directory: string): void;
/**
 * When somebody last ran a command on the lane, or its servers last wrote a log: Metro writes one
 * when a file changes, and nothing while the app sits still. Undefined for a lane of a simlane
 * that did not record its commands, because it can be in use without a trace.
 */
export declare function lastUsed(directory: string): Date | undefined;
export declare function hoursSince(date: Date, now?: number): number;
/** After how many hours `simlane up` stops another lane, also when there is room. 0 turns it off. */
export declare const idleHours: (value: string | undefined) => number;
/** After how many hours without a connected device a shared simulator is shared no more. */
export declare const remoteIdleHours: (value: string | undefined) => number;
export declare function writeJson(file: string, value: unknown): void;
/** A local history of runs and refusals, so limits can be set from numbers. Never sent anywhere. */
export declare function recordEvent(event: Record<string, unknown>, cache?: string): void;
