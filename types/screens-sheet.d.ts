import type { Frame } from "./touch.ts";
export type LayoutNode = {
    role?: string;
    label?: string;
    /** The React Native testID. */
    id?: string;
    frame: Frame;
};
export type ScreenResult = {
    state: string;
    language: string;
    filename: string;
    /** Pixel size of the PNG. Missing when the capture failed. */
    size?: {
        width: number;
        height: number;
    };
    error?: string;
    /** What the config's `check` found on this screen. */
    notes?: string[];
    /** Accessibility elements in points, with `--layout`, for `--compare`. */
    layout?: LayoutNode[];
};
/** `manifest.json` in an output folder. */
export type ScreenSheet = {
    createdAt: string;
    device: string;
    commit: string;
    /** Full hash of HEAD, when the checkout had no uncommitted changes. */
    commitSha?: string;
    options: Record<string, string>;
    /** State to description, for the captured states. */
    states: Record<string, string>;
    /** Language code to name, for the captured languages. */
    languages: Record<string, string>;
    results: ScreenResult[];
};
/** Whether `simlane screens` saved this image, so its manifest describes it. */
export declare function isCaptured(folder: string, file: string): boolean;
/** What is in the folder besides a `simlane screens` run: images taken by hand, and the rest. */
export declare function handTaken(folder: string): {
    images: string[];
    others: string[];
};
/** The file name without its extension: what pairs an image with the same one in another folder. */
export declare function imageName(file: string): string;
/**
 * Makes a folder ready for a new run of `simlane screens`. Removes only what the last run saved,
 * so images taken by hand stay. `filenames` are the images the new run will save.
 */
export declare function prepareScreensOutput(path: string, filenames: readonly string[]): Promise<void>;
/** Makes an empty folder, and replaces an old one only when simlane made it. */
export declare function emptyOutput(path: string, kind: "screens" | "compare"): Promise<void>;
export declare function readSheet(folder: string): Promise<ScreenSheet>;
export declare function escapeHtml(value: string): string;
export declare function buildSheetHtml(project: string, sheet: ScreenSheet): string;
