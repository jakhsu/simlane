/**
 * Which native code each development app was built from. A checkout installs only an app that has
 * its own native code; any other fails at launch with `Cannot find native module`.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { openCompilationCache } from "./compilation-cache.ts";
import { appEnv, loadProject, type Project } from "./config.ts";
import { withoutDeviceHub } from "./device-hub.ts";
import { attempt, run, runVisible, say, simctl, trySimctl } from "./process.ts";
import { CACHE, writeJson } from "./session.ts";
import { approveScheme, listSimulators, type Simulator } from "./simulators.ts";

const DEVICES = join(homedir(), "Library/Developer/CoreSimulator/Devices");
const STAMP = ".simlane-fingerprint";

/**
 * How many fingerprints to keep apps of, and how many Watch variants of each. Two, so that a branch
 * that changes the native code or the Watch app does not push out main's.
 */
const KEPT = 2;

/** App identity to the native code it was built from, as `nativeCode` writes it. */
export type BuildRecords = Record<string, string>;
/** `udid` is undefined for a kept copy, which is on no simulator. */
export type DevApp = { udid?: string; path: string; mtime: number; native?: string };
export type AppPlan = { action: "keep" } | { action: "copy"; app: DevApp } | { action: "build" };

const appsFolder = (project: Project) => join(CACHE, "apps", project.config.name);
const recordsFile = (project: Project) => join(CACHE, "builds", `${project.config.name}.json`);

function readRecords(project: Project): BuildRecords {
  let own: BuildRecords = {};
  try {
    own = JSON.parse(readFileSync(recordsFile(project), "utf8")) as BuildRecords;
  } catch {
    // A missing or broken file only loses records, and the next build adds its own.
  }
  return { ...project.config.knownBuilds?.(), ...own };
}

/**
 * The code signature lists a hash of every file in the bundle, and the executable's signature
 * covers Info.plist, so the two name the whole bundle. A copy on another simulator reads the same.
 */
export function appIdentity(app: string): string | undefined {
  const files = [join(app, "_CodeSignature/CodeResources"), join(app, basename(app, ".app"))];
  if (!files.every((file) => existsSync(file))) return undefined;
  const hash = createHash("sha256");
  for (const file of files) hash.update(readFileSync(file));
  return hash.digest("hex");
}

export function fingerprint(project: Project): string {
  const script = [
    'const { createFingerprintAsync } = require("expo/fingerprint");',
    'createFingerprintAsync(process.cwd(), { platforms: ["ios"] })',
    "  .then((fingerprint) => console.log(fingerprint.hash));",
  ].join("\n");
  const hash = run(["bun", "--eval", script], {
    cwd: project.appRoot,
    env: appEnv(project.config),
  }).trim();
  if (!/^[0-9a-f]{40}$/.test(hash)) throw new Error(`Expo returned no iOS fingerprint: ${hash}`);
  return hash;
}

/**
 * Changes when a file in `folders` changes, is added, moved or deleted. Ignored files do not count:
 * a prebuild writes some into a target's folder.
 */
export function hashSources(root: string, folders: readonly string[]): string {
  const hash = createHash("sha256");
  for (const folder of folders) {
    if (!existsSync(join(root, folder))) throw new Error(`watch.sources: no folder ${folder}.`);
    const files = run(
      ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", folder],
      { cwd: root },
    )
      .split("\0")
      // Git still lists a deleted file until the deletion is staged.
      .filter((file) => file && existsSync(join(root, file)));
    for (const file of [...new Set(files)].sort()) {
      hash.update(`${file}\0`).update(readFileSync(join(root, file)));
    }
  }
  return hash.digest("hex").slice(0, 12);
}

/** The Expo fingerprint, and the Watch app's sources when there are any, which Expo leaves out. */
export function nativeCode(project: Project): string {
  const { watch } = project.config;
  const phone = fingerprint(project);
  return watch ? `${phone}-${hashSources(project.checkout, watch.sources)}` : phone;
}

/** Without the Watch, an app with an older Watch app inside is good enough. */
export function matches(native: string | undefined, wanted: string, watch: boolean): boolean {
  const phone = (code: string | undefined) => code?.split("-")[0];
  return watch ? native === wanted : phone(native) === phone(wanted);
}

export function bundleIdOf(app: string): string {
  return attempt([
    ...["plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-"],
    join(app, "Info.plist"),
  ]).stdout.trim();
}

/** The Watch app that an iPhone app carries. */
export function embeddedWatchApp(app: string): string | undefined {
  const folder = join(app, "Watch");
  const name = existsSync(folder)
    ? readdirSync(folder).find((entry) => entry.endsWith(".app"))
    : undefined;
  return name && join(folder, name);
}

/**
 * Copies of built apps that outlive the simulators, so that deleting the last simulator with an
 * app does not cost the next lane a build. An APFS clone takes no space while both copies exist.
 */
export function keptApps(folder: string): DevApp[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((entry) => !entry.startsWith("."))
    .flatMap((native) => {
      const app = readdirSync(join(folder, native)).find((entry) => entry.endsWith(".app"));
      if (!app) return [];
      const mtime = statSync(join(folder, native)).mtimeMs;
      return [{ path: join(folder, native, app), mtime, native }];
    });
}

export function keepApp(folder: string, app: string, native: string, replace = false) {
  const target = join(folder, native);
  if (existsSync(target) && !replace) {
    utimesSync(target, new Date(), new Date());
  } else {
    mkdirSync(folder, { recursive: true });
    // Another lane may install from the folder now, so it appears complete or not at all.
    const partial = mkdtempSync(join(folder, ".partial-"));
    try {
      run(["cp", "-cR", app, join(partial, basename(app))]);
      rmSync(target, { recursive: true, force: true });
      renameSync(partial, target);
    } finally {
      rmSync(partial, { recursive: true, force: true });
    }
  }
  const newest = keptApps(folder).toSorted((left, right) => right.mtime - left.mtime);
  const groups = Object.values(Object.groupBy(newest, ({ native }) => native!.split("-")[0]!));
  for (const [index, apps = []] of groups.entries()) {
    for (const { path } of apps.slice(index < KEPT ? KEPT : 0)) {
      rmSync(dirname(path), { recursive: true, force: true });
    }
  }
}

/**
 * Reads the bundles on disk instead of `simctl get_app_container`, which works only on a booted
 * simulator. Copying from another checkout's simulator must not boot it.
 */
export function installedApps(
  udids: readonly string[],
  bundleId: string,
  records: BuildRecords,
  devices = DEVICES,
): DevApp[] {
  return udids.flatMap((udid) => {
    const bundles = join(devices, udid, "data/Containers/Bundle/Application");
    if (!existsSync(bundles)) return [];
    return readdirSync(bundles).flatMap((container) => {
      const directory = join(bundles, container);
      if (!statSync(directory).isDirectory()) return [];
      const app = readdirSync(directory).find((entry) => entry.endsWith(".app"));
      if (!app) return [];
      const path = join(directory, app);
      if (bundleIdOf(path) !== bundleId) return [];
      const identity = appIdentity(path);
      return [
        {
          udid,
          path,
          mtime: statSync(path).mtimeMs,
          native: identity ? records[identity] : undefined,
        },
      ];
    });
  });
}

/** An app with no record counts as other native code. File times say nothing: a copy is new. */
export function planApp(
  apps: readonly DevApp[],
  target: string,
  wanted: string,
  watch = false,
): AppPlan {
  const matching = apps.filter(({ native }) => matches(native, wanted, watch));
  if (matching.some((app) => app.udid === target)) return { action: "keep" };
  // A kept copy first: its build is known, and a simulator can be deleted during the install.
  const newest = matching.toSorted(
    (left, right) =>
      Number(left.udid !== undefined) - Number(right.udid !== undefined) ||
      right.mtime - left.mtime,
  )[0];
  return newest ? { action: "copy", app: newest } : { action: "build" };
}

/** Regenerates `ios/` when it came from other native inputs. A tracked `ios/` is left alone. */
function prebuild(project: Project, wanted: string) {
  const ios = join(project.appRoot, "ios");
  if (existsSync(ios)) {
    if (!attempt(["git", "check-ignore", "-q", "ios"], { cwd: project.appRoot }).ok) return;
    const stamp = join(ios, STAMP);
    if (existsSync(stamp) && readFileSync(stamp, "utf8").trim() === wanted) return;
  }
  runVisible(["bunx", "expo", "prebuild", "--platform", "ios", "--clean"], {
    cwd: project.appRoot,
    env: appEnv(project.config),
  });
  writeFileSync(join(ios, STAMP), `${wanted}\n`);
}

/**
 * Entitlements that Expo signs a simulator build for, and only when it builds for one simulator.
 * Without the signature, Sign in with Apple and universal links fail.
 */
function needsSigning(project: Project): boolean {
  const ios = join(project.appRoot, "ios");
  const files = readdirSync(ios, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.name.endsWith(".entitlements") && !entry.parentPath.includes("/Pods"),
  );
  return files.some((entry) =>
    /com\.apple\.developer\.(associated-domains|applesignin)/.test(
      readFileSync(join(entry.parentPath, entry.name), "utf8"),
    ),
  );
}

/** Builds and installs the development app, then records what it was built from. */
export async function buildApp(project: Project, udid: string, wanted: string) {
  const { app, build, compilationCache } = project.config;
  const env = appEnv(project.config);
  // `expo run:ios` opens the app with a link, and the "Open in …?" box would stay on top of it.
  for (const scheme of app.schemes ?? []) trySimctl(...approveScheme(udid, scheme, app.bundleId));
  if (build) {
    await withoutDeviceHub(() => runVisible(build({ udid }), { cwd: project.checkout, env }));
  } else {
    prebuild(project, wanted.split("-")[0]!);
    const cache = compilationCache === false ? undefined : openCompilationCache(project);
    const expo = (...args: string[]) =>
      runVisible(["bunx", "expo", "run:ios", "--no-bundler", ...args], {
        cwd: project.appRoot,
        env: { ...env, ...cache?.env },
      });
    try {
      // The cache's xcconfig limits a generic build to this Mac's architecture.
      const generic =
        cache !== undefined &&
        !needsSigning(project) &&
        // Older Expo versions build only for one simulator.
        attempt(["bunx", "expo", "run:ios", "--help"], { cwd: project.appRoot }).output.includes(
          '"generic"',
        );
      if (!generic) {
        await withoutDeviceHub(() => expo("--device", udid));
      } else {
        const output = mkdtempSync(join(tmpdir(), "simlane-build-"));
        try {
          expo("--device", "generic", "--output", output);
          const built = readdirSync(output).find((entry) => entry.endsWith(".app"));
          if (!built) throw new Error("The build finished, but Expo wrote no app.");
          simctl("install", udid, join(output, built));
        } finally {
          rmSync(output, { recursive: true, force: true });
        }
      }
    } finally {
      cache?.release();
    }
  }
  const [built] = installedApps([udid], app.bundleId, {});
  const identity = built && appIdentity(built.path);
  if (!identity) throw new Error(`The build finished, but ${app.bundleId} is not installed.`);
  writeJson(recordsFile(project), { ...readRecords(project), [identity]: wanted });
  keepApp(appsFolder(project), built.path, wanted, true);
}

function planFor(project: Project, target: string, simulators: readonly string[], watch: boolean) {
  const { bundleId } = project.config.app;
  const wanted = nativeCode(project);
  const apps = [
    ...keptApps(appsFolder(project)),
    ...installedApps([...new Set(simulators)], bundleId, readRecords(project)),
  ];
  return { wanted, apps, plan: planApp(apps, target, wanted, watch) };
}

/** Whether the first `simlane up` in `checkout` must build, because no app here can be copied. */
export async function needsBuild(checkout: string): Promise<boolean> {
  const project = await loadProject(checkout);
  const udids = listSimulators().map(({ udid }) => udid);
  return planFor(project, "", udids, false).plan.action === "build";
}

export type Installed = { action: AppPlan["action"]; native: string };

export async function installApp(
  project: Project,
  target: Simulator,
  simulators: readonly Simulator[],
  watch: boolean,
): Promise<Installed> {
  const { bundleId } = project.config.app;
  const udids = [target.udid, ...simulators.map(({ udid }) => udid)];
  const { wanted, apps, plan } = planFor(project, target.udid, udids, watch);
  if (plan.action === "copy") {
    trySimctl("terminate", target.udid, bundleId);
    simctl("install", target.udid, plan.app.path);
    const from = plan.app.udid ? `from simulator ${plan.app.udid}` : "of the last build";
    say("App", `installed a copy ${from}`);
  } else if (plan.action === "build") {
    const what = watch ? "native code and Watch sources" : "native code";
    say(
      "App",
      `no app on this Mac has this checkout's ${what} (${wanted.slice(0, 12)}). ` +
        "Building one, which can take 10 minutes.",
    );
    await buildApp(project, target.udid, wanted);
  }
  if (plan.action !== "build") {
    const source =
      plan.action === "copy" ? plan.app : apps.find(({ udid }) => udid === target.udid);
    if (source?.native) keepApp(appsFolder(project), source.path, source.native);
  }
  return { action: plan.action, native: wanted };
}

/** Opens the Watch app inside the iPhone app of `phone`, installing it first when it differs. */
export function installWatchApp(project: Project, phone: string, watch: string) {
  const [app] = installedApps([phone], project.config.app.bundleId, {});
  const embedded = app && embeddedWatchApp(app.path);
  if (!embedded) throw new Error(`${project.config.app.bundleId} carries no Watch app.`);
  const bundleId = bundleIdOf(embedded);
  const [installed] = installedApps([watch], bundleId, {});
  if (installed && appIdentity(installed.path) === appIdentity(embedded)) {
    simctl("launch", watch, bundleId);
    say("Watch", "app open");
    return;
  }
  trySimctl("terminate", watch, bundleId);
  simctl("install", watch, embedded);
  simctl("launch", watch, bundleId);
  say("Watch", "installed the app and opened it");
}
