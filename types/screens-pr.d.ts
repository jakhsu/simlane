import { type ScreenSheet } from "./screens-sheet.ts";
/** The section of a pull request body that `simlane screens --pr` fills. */
export declare const PR_SCREENS_START = "<!-- pr-screens:start -->";
export declare const PR_SCREENS_END = "<!-- pr-screens:end -->";
/**
 * Outside `refs/heads/`, so a clone or fetch with the default refspec never downloads the images,
 * and no workflow runs on them.
 */
export declare const PR_SCREENS_REF_PREFIX = "refs/pr-screens/";
declare const TEXT: {
    readonly en: {
        readonly title: "Screens";
        readonly about: "Made by `simlane screens --pr`; the next run replaces this section. Click an image to enlarge it.";
        readonly source: (name: string, from: string) => string;
        readonly separator: ", ";
        readonly missing: "Not captured";
        readonly failed: "Failed: ";
        readonly byHand: "Taken by hand";
        readonly aboutByHand: "Images marked “Taken by hand” have no record of their device, language or commit.";
    };
    readonly "zh-TW": {
        readonly title: "畫面";
        readonly about: "由 `simlane screens --pr` 產生，重跑會換掉這一段。點圖看大圖。";
        readonly source: (name: string, from: string) => string;
        readonly separator: "，";
        readonly missing: "沒有拍";
        readonly failed: "沒拍到：";
        readonly byHand: "手動拍的";
        readonly aboutByHand: "標示「手動拍的」的圖，沒有記錄裝置、語言和 commit。";
    };
};
export type PrLanguage = keyof typeof TEXT;
/** Shrinks a screenshot to a JPEG of about 100 KB. */
export declare function convertToJpeg(png: string, jpg: string): Promise<void>;
export declare function githubWebUrl(remoteUrl: string): string | undefined;
export type PrScreensColumn = {
    name: string;
    /** Missing when the folder has only images taken by hand. */
    sheet?: ScreenSheet;
    /** File names of the images taken by hand. */
    byHand?: readonly string[];
};
export declare function prScreensRef(branch: string): string;
/** The folder name becomes a path in the commit and the column title, so keep it plain. */
export declare function columnName(folder: string): string;
/** The path in the commit. `readColumn` makes sure that a name is there once in a folder. */
export declare function prScreensImage(column: string, name: string): string;
export declare function buildPrScreensBlock(options: {
    columns: readonly PrScreensColumn[];
    repoUrl: string;
    commit: string;
    language?: PrLanguage;
}): string;
/** Replaces the block in a pull request body, or puts it before the evidence section. */
export declare function insertPrScreensBlock(body: string, block: string): string;
/**
 * Pushes the screenshots in each folder, as JPEGs, to `refs/pr-screens/<branch>` as one commit
 * with no parent, and returns the pull request section that shows them side by side.
 */
export declare function publishPrScreens(options: {
    folders: readonly string[];
    branch: string;
    repoRoot: string;
    language?: PrLanguage;
    remote?: string;
    convert?: (png: string, jpg: string) => Promise<void>;
}): Promise<{
    ref: string;
    commit: string;
    block: string;
}>;
/** `simlane screens --pr`: pushes the folders' images and fills the open pull request's section. */
export declare function publishToPull(options: {
    folders: readonly string[];
    repoRoot: string;
    language?: PrLanguage;
}): Promise<void>;
export {};
