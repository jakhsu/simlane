import { type Project } from "./config.ts";
import { type Simulator } from "./simulators.ts";
export type BuildRecords = Record<string, string>;
export type DevApp = {
    udid: string;
    path: string;
    mtime: number;
    fingerprint?: string;
};
export type AppPlan = {
    action: "keep";
} | {
    action: "copy";
    app: DevApp;
} | {
    action: "build";
};
/**
 * The code signature lists a hash of every file in the bundle, and the executable's signature
 * covers Info.plist, so the two name the whole bundle. A copy on another simulator reads the same.
 */
export declare function appIdentity(app: string): string | undefined;
export declare function fingerprint(project: Project): string;
/**
 * Reads the bundles on disk instead of `simctl get_app_container`, which works only on a booted
 * simulator. Copying from another checkout's simulator must not boot it.
 */
export declare function installedApps(udids: readonly string[], bundleId: string, records: BuildRecords, devices?: string): DevApp[];
/** An app with no record counts as other native code. File times say nothing: a copy is new. */
export declare function planApp(apps: readonly DevApp[], target: string, wanted: string): AppPlan;
/** Builds and installs the development app, then records what it was built from. */
export declare function buildApp(project: Project, udid: string, wanted: string): void;
/** Whether the first `simlane up` in `checkout` must build, because no app here can be copied. */
export declare function needsBuild(checkout: string): Promise<boolean>;
/** The simulator whose app the next lane would copy, so a cleanup can leave it. */
export declare function appSource(project: Project, simulators: readonly Simulator[]): string | undefined;
export declare function installApp(project: Project, target: Simulator, simulators: readonly Simulator[]): {
    action: AppPlan["action"];
    fingerprint: string;
};
