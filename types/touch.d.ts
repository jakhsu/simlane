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
    frame?: Frame;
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
    renumbered: AxNode[];
};
/** What differs between two reads, without the status bar. */
export declare function screenChanges(before: Snapshot, after: Snapshot): Changes;
/** Every line an agent needs for its next tap: a ref that is not listed still works. */
export declare function describeChanges({ added, removed, renumbered }: Changes): string[];
/** One short line per element, without the status bar: the raw JSON costs an agent far more. */
export declare function describeScreen({ screen, nodes }: Snapshot): string[];
/** The centre of the part of `ref` that is on the screen. */
export declare function pointOf(ref: string, { nodes, screen }: Snapshot): [number, number];
/**
 * Reads the screen until it differs from `before` and two reads agree. serve-sim's own `settle`
 * first waits for the pixels to stop, which a looping animation never does.
 */
export declare function settledScreen(before: Snapshot, read: () => Promise<Snapshot>, clock?: {
    now: () => number;
    sleep: (ms: number) => Promise<unknown>;
}): Promise<{
    screen: Snapshot;
    changes: Changes;
    settled: boolean;
}>;
export declare function ax(json: boolean): Promise<void>;
/** The size in points of a Watch screen, from a screenshot: a PNG's header holds its pixels. */
export declare function watchScreen(png: Buffer): Snapshot["screen"];
export declare function touch(argv: readonly string[], watch?: boolean): Promise<number>;
