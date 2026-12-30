import { type Project } from "./config.ts";
import { type Simulator } from "./simulators.ts";
/** App identity to the native code it was built from, as `nativeCode` writes it. */
export type BuildRecords = Record<string, string>;
/** `udid` is undefined for a kept copy, which is on no simulator. */
export type DevApp = {
    udid?: string;
    path: string;
    mtime: number;
    native?: string;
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
 * Changes when a file in `folders` changes, is added, moved or deleted. Ignored files do not count:
 * a prebuild writes some into a target's folder.
 */
export declare function hashSources(root: string, folders: readonly string[]): string;
/** The Expo fingerprint, and the Watch app's sources when there are any, which Expo leaves out. */
export declare function nativeCode(project: Project): string;
/** Without the Watch, an app with an older Watch app inside is good enough. */
export declare function matches(native: string | undefined, wanted: string, watch: boolean): boolean;
export declare function bundleIdOf(app: string): string;
/** The Watch app that an iPhone app carries. */
export declare function embeddedWatchApp(app: string): string | undefined;
/**
 * Copies of built apps that outlive the simulators, so that deleting the last simulator with an
 * app does not cost the next lane a build. An APFS clone takes no space while both copies exist.
 */
export declare function keptApps(folder: string): DevApp[];
export declare function keepApp(folder: string, app: string, native: string, replace?: boolean): void;
/**
 * Reads the bundles on disk instead of `simctl get_app_container`, which works only on a booted
 * simulator. Copying from another checkout's simulator must not boot it.
 */
export declare function installedApps(udids: readonly string[], bundleId: string, records: BuildRecords, devices?: string): DevApp[];
/** An app with no record counts as other native code. File times say nothing: a copy is new. */
export declare function planApp(apps: readonly DevApp[], target: string, wanted: string, watch?: boolean): AppPlan;
/** Builds and installs the development app, then records what it was built from. */
export declare function buildApp(project: Project, udid: string, wanted: string): Promise<void>;
/** Whether the first `simlane up` in `checkout` must build, because no app here can be copied. */
export declare function needsBuild(checkout: string): Promise<boolean>;
export type Installed = {
    action: AppPlan["action"];
    native: string;
};
export declare function installApp(project: Project, target: Simulator, simulators: readonly Simulator[], watch: boolean): Promise<Installed>;
/** Opens the Watch app inside the iPhone app of `phone`, installing it first when it differs. */
export declare function installWatchApp(project: Project, phone: string, watch: string): void;
