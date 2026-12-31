import { type Config } from "./config.ts";
export type Simulator = {
    udid: string;
    name: string;
    state: string;
    runtime?: string;
    deviceType?: string;
    /** ISO time of the last boot, when simctl knows it. */
    lastUsedAt?: string;
};
export declare function parseSimulators(json: string): Simulator[];
export declare function listSimulators(): Simulator[];
export declare function findSimulator(simulators: readonly Simulator[], wanted: string): Simulator;
export type Runtime = {
    identifier: string;
    version: string;
    platform?: string;
    isAvailable?: boolean;
    supportedDeviceTypes?: {
        identifier: string;
    }[];
};
/** The iOS major version in a runtime identifier such as `...SimRuntime.iOS-27-2`. */
export declare function iosMajor(runtime: string | undefined): number | undefined;
export declare function listRuntimes(): Runtime[];
/** The newest installed runtime that runs `deviceType`, if its major version is `minimum` or later. */
export declare function pickRuntime(runtimes: readonly Runtime[], deviceType: string, minimum: number, platform?: string): Runtime | undefined;
/** Why this checkout's simulator must be replaced, if it must. */
export declare function replacementReason(own: Simulator, deviceType: string, minIos: number): string | undefined;
/**
 * Lane simulators to delete: shut down, and not booted since `before`. A lane that needs one again
 * gets a new one from `simlane up`, so nothing but its app data is lost.
 */
export declare function idleSimulators(simulators: readonly Simulator[], lanes: ReadonlySet<string>, before: Date): Simulator[];
export declare function deleteSimulator(udid: string): void;
/** This checkout's simulator. It is created when missing, and replaced when it no longer fits. */
export declare function ownSimulator(name: string, simulators: readonly Simulator[], deviceType: string, minIos: number, platform?: string): Simulator;
export declare function isPaired(pairsJson: string, watch: string, phone: string): boolean;
export declare function pairWatch(watch: string, phone: string): void;
/**
 * What a Watch and its iPhone need to reach each other. `identityservicesd` is in simslim's
 * "messaging" category, and without it a pair stays "disconnected".
 */
export declare const WATCH_LINK: readonly ["com.apple.wcd", "com.apple.rapportd", "com.apple.companiond", "com.apple.identityservicesd", "com.apple.ids_simd"];
export declare function boot(simulator: Simulator, slimExcept: readonly string[] | false, keep?: readonly string[]): void;
export declare function simulatorLimit(value: string | undefined, configured?: number): number;
/**
 * Idle sessions leave their simulator and servers running, and past the limit every session
 * slows down, so a new one is refused. A target that is already booted adds nothing.
 */
export declare function limitError(options: {
    simulators: readonly Simulator[];
    target: {
        udid?: string;
        name: string;
    };
    limit: number;
    checkouts: ReadonlyMap<string, string>;
    /** Names of simulators that another `up` is about to boot. */
    starting?: readonly string[];
}): string | undefined;
export declare function checkouts(root: string): string[];
/**
 * A new simulator asks "Open in …?" before it passes a link on, and the dev client shows its
 * menu, a tour of it and a floating button over the screen. Each blocks the app until someone taps.
 */
export declare function setupCommands(udid: string, config: Config): string[][];
export declare function approveScheme(udid: string, scheme: string, bundleId: string): string[];
