import type { Env, Project } from "./config.ts";
/**
 * Makes a simulator build use a compilation cache shared by every checkout. Xcode's cache keys
 * include source paths, so the checkout and its build folders are mapped to fixed names.
 *
 * Swift is cached only with explicit modules, which React Native turns off for its prebuilt core.
 * Turning them back on is tested on the simulator only.
 */
export declare function xcconfig(checkout: string, cas: string): string;
/** Returns undefined, and the build runs uncached, when it is off or the folder is busy. */
export declare function openCompilationCache(project: Project): {
    env: Env;
    release: () => void;
} | undefined;
