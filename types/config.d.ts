import type { ScreensConfig } from "./screens.ts";
import type { AxNode } from "./touch.ts";
export type Env = Record<string, string | undefined>;
export type FlagValues = Readonly<Record<string, boolean>>;
/** A server the app needs, such as an API. It gets its own port in every checkout. */
export type ServerConfig = {
    name: string;
    /** The preferred port. The next free one is used when another checkout holds it. */
    port: number;
    /** Relative to the repository root. */
    cwd?: string;
    command: (server: {
        port: number;
        host: string;
    }) => readonly string[];
    env?: (server: {
        port: number;
        host: string;
    }) => Env;
    /** Text in the server's output that means it takes requests. */
    ready: RegExp;
    timeoutMs?: number;
};
export type RunningServer = {
    port: number;
    url: string;
    log: string;
};
export type PrepareContext = {
    checkout: string;
    host: string;
    flags: FlagValues;
    say: (message: string) => void;
    run: (argv: readonly string[], options?: {
        cwd?: string;
        env?: Env;
    }) => string;
};
export type AppContext = PrepareContext & {
    udid: string;
    bundleId: string;
    metroUrl: string;
    metroLog: string;
    servers: Readonly<Record<string, RunningServer>>;
    /** True when a running app must open again, for example after an input repair. */
    relaunch: boolean;
    /** Kept per simulator between runs of `simlane up`. */
    memory: Record<string, string>;
    simctl: (...args: string[]) => string;
    /** Opens the app on this checkout's Metro. It replaces an app that is running. */
    launch: () => void;
    /** Launches the app unless it is already open on this checkout's Metro, and waits for it. */
    open: () => Promise<void>;
    stopApp: () => void;
    /** What is on screen now. Empty when the accessibility tree is, as after an input repair. */
    elements: () => readonly AxNode[];
    isConnected: () => Promise<boolean>;
    /** Stops the app, then rewrites its AsyncStorage manifest. */
    editAsyncStorage: (edit: (manifest: string) => string) => void;
    logSize: (file: string) => number;
    logSince: (file: string, offset: number) => string;
    /**
     * Runs `check` twice a second until it returns a value. It stops early when Metro reports a
     * missing native module, and `simlane up` then rebuilds the app once.
     */
    waitFor: <T>(check: () => T | undefined | Promise<T | undefined>, timeoutMs: number, message: () => string) => Promise<T>;
};
export type Config = {
    /** Names the simulators and the state folder. */
    name: string;
    app: {
        /** The Expo app's folder, relative to the repository root. */
        root: string;
        /** The development build's bundle identifier. */
        bundleId: string;
        /** URL schemes to approve, so iOS does not ask "Open in …?". Include `exp+<slug>`. */
        schemes?: readonly string[];
        /** Environment for the fingerprint, the prebuild and the build, such as APP_VARIANT. */
        env?: Env | (() => Env);
    };
    metro?: {
        port?: number;
        command?: (server: {
            port: number;
            host: string;
        }) => readonly string[];
        env?: (context: {
            host: string;
            servers: Readonly<Record<string, RunningServer>>;
        }) => Env;
    };
    servers?: readonly ServerConfig[];
    /** Replaces the default build (`expo prebuild` when needed, then `expo run:ios`). */
    build?: (simulator: {
        udid: string;
    }) => readonly string[];
    /** App identity to fingerprint, for apps that another tool built. */
    knownBuilds?: () => Record<string, string>;
    /** Shares Xcode's compilation cache between checkouts. Default true. */
    compilationCache?: boolean;
    simulator?: {
        deviceType?: string;
        narrowDeviceType?: string;
        minIos?: number;
        /** simslim categories to leave on, or false to boot with every daemon. */
        slimExcept?: readonly string[] | false;
        /** Single daemons to leave on, by launchd label. `simslim profiles <category>` lists them. */
        slimKeep?: readonly string[];
        /** How many iPhone simulators may be booted at once, with this one. SIMLANE_MAX overrides it. */
        limit?: number;
        /** `simctl privacy grant` services. */
        permissions?: readonly string[];
        /** `<latitude>,<longitude>` */
        location?: string;
        /** Extra simctl arguments to run after each install, before the app opens. */
        setup?: (simulator: {
            udid: string;
        }) => readonly (readonly string[])[];
    };
    /** Lets `simlane up --watch` pair an Apple Watch and open the Watch app inside the iPhone app. */
    watch?: {
        deviceType?: string;
        /**
         * Folders of the Watch app's source, relative to the repository root. An Expo fingerprint
         * leaves them out, so without this `--watch` cannot tell an old Watch app from a new one.
         */
        sources: readonly string[];
        /** simslim categories to leave on, or false to boot with every daemon. */
        slimExcept?: readonly string[] | false;
        /** Single daemons to leave on, by launchd label. */
        slimKeep?: readonly string[];
    };
    /**
     * The screens `simlane screens` captures. A function loads them only for that command, so they
     * can import the app's own code.
     */
    screens?: ScreensConfig | (() => ScreensConfig | Promise<ScreensConfig>);
    /** App-specific switches for `simlane up`, such as `--onboarding`. */
    flags?: Readonly<Record<string, string>>;
    /** Runs before the servers start, for example database migrations. */
    prepare?: (context: PrepareContext) => void | Promise<void>;
    /** Leaves the app ready to use, for example signed in. The default is `(app) => app.open()`. */
    openApp?: (context: AppContext) => void | Promise<void>;
};
export declare function defineConfig(config: Config): Config;
export declare const DEFAULTS: {
    readonly deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-17";
    readonly narrowDeviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation";
    readonly watchDeviceType: "com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-11-46mm";
    readonly minIos: 26;
    readonly limit: 3;
    readonly metroPort: 8081;
};
export declare const CONFIG_FILE = "simlane.config.ts";
export declare function findConfig(from: string): string | undefined;
export type Project = {
    config: Config;
    checkout: string;
    appRoot: string;
};
export declare function loadProject(from?: string): Promise<Project>;
export declare function appEnv(config: Config): Env;
