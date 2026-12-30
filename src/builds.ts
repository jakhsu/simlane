/**
 * Which native code each development app was built from. A checkout installs only an app that has
 * its own native code; any other fails at launch with `Cannot find native module`.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { openCompilationCache } from "./compilation-cache.ts";
import { appEnv, loadProject, type Project } from "./config.ts";
import { attempt, run, runVisible, say, trySimctl } from "./process.ts";
import { CACHE, writeJson } from "./session.ts";
import { approveScheme, listSimulators, type Simulator } from "./simulators.ts";

const DEVICES = join(homedir(), "Library/Developer/CoreSimulator/Devices");
const STAMP = ".simlane-fingerprint";

export type BuildRecords = Record<string, string>;
export type DevApp = { udid: string; path: string; mtime: number; fingerprint?: string };
export type AppPlan = { action: "keep" } | { action: "copy"; app: DevApp } | { action: "build" };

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
      const id = attempt([
        "plutil",
        "-extract",
        "CFBundleIdentifier",
        "raw",
        "-o",
        "-",
        join(path, "Info.plist"),
      ]).stdout.trim();
      if (id !== bundleId) return [];
      const identity = appIdentity(path);
      return [
        {
          udid,
          path,
          mtime: statSync(path).mtimeMs,
          fingerprint: identity ? records[identity] : undefined,
        },
      ];
    });
  });
}

/** An app with no record counts as other native code. File times say nothing: a copy is new. */
export function planApp(apps: readonly DevApp[], target: string, wanted: string): AppPlan {
  const matching = apps.filter((app) => app.fingerprint === wanted);
  if (matching.some((app) => app.udid === target)) return { action: "keep" };
  const newest = matching.toSorted((left, right) => right.mtime - left.mtime)[0];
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

/** Builds and installs the development app, then records what it was built from. */
export function buildApp(project: Project, udid: string, wanted: string) {
  const { app, build, compilationCache } = project.config;
  // `expo run:ios` opens the app with a link, and the "Open in …?" box would stay on top of it.
  for (const scheme of app.schemes ?? []) trySimctl(...approveScheme(udid, scheme, app.bundleId));
  if (build) {
    runVisible(build({ udid }), { cwd: project.checkout, env: appEnv(project.config) });
  } else {
    prebuild(project, wanted);
    const cache = compilationCache === false ? undefined : openCompilationCache(project);
    try {
      runVisible(["bunx", "expo", "run:ios", "--no-bundler", "--device", udid], {
        cwd: project.appRoot,
        env: { ...appEnv(project.config), ...cache?.env },
      });
    } finally {
      cache?.release();
    }
  }
  const [built] = installedApps([udid], app.bundleId, {});
  const identity = built && appIdentity(built.path);
  if (!identity) throw new Error(`The build finished, but ${app.bundleId} is not installed.`);
  writeJson(recordsFile(project), { ...readRecords(project), [identity]: wanted });
}

/** Whether the first `simlane up` in `checkout` must build, because no app here can be copied. */
export async function needsBuild(checkout: string): Promise<boolean> {
  return appSource(await loadProject(checkout), listSimulators()) === undefined;
}

/** The simulator whose app the next lane would copy, so a cleanup can leave it. */
export function appSource(project: Project, simulators: readonly Simulator[]): string | undefined {
  const udids = simulators.map(({ udid }) => udid);
  const apps = installedApps(udids, project.config.app.bundleId, readRecords(project));
  const plan = planApp(apps, "", fingerprint(project));
  return plan.action === "copy" ? plan.app.udid : undefined;
}

export function installApp(
  project: Project,
  target: Simulator,
  simulators: readonly Simulator[],
): { action: AppPlan["action"]; fingerprint: string } {
  const { bundleId } = project.config.app;
  const wanted = fingerprint(project);
  const udids = [...new Set([target.udid, ...simulators.map(({ udid }) => udid)])];
  const plan = planApp(installedApps(udids, bundleId, readRecords(project)), target.udid, wanted);
  if (plan.action === "copy") {
    trySimctl("terminate", target.udid, bundleId);
    run(["xcrun", "simctl", "install", target.udid, plan.app.path]);
    say("App", `installed a copy from simulator ${plan.app.udid}`);
  } else if (plan.action === "build") {
    say(
      "App",
      `no app on this Mac has this checkout's native code (${wanted.slice(0, 12)}). ` +
        "Building one, which can take 10 minutes.",
    );
    buildApp(project, target.udid, wanted);
  }
  return { action: plan.action, fingerprint: wanted };
}
