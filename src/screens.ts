/**
 * `simlane screens`: opens named screens of the app in each language and saves one image of each.
 * The config says which screens there are and how to open one; this decides when an image is good.
 */
import { mkdirSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { runningApp } from "./app.ts";
import type { AppContext } from "./config.ts";
import { describeDevOverlay, devOverlayInPng, type DevOverlay } from "./dev-overlay.ts";
import { bootedSimulator, currentLane, type Current } from "./lanes.ts";
import { attempt, defaultBranch, simctl, sleep, trySimctl } from "./process.ts";
import { compareScreens, compareSummary, layoutOf } from "./screens-compare.ts";
import { publishToPull, type PrLanguage } from "./screens-pr.ts";
import {
  buildSheetHtml,
  prepareScreensOutput,
  type LayoutNode,
  type ScreenResult,
  type ScreenSheet,
} from "./screens-sheet.ts";
import { serveSimJson } from "./serve-sim.ts";
import { CACHE, markUsed } from "./session.ts";
import { findSimulator, listSimulators, type Simulator } from "./simulators.ts";
import type { Snapshot } from "./touch.ts";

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
  states: Readonly<
    Record<
      string,
      {
        description: string;
        /** Paths under `drawnIn` that draw this screen, matched from the start, for `--changed`. */
        sources?: readonly string[];
        /** Wait at least `minMs`, then until the screen is still or `maxMs` passed. */
        settle?: { minMs?: number; maxMs?: number };
      }
    >
  >;
  /** Code to name, such as `{ "fr-FR": "Français" }`. */
  languages: Readonly<Record<string, string>>;
  /** Names for several states, such as `--states prompts`. */
  groups?: Readonly<Record<string, readonly string[]>>;
  /** Your own `--<name> <value>` options. */
  options?: Readonly<Record<string, { description: string; default: string }>>;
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
  check?: (
    app: AppContext,
    screen: Screen,
    takenAt: number,
  ) => readonly string[] | Promise<readonly string[]>;
  /** Clears what would cover the next screen, such as an alert. False restarts the app. */
  close?: (app: AppContext, screen: Screen) => void | boolean | Promise<void | boolean>;
  /** Puts the app back after the last screen. */
  finish?: (app: AppContext, last: Screen) => void | Promise<void>;
  /** Gets every capture, for example to keep the images in a store. */
  captured?: (sheet: ScreenSheet, folder: string) => void | Promise<void>;
  /** The language of the pull request section. Default "en". */
  prLanguage?: PrLanguage;
};

// A dead Metro or a missing app fails every screen. Stop instead of waiting for each one.
const MAX_FAILURES_IN_A_ROW = 3;
const MAX_ATTEMPTS = 3;
// A real Fast Refresh takes its banner away by itself. One still up after this is stuck.
const MAX_BANNER_WAIT_MS = 10_000;

const HELP = `simlane screens [options]: save an image of each screen in each language

Run \`simlane up\` first.

  --states <a,b>       default: all
  --languages <a,b>    default: all
  --changed            only the states that files changed since the default branch can change
  --output <dir>       where to put the images and an index.html. A new run replaces the
                       last one, and keeps images you saved there with \`simlane shot\`
                       (default: a folder of this lane, outside the repository)
  --layout             also save each screen's elements in points, for --compare
  --settle <seconds>   how long a moving screen may take to stand still (default 2)
  --device <UDID or name>
                       another booted simulator
  --list               print the states and languages

  --compare <before> <after>
                       do not capture: put two --output folders side by side in --output
                       (default .screens/compare) and print what moved or changed size
  --pr [<dir>...]      do not capture: put the folders (default .screens/before
                       .screens/after) side by side in this branch's pull request.
                       Images you saved there with \`simlane shot <dir>/<name>.png\` go
                       with them, paired by file name

It never saves an image that React Native's "Refreshing..." banner or error screen covers: it
restarts the app and tries again, ${MAX_ATTEMPTS} times in all. It exits 1 when a screen failed.`;

export type PlannedScreen = { state: string; language: string; filename: string };

function pick(value: string | undefined, all: readonly string[], label: string): string[] {
  if (value === undefined || value === "all") return [...all];
  const picked = value.split(",").map((item) => item.trim());
  const unknown = picked.filter((item) => !all.includes(item));
  if (unknown.length > 0 || new Set(picked).size !== picked.length) {
    throw new Error(
      `Unknown or repeated ${label}: ${unknown.join(", ") || value}. Use: ${all.join(", ")}`,
    );
  }
  return picked;
}

/** Each state's languages together, as the sheet shows them. */
export function planScreens(
  config: ScreensConfig,
  wanted: { states?: string; languages?: string },
): PlannedScreen[] {
  const group = config.groups?.[wanted.states ?? ""];
  const states = pick(group?.join(",") ?? wanted.states, Object.keys(config.states), "state");
  const languages = pick(wanted.languages, Object.keys(config.languages), "language");
  return states.flatMap((state) =>
    languages.map((language) => ({ state, language, filename: `${state}-${language}.png` })),
  );
}

/** Which states a set of changed files, relative to the repository, can change. */
export function statesForChangedFiles(config: ScreensConfig, files: readonly string[]) {
  if (config.drawnIn === undefined) throw new Error("--changed needs `drawnIn` in the config.");
  const folder = `${config.drawnIn.replace(/\/$/, "")}/`;
  const ignored = [/\.test\.[jt]sx?$/, /\.md$/, ...(config.notDrawn ?? [])];
  const drawn = files
    .filter((file) => file.startsWith(folder))
    .map((file) => file.slice(folder.length))
    .filter((file) => !ignored.some((pattern) => pattern.test(file)));
  const draws = (state: string, file: string) =>
    (config.states[state]?.sources ?? []).some((source) => file.startsWith(source));
  const all = Object.keys(config.states);
  const unmatched = drawn.filter((file) => !all.some((state) => draws(state, file)));
  const states =
    unmatched.length > 0 ? all : all.filter((state) => drawn.some((file) => draws(state, file)));
  return { states, unmatched };
}

function changedStates(config: ScreensConfig, repo: string): string[] {
  const git = (...args: string[]) => attempt(["git", ...args], { cwd: repo }).stdout.trim();
  const main = `origin/${defaultBranch(repo)}`;
  const base = git("merge-base", "HEAD", main);
  if (!base) throw new Error(`Cannot find where this branch left ${main}. Run \`git fetch\`.`);
  const listed = `${git("diff", "--name-only", base)}\n${git("ls-files", "--others", "--exclude-standard")}`;
  const { states, unmatched } = statesForChangedFiles(config, [...new Set(listed.split("\n"))]);
  if (unmatched.length > 0) {
    const more = unmatched.length > 3 ? ` and ${unmatched.length - 3} more` : "";
    console.log(`Every state: no state lists ${unmatched.slice(0, 3).join(", ")}${more}.`);
  } else if (states.length > 0) {
    console.log(`Changed files draw: ${states.join(", ")}`);
  }
  return states;
}

/** `iPhone 17 · iOS 27.2`. simlane names its simulators after the checkout, so not the name. */
export function deviceLabel({ name, deviceType, runtime }: Simulator): string {
  const model = /SimDeviceType\.(.+)$/.exec(deviceType ?? "")?.[1]?.replaceAll("-", " ") ?? name;
  const os = /SimRuntime\.([A-Za-z]+)-(.+)$/.exec(runtime ?? "");
  return os ? `${model} · ${os[1]} ${os[2]!.replaceAll("-", ".")}` : model;
}

function commitInfo(repo: string): Pick<ScreenSheet, "commit" | "commitSha"> {
  const git = (...args: string[]) => attempt(["git", ...args], { cwd: repo }).stdout.trim();
  const sha = git("rev-parse", "HEAD");
  if (!sha) return { commit: "unknown commit" };
  const commit = `${git("branch", "--show-current") || "detached"} ${sha.slice(0, 8)}`;
  const dirty = git("status", "--porcelain") !== "";
  return dirty ? { commit: `${commit} + uncommitted changes` } : { commit, commitSha: sha };
}

type Window = { minMs: number; maxMs: number };

/**
 * Takes screenshots until two in a row match, so a still screen is captured as soon as it is
 * still, and an animated one after `maxMs`.
 */
async function steadyScreenshot(udid: string, path: string, { minMs, maxMs }: Window) {
  const take = async () => {
    simctl("io", udid, "screenshot", path);
    return readFile(path);
  };
  await sleep(minMs);
  const deadline = Date.now() + Math.max(0, maxMs - minMs);
  let previous = await take();
  while (Date.now() < deadline) {
    await sleep(200);
    const current = await take();
    if (current.equals(previous)) break;
    previous = current;
  }
  return previous;
}

/** What still covers the image at `path`, after giving a banner time to go away. */
async function overlayAfterWaiting(
  udid: string,
  path: string,
  window: Window,
): Promise<DevOverlay | undefined> {
  const deadline = Date.now() + MAX_BANNER_WAIT_MS;
  for (;;) {
    const overlay = devOverlayInPng(await readFile(path));
    if (overlay !== "refresh-banner" || Date.now() >= deadline) return overlay;
    await sleep(500);
    await steadyScreenshot(udid, path, window);
  }
}

function readLayout(udid: string): LayoutNode[] {
  return layoutOf(serveSimJson<Snapshot>(["ax", "--refs", "-d", udid]));
}

const STATUS_BAR = [
  ...["--time", "9:41", "--dataNetwork", "wifi", "--wifiMode", "active", "--wifiBars", "3"],
  ...["--batteryState", "discharging", "--batteryLevel", "100"],
];

async function captureScreens(options: {
  current: Current;
  simulator: Simulator;
  screens: ScreensConfig;
  plan: readonly PlannedScreen[];
  options: Record<string, string>;
  output: string;
  settleMs: number;
  layout: boolean;
}): Promise<number> {
  const { current, simulator, screens, plan, output } = options;
  const { checkout, config } = current.project;
  const { udid } = simulator;
  const app = runningApp(current, simulator, true);
  const described = <T>(keys: readonly string[], value: (key: string) => T) =>
    Object.fromEntries([...new Set(keys)].map((key) => [key, value(key)]));
  const sheet: ScreenSheet = {
    createdAt: new Date().toISOString(),
    device: deviceLabel(simulator),
    ...commitInfo(checkout),
    options: options.options,
    states: described(
      plan.map(({ state }) => state),
      (state) => screens.states[state]!.description,
    ),
    languages: described(
      plan.map(({ language }) => language),
      (code) => screens.languages[code]!,
    ),
    results: [],
  };
  await prepareScreensOutput(
    output,
    plan.map(({ filename }) => filename),
  );
  // Metro shows its "Refreshing..." banner for every image that appears in the repository, so the
  // images are taken outside it and copied in at the end.
  mkdirSync(CACHE, { recursive: true });
  const work = await mkdtemp(join(CACHE, "screens-"));

  const results = new Map<string, ScreenResult>();
  // Language by language, because many apps must restart to change it.
  const order = Object.keys(sheet.languages).flatMap((language) =>
    plan.filter((entry) => entry.language === language),
  );
  let last: Screen | undefined;
  let fresh = true;
  let failures = 0;
  try {
    simctl("status_bar", udid, "override", ...STATUS_BAR);
    for (const [index, planned] of order.entries()) {
      const { state, language, filename } = planned;
      const result: ScreenResult = { ...planned };
      results.set(filename, result);
      if (failures >= MAX_FAILURES_IN_A_ROW) {
        result.error = "Skipped after repeated failures.";
        continue;
      }
      markUsed(current.lane.directory);
      console.log(`[${index + 1}/${order.length}] ${state} · ${language}`);
      const path = join(work, filename);
      const settle = screens.states[state]!.settle;
      const minMs = settle?.minMs ?? 300;
      const window = { minMs, maxMs: Math.max(minMs, settle?.maxMs ?? options.settleMs) };
      if (last?.language !== language) fresh = true;
      const show = async () => {
        const id = `${state}-${language}-${crypto.randomUUID()}`;
        last = { id, state, language, options: options.options, fresh };
        await screens.open(app, last);
        await steadyScreenshot(udid, path, window);
        return last;
      };
      try {
        let screen = await show();
        for (let tries = 1; ; tries += 1) {
          const overlay = await overlayAfterWaiting(udid, path, window);
          if (overlay === undefined) break;
          const why = describeDevOverlay(overlay);
          if (tries === MAX_ATTEMPTS) throw new Error(`${why}, in ${MAX_ATTEMPTS} tries.`);
          console.error(`  ${why}. Restarting the app (try ${tries + 1} of ${MAX_ATTEMPTS}).`);
          app.stopApp();
          fresh = true;
          screen = await show();
        }
        const takenAt = Date.now();
        const png = await readFile(path);
        const notes = await screens.check?.(app, screen, takenAt);
        if (notes?.length) {
          result.notes = [...notes];
          for (const note of notes) console.error(`  ${note}`);
        }
        if (options.layout) {
          const layout = readLayout(udid);
          if (layout.length > 0) result.layout = layout;
          else console.error("  layout: the accessibility tree was empty");
        }
        result.size = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
        failures = 0;
        fresh = false;
      } catch (error) {
        result.error = error instanceof Error ? error.message : String(error);
        failures += 1;
        fresh = true;
        console.error(`  failed: ${result.error}`);
      }
      if ((await closeScreen(screens, app, last)) === false) {
        app.stopApp();
        fresh = true;
      }
    }
    sheet.results = plan.map(({ filename }) => results.get(filename)!);
    const saved = sheet.results.filter(({ error }) => error === undefined);
    for (const { filename } of saved) await copyFile(join(work, filename), join(output, filename));
    await writeFile(join(output, "manifest.json"), `${JSON.stringify(sheet, null, 2)}\n`);
    await writeFile(join(output, "index.html"), buildSheetHtml(config.name, sheet));
    await screens.captured?.(sheet, output);
    console.log(`Saved ${saved.length} of ${plan.length} screens.`);
    console.log(`Sheet: ${join(output, "index.html")}`);
    return saved.length === plan.length ? 0 : 1;
  } finally {
    await rm(work, { recursive: true, force: true });
    if (last) {
      await Promise.resolve(last)
        .then((screen) => screens.finish?.(app, screen))
        .catch((error: unknown) => console.warn(`Could not put the app back: ${error}`));
    }
    trySimctl("status_bar", udid, "clear");
  }
}

async function closeScreen(screens: ScreensConfig, app: AppContext, screen: Screen | undefined) {
  if (!screen || !screens.close) return undefined;
  try {
    return await screens.close(app, screen);
  } catch (error) {
    console.error(`  could not close it: ${error}`);
    return false;
  }
}

async function loadScreens(current: Current): Promise<ScreensConfig> {
  const { screens } = current.project.config;
  if (!screens) throw new Error("simlane.config.ts has no `screens`. See simlane's README.");
  return typeof screens === "function" ? screens() : screens;
}

export async function screens(args: string[]): Promise<number | void> {
  if (args.includes("--help") || args.includes("-h")) return console.log(HELP);
  const current = await currentLane();
  const { checkout } = current.project;
  const config = await loadScreens(current);
  const own = Object.keys(config.options ?? {});
  const { values: parsed, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      states: { type: "string" },
      languages: { type: "string" },
      changed: { type: "boolean", default: false },
      output: { type: "string" },
      layout: { type: "boolean", default: false },
      settle: { type: "string", default: "2" },
      device: { type: "string" },
      list: { type: "boolean", default: false },
      compare: { type: "boolean", default: false },
      pr: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      ...Object.fromEntries(own.map((name) => [name, { type: "string" as const }])),
    },
  });
  const values = parsed as typeof parsed & Record<string, string | boolean | undefined>;
  if (positionals.length > 0 && !values.compare && !values.pr) {
    throw new Error(`Unexpected argument: ${positionals[0]}. See --help.`);
  }
  if (values.list) return list(config);
  if (values.pr) {
    const folders = positionals.length > 0 ? positionals : [".screens/before", ".screens/after"];
    return publishToPull({ folders, repoRoot: checkout, language: config.prLanguage });
  }
  if (values.compare) {
    const [before, after] = positionals;
    if (!before || !after || positionals.length > 2) {
      throw new Error("Give two folders: --compare .screens/before .screens/after");
    }
    const output = values.output ?? join(checkout, ".screens/compare");
    const { comparisons, sheet } = await compareScreens({ before, after, output });
    return console.log([...compareSummary(comparisons), `Sheet: ${sheet}`].join("\n"));
  }

  const settleMs = Number(values.settle) * 1000;
  if (!(settleMs > 0)) throw new Error("--settle must be a number of seconds above 0.");
  let states = values.states;
  if (values.changed) {
    if (states !== undefined) throw new Error("Use --changed or --states, not both.");
    states = changedStates(config, checkout).join(",");
    if (!states) return console.log("No file that draws a screen changed. Nothing to capture.");
  }
  const plan = planScreens(config, { states, languages: values.languages });
  if (values["dry-run"]) {
    return console.log(plan.map(({ state, language }) => `${state} ${language}`).join("\n"));
  }
  return captureScreens({
    current,
    simulator: values.device ? bootedDevice(values.device) : bootedSimulator(current),
    screens: config,
    plan,
    options: Object.fromEntries(
      own.map((name) => [name, String(values[name] ?? config.options![name]!.default)]),
    ),
    output: resolve(values.output ?? join(current.lane.directory, "screens")),
    settleMs,
    layout: values.layout,
  });
}

function bootedDevice(wanted: string): Simulator {
  const device = findSimulator(listSimulators(), wanted);
  if (device.state !== "Booted") throw new Error(`Simulator ${wanted} is not booted.`);
  return device;
}

function list(config: ScreensConfig) {
  const rows = (entries: [string, string][]) => {
    const width = Math.max(...entries.map(([name]) => name.length)) + 2;
    return entries.map(([name, text]) => `  ${name.padEnd(width)}${text}`);
  };
  const sections: [string, [string, string][]][] = [
    ["States", Object.entries(config.states).map(([name, { description }]) => [name, description])],
    [
      "Groups",
      Object.entries(config.groups ?? {}).map(([name, states]) => [name, states.join(", ")]),
    ],
    ["Languages", Object.entries(config.languages)],
    [
      "Options of this project",
      Object.entries(config.options ?? {}).map(([name, option]) => [
        `--${name}`,
        `${option.description} (default ${option.default})`,
      ]),
    ],
  ];
  for (const [title, entries] of sections) {
    if (entries.length > 0) console.log([`${title}:`, ...rows(entries)].join("\n"));
  }
}
