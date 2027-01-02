export type Frame = {
    x: number;
    y: number;
    w: number;
    h: number;
};
export type AxNode = {
    ref: string;
    role?: string;
    label?: string;
    /** The React Native testID, when the view has one. */
    id?: string;
    value?: string;
    /** "selected", "disabled" or both. */
    state?: string;
    frame?: Frame;
    /** Where a tap reaches it, which is not the centre when something covers that. */
    point?: [number, number];
};
export type Snapshot = {
    screen: {
        width: number;
        height: number;
    };
    nodes: AxNode[];
};
export type Touch = {
    kind: "tap";
    ref: string;
} | {
    kind: "tap";
    x: number;
    y: number;
} | {
    kind: "swipe";
    from: [number, number];
    to: [number, number];
    ms: number;
};
export declare class UsageError extends Error {
}
export declare function parseTouch(argv: readonly string[]): Touch;
/** Points to serve-sim's 0..1 ratios. Rejects points off the screen and ratios passed as points. */
export declare function toRatio(x: number, y: number, screen: Snapshot["screen"]): [number, number];
export declare function swipeSteps(touch: Extract<Touch, {
    kind: "swipe";
}>, screen: Snapshot["screen"]): ({
    type: string;
    x: number;
    y: number;
    delayMs: number;
} | {
    type: string;
    x: number;
    y: number;
})[];
export type Changes = {
    added: AxNode[];
    removed: AxNode[];
};
/** What differs between two reads, without the status bar. */
export declare function screenChanges(before: Snapshot, after: Snapshot): Changes;
/** What an agent needs for its next tap: an element that is not listed kept its ref. */
export declare function describeChanges({ added, removed }: Changes): string[];
/** One short line per element, without the status bar: the raw JSON costs an agent far more. */
export declare function describeScreen({ screen, nodes }: Snapshot): string[];
/** Where to tap `ref`. serve-sim gives no point; then it is the centre of the part on the screen. */
export declare function pointOf(ref: string, { nodes, screen }: Snapshot): [number, number];
/**
 * Reads the screen until it differs from `before` and has been still for a moment. serve-sim's own
 * `settle` first waits for the pixels to stop, which a looping animation never does.
 */
export declare function settledScreen(before: Snapshot, read: () => Promise<Snapshot>, clock?: {
    now: () => number;
    sleep: (ms: number) => Promise<unknown>;
}): Promise<{
    screen: Snapshot;
    settled: boolean;
}>;
/** serve-sim's element in the reader's words, so that a switch between them shows fewer changes. */
export declare function asReader(node: AxNode): AxNode;
export declare function ax(json: boolean): Promise<void>;
/** The size in points of a Watch screen, from a screenshot: a PNG's header holds its pixels. */
export declare function watchScreen(png: Buffer): Snapshot["screen"];
export declare function touch(argv: readonly string[], watch?: boolean): Promise<number>;
