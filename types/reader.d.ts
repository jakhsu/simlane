import type { Snapshot } from "./touch.ts";
type RawNode = {
    class?: string;
    type?: number;
    label?: string;
    value?: string | number;
    placeholder?: string;
    id?: string;
    traits?: string;
    frame: [number, number, number, number];
    point: [number, number];
    /** Something covers it. Only a verified read knows. */
    covered?: boolean;
};
export type RawScreen = {
    screen: Snapshot["screen"];
    nodes: RawNode[];
};
export type Reading = {
    /** Every element, also a covered one: enough to see whether the screen still moves. */
    all: Snapshot;
    /** What a tap can reach, when the read was verified. */
    reachable: Snapshot;
};
export declare function toReading({ screen, nodes }: RawScreen): Reading;
/** Starts the reader inside the booted simulator `udid`. It outlives this command. */
export declare function startReader(udid: string): Promise<void>;
/** One read of the simulator `udid`. Throws when serve-sim has to read this screen instead. */
export declare function readWithReader(udid: string, verify: boolean): Promise<Reading>;
export {};
