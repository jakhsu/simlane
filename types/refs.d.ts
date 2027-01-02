import type { AxNode, Snapshot } from "./touch.ts";
/** What the last command showed, and the number of the next new ref. */
export type Refs = {
    next: number;
    nodes: AxNode[];
};
/**
 * Gives each element the ref it had before. An element that moved keeps its ref only when no other
 * one has its name: with two "Delete" buttons, a guess could make a tap delete the wrong thing.
 */
export declare function assignRefs(last: Refs, nodes: readonly AxNode[]): Refs;
/** Numbers the elements of `snapshot`, and remembers them for the next command on this lane. */
export declare function withRefs(directory: string, snapshot: Snapshot): Snapshot;
