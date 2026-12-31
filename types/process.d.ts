import type { Env } from "./config.ts";
import type { ServerState } from "./session.ts";
export declare const sleep: (ms: number) => Promise<unknown>;
export declare function say(name: string, message: string): void;
/** Output only. For a command that may fail as part of normal work. */
export declare function attempt(argv: readonly string[], options?: {
    cwd?: string;
    env?: Env;
}): {
    ok: boolean;
    status: number | null;
    missing: boolean;
    stdout: string;
    output: string;
};
export declare function run(argv: readonly string[], options?: {
    cwd?: string;
    env?: Env;
}): string;
/** Shows the command's own output, for builds. */
export declare function runVisible(argv: readonly string[], options?: {
    cwd?: string;
    env?: Env;
}): void;
export declare const simctl: (...args: string[]) => string;
export declare const trySimctl: (...args: string[]) => {
    ok: boolean;
    status: number | null;
    missing: boolean;
    stdout: string;
    output: string;
};
export declare function logSize(file: string): number;
export declare function logSince(file: string, offset: number): string;
export declare function tail(file: string, lines?: number): string;
/** Runs `check` twice a second until it returns a value. It may throw to stop early. */
export declare function waitFor<T>(check: () => T | undefined | Promise<T | undefined>, timeoutMs: number, message: () => string): Promise<T>;
export declare function listeningProcess(port: number): number | undefined;
/** True only for a server simlane started: its process group holds the port. */
export declare function isRunning(server: ServerState | undefined): server is ServerState;
export declare function stopServer(name: string, server: ServerState | undefined): Promise<boolean>;
export declare function firstFreePort(preferred: number, taken: (port: number) => boolean, tries?: number): number;
export declare function startServer(options: {
    argv: readonly string[];
    cwd: string;
    env: Env;
    log: string;
    ready: RegExp;
    timeoutMs: number;
}): Promise<number>;
export declare function defaultBranch(repo: string): string;
