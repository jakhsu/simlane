export type DirectoryLock = {
    release(): void;
};
/**
 * Creates `path` and locks it for this process. A lock whose process is gone, such as one left by
 * a killed build, is taken over. Returns undefined while a live process holds the lock.
 */
export declare function claimDirectory(path: string): DirectoryLock | undefined;
