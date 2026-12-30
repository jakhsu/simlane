export declare const CACHE: string;
/** `key` is what the server was started with. A different key means it must restart. */
export type ServerState = {
    port: number;
    group: number;
    key: string;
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
};
export type Lane = {
    id: string;
    simulator: string;
    directory: string;
};
/** Logs and state outlive the command, and Metro watches the checkout, so they live outside it. */
export declare function lane(project: string, checkout: string, cache?: string): Lane;
export declare function readState(directory: string, checkout?: string): State;
export declare function writeState(directory: string, state: State): void;
export declare function writeJson(file: string, value: unknown): void;
/** A local history of runs and refusals, so limits can be set from numbers. Never sent anywhere. */
export declare function recordEvent(event: Record<string, unknown>, cache?: string): void;
