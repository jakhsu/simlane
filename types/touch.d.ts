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
export type Diff = {
    added: AxNode[];
    removed: Array<{
        ref: string;
        label?: string;
    }>;
    changed: Array<{
        ref: string;
        label?: string;
        fields: Record<string, [unknown, unknown]>;
    }>;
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
/** The diff without status bar entries. `before` gives the frames that `changed` and `removed` lack. */
export declare function screenChanges(diff: Diff, before: Snapshot): string[];
/** One short line per element, without the status bar: the raw JSON costs an agent far more. */
export declare function describeScreen({ screen, nodes }: Snapshot): string[];
export declare function ax(json: boolean): Promise<void>;
/** The size in points of a Watch screen, from a screenshot: a PNG's header holds its pixels. */
export declare function watchScreen(png: Buffer): Snapshot["screen"];
export declare function touch(argv: readonly string[], watch?: boolean): Promise<number>;
