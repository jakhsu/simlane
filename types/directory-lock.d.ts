export type DirectoryLock = {
    release(): void;
};
/**
 * Creates `path` and locks it for this process. A lock whose process is gone, such as one left by
 * a killed build, is taken over, and so is one older than `staleMs`: another process can have the
 * ID by now. Returns undefined while a live process holds the lock.
 */
export declare function claimDirectory(path: string, staleMs?: number): DirectoryLock | undefined;
/** Whether a live process holds the lock of `path`, without taking it. */
export declare function isClaimed(path: string, staleMs?: number): boolean;
