import type { AppContext } from "./config.ts";
import { type PrLanguage } from "./screens-pr.ts";
import { type ScreenSheet } from "./screens-sheet.ts";
import { type Simulator } from "./simulators.ts";
export type Screen = {
    /** New for every try, so an app that reports back can say which request it answers. */
    id: string;
    state: string;
    language: string;
    /** The values of the config's `options`. */
    options: Readonly<Record<string, string>>;
    /**
     * The app may not run, or may still show another language: true for the first screen of a
     * language, and after a restart or a failure.
     */
    fresh: boolean;
};
export type ScreensConfig = {
    states: Readonly<Record<string, {
        description: string;
        /** Paths under `drawnIn` that draw this screen, matched from the start, for `--changed`. */
        sources?: readonly string[];
        /** Wait at least `minMs`, then until the screen is still or `maxMs` passed. */
        settle?: {
            minMs?: number;
            maxMs?: number;
        };
    }>>;
    /** Code to name, such as `{ "fr-FR": "Français" }`. */
    languages: Readonly<Record<string, string>>;
    /** Names for several states, such as `--states prompts`. */
    groups?: Readonly<Record<string, readonly string[]>>;
    /** Your own `--<name> <value>` options. */
    options?: Readonly<Record<string, {
        description: string;
        default: string;
    }>>;
    /**
     * The folder whose files draw screens, relative to the repository root, for `--changed`. A changed
     * file there that no state lists captures every state, so a missing entry never hides a change.
     */
    drawnIn?: string;
    /** Files in `drawnIn` that never change a pixel. Tests and Markdown are already left out. */
    notDrawn?: readonly RegExp[];
    /** Shows the screen, and returns once it is up. A throw fails the screen with that message. */
    open: (app: AppContext, screen: Screen) => void | Promise<void>;
    /** Runs after the screenshot, taken at `takenAt`. Returns notes; a throw fails the screen. */
    check?: (app: AppContext, screen: Screen, takenAt: number) => readonly string[] | Promise<readonly string[]>;
    /** Clears what would cover the next screen, such as an alert. False restarts the app. */
    close?: (app: AppContext, screen: Screen) => void | boolean | Promise<void | boolean>;
    /** Puts the app back after the last screen. */
    finish?: (app: AppContext, last: Screen) => void | Promise<void>;
    /** Gets every capture, for example to keep the images in a store. */
    captured?: (sheet: ScreenSheet, folder: string) => void | Promise<void>;
    /** The language of the pull request section. Default "en". */
    prLanguage?: PrLanguage;
};
export type PlannedScreen = {
    state: string;
    language: string;
    filename: string;
};
/** Each state's languages together, as the sheet shows them. */
export declare function planScreens(config: ScreensConfig, wanted: {
    states?: string;
    languages?: string;
}): PlannedScreen[];
/** Which states a set of changed files, relative to the repository, can change. */
export declare function statesForChangedFiles(config: ScreensConfig, files: readonly string[]): {
    states: string[];
    unmatched: string[];
};
/** `iPhone 17 · iOS 27.2`. simlane names its simulators after the checkout, so not the name. */
export declare function deviceLabel({ name, deviceType, runtime }: Simulator): string;
export declare function screens(args: string[]): Promise<number | void>;
