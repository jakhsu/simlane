import { type LayoutNode, type ScreenResult, type ScreenSheet } from "./screens-sheet.ts";
import type { Snapshot } from "./touch.ts";
type Frame = LayoutNode["frame"];
/** The elements a comparison can name. */
export declare function layoutOf(snapshot: Snapshot): LayoutNode[];
export type LayoutChange = {
    name: string;
    before?: Frame;
    after?: Frame;
};
export type ScreenComparison = {
    state: string;
    language: ScreenResult["language"];
    before?: ScreenResult;
    after?: ScreenResult;
    /** The two PNGs have the same bytes. */
    samePixels: boolean;
    /** Missing when either run was taken without `--layout`. */
    changes?: LayoutChange[];
};
/** Elements that moved, changed size, appeared or went away. Unnamed elements are left out. */
export declare function layoutChanges(before: readonly LayoutNode[], after: readonly LayoutNode[]): LayoutChange[];
export declare function describeChange({ name, before, after }: LayoutChange): string;
/** Pairs the two runs' screens by state and language, in the after run's order. */
export declare function compareSheets(before: ScreenSheet, after: ScreenSheet, samePixels: (before: ScreenResult, after: ScreenResult) => boolean): ScreenComparison[];
export declare function buildCompareHtml(before: ScreenSheet, after: ScreenSheet, comparisons: readonly ScreenComparison[]): string;
/** Writes the sheet and copies of both runs' PNGs, so a later capture cannot change it. */
export declare function compareScreens(options: {
    before: string;
    after: string;
    output: string;
}): Promise<{
    comparisons: ScreenComparison[];
    sheet: string;
}>;
/** The lines the command prints: each screen that differs, with its changed elements. */
export declare function compareSummary(comparisons: readonly ScreenComparison[]): string[];
export {};
