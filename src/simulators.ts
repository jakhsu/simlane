import { DEFAULTS, type Config } from "./config.ts";
import { attempt, run, say, simctl, trySimctl } from "./process.ts";

export type Simulator = {
  udid: string;
  name: string;
  state: string;
  runtime?: string;
  deviceType?: string;
  /** ISO time of the last boot, when simctl knows it. */
  lastUsedAt?: string;
};

export function parseSimulators(json: string): Simulator[] {
  const parsed = JSON.parse(json) as {
    devices?: Record<string, (Simulator & { deviceTypeIdentifier?: string })[]>;
  };
  return Object.entries(parsed.devices ?? {}).flatMap(([runtime, devices]) =>
    devices.map(({ udid, name, state, deviceTypeIdentifier, lastUsedAt }) => ({
      udid,
      name,
      state,
      runtime,
      deviceType: deviceTypeIdentifier,
      lastUsedAt,
    })),
  );
}

export function listSimulators(): Simulator[] {
  return parseSimulators(simctl("list", "devices", "available", "--json"));
}

export function findSimulator(simulators: readonly Simulator[], wanted: string): Simulator {
  const matches = simulators.filter(
    ({ udid, name }) => udid === wanted || name.toLowerCase() === wanted.toLowerCase(),
  );
  const match = matches.find(({ state }) => state === "Booted") ?? matches[0];
  if (!match) throw new Error(`No simulator has the UDID or name "${wanted}".`);
  return match;
}

export type Runtime = {
  identifier: string;
  version: string;
  platform?: string;
  isAvailable?: boolean;
  supportedDeviceTypes?: { identifier: string }[];
};

/** The iOS major version in a runtime identifier such as `...SimRuntime.iOS-27-2`. */
export function iosMajor(runtime: string | undefined): number | undefined {
  const match = /SimRuntime\.iOS-(\d+)-/.exec(runtime ?? "");
  return match ? Number(match[1]) : undefined;
}

export function listRuntimes(): Runtime[] {
  return (JSON.parse(simctl("list", "runtimes", "--json")) as { runtimes: Runtime[] }).runtimes;
}

/** The newest installed runtime that runs `deviceType`, if its major version is `minimum` or later. */
export function pickRuntime(
  runtimes: readonly Runtime[],
  deviceType: string,
  minimum: number,
  platform = "iOS",
): Runtime | undefined {
  return runtimes
    .filter(
      (runtime) =>
        runtime.platform === platform &&
        runtime.isAvailable !== false &&
        Number.parseInt(runtime.version, 10) >= minimum &&
        runtime.supportedDeviceTypes?.some((type) => type.identifier === deviceType),
    )
    .sort((left, right) => right.version.localeCompare(left.version, "en", { numeric: true }))[0];
}

/** Why this checkout's simulator must be replaced, if it must. */
export function replacementReason(
  own: Simulator,
  deviceType: string,
  minIos: number,
): string | undefined {
  const major = iosMajor(own.runtime);
  if (major !== undefined && major < minIos) return `it ran iOS ${major}`;
  if (own.deviceType && own.deviceType !== deviceType) return "it was another iPhone model";
  return undefined;
}

/**
 * Lane simulators to delete: shut down, and not booted since `before`. A lane that needs one again
 * gets a new one from `simlane up`, so nothing but its app data is lost.
 */
export function idleSimulators(
  simulators: readonly Simulator[],
  lanes: ReadonlySet<string>,
  before: Date,
): Simulator[] {
  return simulators.filter(
    ({ name, state, lastUsedAt }) =>
      lanes.has(name) &&
      state === "Shutdown" &&
      lastUsedAt !== undefined &&
      Date.parse(lastUsedAt) < before.getTime(),
  );
}

export function deleteSimulator(udid: string) {
  trySimctl("shutdown", udid);
  simctl("delete", udid);
}

/** This checkout's simulator. It is created when missing, and replaced when it no longer fits. */
export function ownSimulator(
  name: string,
  simulators: readonly Simulator[],
  deviceType: string,
  minIos: number,
  platform = "iOS",
): Simulator {
  const own = simulators.find((entry) => entry.name === name);
  if (own) {
    const reason = replacementReason(own, deviceType, minIos);
    if (!reason) return own;
    deleteSimulator(own.udid);
    say("Simulator", `deleted ${name}: ${reason}`);
  }
  const runtime = pickRuntime(listRuntimes(), deviceType, minIos, platform);
  const model = deviceType.split(".").at(-1)!;
  if (!runtime) {
    throw new Error(
      `No ${platform} runtime${minIos > 0 ? ` ${minIos} or later` : ""} runs ${model}. Install one in Xcode: Settings → Components.`,
    );
  }
  const udid = simctl("create", name, deviceType, runtime.identifier).trim();
  say("Simulator", `created ${name}: ${model}, ${platform} ${runtime.version} (${udid})`);
  return { udid, name, state: "Shutdown", runtime: runtime.identifier, deviceType };
}

type Pairs = { pairs?: Record<string, { watch: { udid: string }; phone: { udid: string } }> };

export function isPaired(pairsJson: string, watch: string, phone: string): boolean {
  return Object.values((JSON.parse(pairsJson) as Pairs).pairs ?? {}).some(
    (pair) => pair.watch.udid === watch && pair.phone.udid === phone,
  );
}

export function pairWatch(watch: string, phone: string) {
  if (isPaired(simctl("list", "pairs", "--json"), watch, phone)) return;
  simctl("pair", watch, phone);
  say("Watch", "paired with this checkout's iPhone");
}

/**
 * What a Watch and its iPhone need to reach each other. `identityservicesd` is in simslim's
 * "messaging" category, and without it a pair stays "disconnected".
 */
export const WATCH_LINK = [
  "com.apple.wcd",
  "com.apple.rapportd",
  "com.apple.companiond",
  "com.apple.identityservicesd",
  "com.apple.ids_simd",
] as const;

/**
 * A stock simulator runs about 300 processes in 4 GB. simslim turns off the daemons an app does
 * not need, then boots it. Without simslim, or when it fails, the simulator boots stock.
 */
function bootSlim(udid: string, except: readonly string[], keep: readonly string[]) {
  const result = attempt([
    "simslim",
    "on",
    udid,
    ...(except.length > 0 ? ["--except", except.join(",")] : []),
    ...(keep.length > 0 ? ["--keep", keep.join(",")] : []),
  ]);
  if (result.ok) return say("Simulator", "booted slim with simslim");
  say(
    "Simulator",
    result.missing
      ? "simslim is not installed, so every daemon runs. Install it with `brew install mobai-app/tap/simslim`."
      : `simslim failed, so every daemon runs.\n${result.output.split("\n").slice(-5).join("\n")}`,
  );
}

export function boot(
  simulator: Simulator,
  slimExcept: readonly string[] | false,
  keep: readonly string[] = [],
) {
  if (simulator.state === "Booted") return;
  if (slimExcept !== false) bootSlim(simulator.udid, slimExcept, keep);
  simctl("bootstatus", simulator.udid, "-b");
}

export function simulatorLimit(value: string | undefined, configured?: number): number {
  if (value === undefined || value === "") return configured ?? DEFAULTS.limit;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`SIMLANE_MAX must be a whole number of 1 or more, not "${value}".`);
  }
  return limit;
}

/**
 * Idle sessions leave their simulator and servers running, and past the limit every session
 * slows down, so a new one is refused. A target that is already booted adds nothing.
 */
export function limitError(options: {
  simulators: readonly Simulator[];
  target: { udid?: string; name: string };
  limit: number;
  checkouts: ReadonlyMap<string, string>;
  /** Names of simulators that another `up` is about to boot. */
  starting?: readonly string[];
}): string | undefined {
  // A slim Watch uses about 0.5 GB and belongs to an iPhone that counts already.
  const booted = options.simulators.filter(
    ({ state, runtime }) => state === "Booted" && !runtime?.includes("SimRuntime.watchOS-"),
  );
  const isTarget = ({ udid, name }: Simulator) =>
    udid === options.target.udid || name === options.target.name;
  const starting = (options.starting ?? []).filter(
    (name) => name !== options.target.name && !booted.some((entry) => entry.name === name),
  );
  const taken = booted.length + starting.length;
  if (booted.some(isTarget) || taken < options.limit) return undefined;
  const lines = booted.map(({ name, udid }) => {
    const checkout = options.checkouts.get(name);
    const stop = checkout
      ? `stop it with \`simlane down\` in ${checkout}`
      : `not a lane of this repository; stop it with \`xcrun simctl shutdown ${udid}\``;
    return `  - ${name} (${udid}): ${stop}`;
  });
  return [
    `Already booted${starting.length > 0 ? " or starting" : ""}: ${taken}. The limit is ${options.limit}.`,
    ...lines,
    ...starting.map((name) => `  - ${name}: another \`simlane up\` is starting it`),
    "Stop only a simulator whose session has finished; ask the human developer otherwise.",
    "To allow more, set SIMLANE_MAX, for example `SIMLANE_MAX=4 simlane up`.",
  ].join("\n");
}

export function checkouts(root: string): string[] {
  return run(["git", "worktree", "list", "--porcelain"], { cwd: root })
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

/**
 * A new simulator asks "Open in …?" before it passes a link on, and the dev client shows its
 * menu, a tour of it and a floating button over the screen. Each blocks the app until someone taps.
 */
export function setupCommands(udid: string, config: Config): string[][] {
  const { bundleId, schemes = [] } = config.app;
  const { permissions = [], location, setup } = config.simulator ?? {};
  const write = (...args: string[]) => ["spawn", udid, "defaults", "write", ...args];
  return [
    ...schemes.map((scheme) => approveScheme(udid, scheme, bundleId)),
    write(bundleId, "EXDevMenuIsOnboardingFinished", "-bool", "YES"),
    write(bundleId, "EXDevMenuShowFloatingActionButton", "-bool", "NO"),
    write(bundleId, "EXDevMenuShowsAtLaunch", "-bool", "NO"),
    ...permissions.map((service) => ["privacy", udid, "grant", service, bundleId]),
    ...(location ? [["location", udid, "set", location]] : []),
    ...(setup?.({ udid }) ?? []).map((command) => [...command]),
  ];
}

export function approveScheme(udid: string, scheme: string, bundleId: string): string[] {
  return [
    "spawn",
    udid,
    "defaults",
    "write",
    "com.apple.launchservices.schemeapproval",
    `com.apple.CoreSimulator.CoreSimulatorBridge-->${scheme}`,
    "-string",
    bundleId,
  ];
}
