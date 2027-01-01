import type { Env } from "./config.ts";
/** The pinned copy that simlane depends on. `npx serve-sim` would start slower and could drift. */
export declare function serveSimBinary(from?: string): string;
export declare function serveSim(argv: readonly string[], env?: Env): {
    ok: boolean;
    status: number | null;
    missing: boolean;
    stdout: string;
    output: string;
};
export declare function serveSimJson<T>(argv: readonly string[], env?: Env): T;
/** One accessibility read straight from the helper at `url`, without starting node for it. */
export declare function readScreen<T>(url: string, udid: string): Promise<T>;
export type Helper = {
    url: string;
    pid: number;
};
/**
 * `serve-sim --list -q` prints one helper as an object and several as `streams`. Its device
 * argument does not filter, and `--kill <UDID>` stops every helper when that device has none, so
 * this picks the UDID's entry, and helpers are stopped by their own pid.
 */
export declare function helperFromList(json: string, udid: string): Helper | undefined;
export declare function findHelper(udid: string): Helper | undefined;
/** The page that shows each simulator live, in a browser on this Mac. */
export declare function watchPages(udids: readonly string[]): ReadonlyMap<string, string>;
export declare function stopHelper(udid: string): Promise<boolean>;
/** Whether a request from another device gets in with `token`. The header marks it as one. */
export declare function acceptsToken(url: string, token: string): Promise<boolean>;
/**
 * After an input repair the old helper keeps the lost connection, so it starts again. With a
 * `token` it also answers other devices; requests from this Mac never need the token.
 */
export declare function startHelper(udid: string, restart: boolean, token?: string): Promise<string>;
