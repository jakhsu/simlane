import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { appContext, NativeCodeMismatch } from "./app.ts";
import { buildApp, installApp, installWatchApp } from "./builds.ts";
import { DEFAULTS, type FlagValues, type RunningServer } from "./config.ts";
import { restoreInput } from "./device-hub.ts";
import type { DirectoryLock } from "./directory-lock.ts";
import { allLanes, reclaimPlace, stopIdleLanes } from "./down.ts";
import { currentLane } from "./lanes.ts";
import { devHost } from "./network.ts";
import {
  firstFreePort,
  isRunning,
  listeningProcess,
  run,
  say,
  simctl,
  startServer,
  stopServer,
} from "./process.ts";
import { reclaimMinutes, reservePlace, takeTurn, waitMinutes } from "./queue.ts";
import { startReader } from "./reader.ts";
import { isShared, remoteLink, remoteToken, share, tailnet } from "./remote.ts";
import { serveSim, startHelper } from "./serve-sim.ts";
import {
  idleHours,
  lane,
  markUsed,
  recordEvent,
  writeState,
  type ServerState,
} from "./session.ts";
import {
  boot,
  checkouts,
  findSimulator,
  limitError,
  listSimulators,
  ownSimulator,
  pairWatch,
  setupCommands,
  simulatorLimit,
  WATCH_LINK,
} from "./simulators.ts";

export type UpOptions = {
  device?: string;
  metroPort?: number;
  /** `<server name>=<port>` */
  ports: ReadonlyMap<string, number>;
  narrow: boolean;
  watch: boolean;
  /** Also show the simulator to the phone, over Tailscale. */
  remote: boolean;
  flags: FlagValues;
};

export class StepError extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(message);
  }
}

type StepTimes = Record<string, number>;

/** How long a lane waits for the one before it to start. That usually takes one or two minutes. */
const TURN_MS = 3 * 60 * 1000;

/** Leaves this checkout's simulator with the app open on this checkout's own servers. */
export async function up(options: UpOptions): Promise<{ udid: string; steps: StepTimes }> {
  const locks: DirectoryLock[] = [];
  try {
    return await start(options, locks);
  } finally {
    for (const lock of locks) lock.release();
  }
}

/** `locks` holds what it must give back, also when it fails. */
async function start(
  options: UpOptions,
  locks: DirectoryLock[],
): Promise<{ udid: string; steps: StepTimes }> {
  if (options.narrow && options.device) throw new Error("Use --narrow or --device, not both.");
  const current = await currentLane();
  const { project, state } = current;
  const { config, checkout } = project;
  if (options.watch && !config.watch) {
    throw new Error("simlane.config.ts has no `watch`, so --watch has no Watch app to open.");
  }
  if (options.watch && options.device) throw new Error("Use --watch or --device, not both.");
  const { directory, simulator: simulatorName } = current.lane;
  // Before a build that can take minutes. A lane that is shared stays shared.
  const network =
    options.remote || isShared(state.remote) || isShared(state.watchRemote) ? tailnet() : undefined;
  const token = network && remoteToken();
  const host = devHost();
  const steps: StepTimes = {};
  const step = async <T>(name: string, work: () => T | Promise<T>): Promise<T> => {
    const started = performance.now();
    try {
      return await work();
    } catch (error) {
      if (error instanceof StepError || error instanceof NativeCodeMismatch) throw error;
      throw new StepError(name, error instanceof Error ? error.message : String(error));
    } finally {
      steps[name] = (steps[name] ?? 0) + Math.round(performance.now() - started);
    }
  };
  mkdirSync(directory, { recursive: true });
  state.checkout = checkout;
  state.host = host;

  markUsed(directory);
  const hours = idleHours(process.env.SIMLANE_IDLE_HOURS);
  if (hours > 0) {
    await step("Idle", () =>
      stopIdleLanes({ hours, except: current.lane.id }).catch((error: unknown) =>
        say("Idle", `could not stop an idle lane: ${error}`),
      ),
    );
  }

  // Before the servers start, so a refused run leaves nothing behind.
  const limit = simulatorLimit(process.env.SIMLANE_MAX, config.simulator?.limit);
  const wait = waitMinutes(process.env.SIMLANE_WAIT_MINUTES);
  // Who turned the idle stop off wants no lane stopped.
  const reclaim = hours > 0 ? reclaimMinutes(process.env.SIMLANE_RECLAIM_MINUTES) / 60 : 0;
  const cold = await step("Limit", async () => {
    const all = listSimulators();
    const target = options.device
      ? findSimulator(all, options.device)
      : (all.find(({ name }) => name === simulatorName) ?? { name: simulatorName, state: "" });
    if (target.state === "Booted") return false;
    const paths = new Map(
      checkouts(checkout).map((path) => [lane(config.name, path).simulator, path]),
    );
    const place = await reservePlace({
      simulator: target.name,
      waitMs: wait * 60 * 1000,
      onWait: (reason) => say("Limit", `${reason}\nWaiting up to ${wait} minutes for a place.`),
      refusal: async (starting) => {
        const check = () =>
          limitError({ simulators: listSimulators(), target, limit, checkouts: paths, starting });
        let refusal = check();
        while (
          refusal &&
          reclaim > 0 &&
          (await reclaimPlace({ hours: reclaim, except: current.lane.id, starting }))
        ) {
          refusal = check();
        }
        return refusal;
      },
    }).catch((error: unknown) => {
      recordEvent({ event: "refused", target: target.name, limit });
      throw error;
    });
    if (place) locks.push(place);
    return true;
  });
  // Before the servers too: two lanes that start together would pick the same free port.
  const turn = cold
    ? await step("Turn", () =>
        takeTurn({
          waitMs: TURN_MS,
          onWait: () => say("Turn", "another lane is starting; waiting up to 3 minutes for it"),
        }),
      )
    : undefined;
  if (turn) locks.push(turn);

  const prepareContext = {
    checkout,
    host,
    flags: options.flags,
    say: (message: string) => say("App", message),
    run: (argv: readonly string[], runOptions = {}) => run(argv, { cwd: checkout, ...runOptions }),
  };
  if (config.prepare) {
    await step("Prepare", () =>
      config.prepare!({ ...prepareContext, say: (message) => say("Prepare", message) }),
    );
  }

  const ensure = async (
    name: string,
    known: ServerState | undefined,
    save: (server: ServerState) => void,
    spec: {
      key: string;
      asked?: number;
      fallback: number;
      argv: (port: number) => readonly string[];
      cwd: string;
      env: (port: number) => Record<string, string | undefined>;
      log: string;
      ready: RegExp;
      timeoutMs: number;
    },
  ): Promise<number> => {
    if (isRunning(known) && known.key === spec.key && (spec.asked ?? known.port) === known.port) {
      say(name, `already running on port ${known.port}`);
      return known.port;
    }
    await stopServer(name, known);
    const taken = (port: number) => listeningProcess(port) !== undefined;
    if (spec.asked !== undefined && taken(spec.asked)) {
      throw new Error(`Port ${spec.asked} is taken. Run \`lsof -nP -iTCP:${spec.asked}\`.`);
    }
    const port = spec.asked ?? firstFreePort(spec.fallback, taken);
    const group = await startServer({ ...spec, argv: spec.argv(port), env: spec.env(port) });
    save({ port, group, key: spec.key });
    writeState(directory, state);
    say(name, `started on port ${port}`);
    return port;
  };

  const servers: Record<string, RunningServer> = {};
  for (const server of config.servers ?? []) {
    const log = join(directory, `${server.name}.log`);
    const port = await step(server.name, () =>
      ensure(
        server.name,
        state.servers[server.name],
        (started) => (state.servers[server.name] = started),
        {
          key: host,
          asked: options.ports.get(server.name),
          fallback: server.port,
          argv: (chosen) => server.command({ port: chosen, host }),
          cwd: resolve(checkout, server.cwd ?? "."),
          env: (chosen) => server.env?.({ port: chosen, host }) ?? {},
          log,
          ready: server.ready,
          timeoutMs: server.timeoutMs ?? 120_000,
        },
      ),
    );
    servers[server.name] = { port, url: `http://${host}:${port}`, log };
  }

  const metroLog = join(directory, "metro.log");
  const metroEnv = { ...config.metro?.env?.({ host, servers }) };
  const metroPort = await step("Metro", () =>
    ensure("Metro", state.metro, (started) => (state.metro = started), {
      key: JSON.stringify([host, metroEnv]),
      asked: options.metroPort,
      fallback: config.metro?.port ?? DEFAULTS.metroPort,
      argv: (port) =>
        config.metro?.command?.({ port, host }) ?? [
          ...["bunx", "expo", "start", "--dev-client", "--port", String(port)],
        ],
      cwd: project.appRoot,
      env: () => ({
        APP_VARIANT: "development",
        REACT_NATIVE_PACKAGER_HOSTNAME: host,
        ...metroEnv,
      }),
      log: metroLog,
      ready: /Waiting on http/,
      timeoutMs: 180_000,
    }),
  );
  const metroUrl = `http://${host}:${metroPort}`;

  const { bundleId } = config.app;
  const settings = config.simulator ?? {};
  const simulator = await step("Boot", () => {
    const simulators = listSimulators();
    const type = options.narrow
      ? (settings.narrowDeviceType ?? DEFAULTS.narrowDeviceType)
      : (settings.deviceType ?? DEFAULTS.deviceType);
    const target = options.device
      ? findSimulator(simulators, options.device)
      : ownSimulator(simulatorName, simulators, type, settings.minIos ?? DEFAULTS.minIos);
    // Always, because a booted iPhone would have to restart for a later --watch.
    boot(target, options.device ? false : (settings.slimExcept ?? []), [
      ...(settings.slimKeep ?? []),
      ...(config.watch ? WATCH_LINK : []),
    ]);
    return target;
  });
  const { udid } = simulator;
  const setUp = () => {
    for (const command of setupCommands(udid, config)) simctl(...command);
  };
  const installed = await step("Install", async () => {
    const result = await installApp(project, simulator, listSimulators(), options.watch);
    // After the install: a grant made before the app is installed does not stick.
    setUp();
    return result;
  });
  let repaired = await step("Input", () => restoreInput(udid, bundleId));

  const memory = (state.memory[udid] ??= {});
  const open = async (relaunch: boolean) => {
    const context = appContext({
      ...prepareContext,
      current,
      udid,
      simulatorName: simulator.name,
      metroPort,
      metroUrl,
      metroLog,
      servers,
      relaunch,
      memory,
    });
    await (config.openApp ?? ((app) => app.open()))(context);
  };
  await step("Open", async () => {
    try {
      await open(repaired);
    } catch (error) {
      if (!(error instanceof NativeCodeMismatch)) throw error;
      // A record can be wrong, for example after a build in Xcode from changed native sources.
      say("App", "it lacks a native module this code needs. Rebuilding it once.");
      await buildApp(project, udid, installed.native);
      setUp();
      await open(true).catch((retry: unknown) => {
        if (!(retry instanceof NativeCodeMismatch)) throw retry;
        throw new Error(`It still lacks a native module after a rebuild. Log: ${metroLog}`);
      });
    }
  });
  writeState(directory, state);
  // Device Hub can take input over a few seconds after a boot, after the first check.
  if (await step("Input", () => restoreInput(udid, bundleId))) {
    repaired = true;
    await step("Open", () => open(true));
  }
  turn?.release();
  const preview = await step("Input", () => startHelper(udid, repaired, token));
  await step("Reader", () =>
    startReader(udid).catch((error: unknown) =>
      say("Reader", `did not start, so ax and tap use serve-sim, which takes longer: ${error}`),
    ),
  );
  state.serveSim = udid;
  state.serveSimUrl = preview;
  writeState(directory, state);
  const shareAs = (key: "remote" | "watchRemote", shown: { udid: string; name: string }) =>
    network &&
    step("Remote", () =>
      share({
        tailnet: network,
        simulator: shown,
        reserved: new Set(
          allLanes()
            .filter(({ lane: other }) => other.id !== current.lane.id)
            .flatMap(({ state: other }) => [other.remote, other.watchRemote])
            .flatMap((other) => (other ? [other.port] : [])),
        ),
        hours,
        directory,
        known: state[key],
        log: join(directory, `${key}.log`),
        save: (started) => {
          state[key] = started;
          writeState(directory, state);
        },
      }),
    );
  const remote = await shareAs("remote", simulator);
  const watch = options.watch
    ? await step("Watch", async () => {
        const { deviceType, slimExcept, slimKeep = [] } = config.watch!;
        const own = ownSimulator(
          current.lane.watch,
          listSimulators(),
          deviceType ?? DEFAULTS.watchDeviceType,
          0,
          "watchOS",
        );
        pairWatch(own.udid, udid);
        boot(own, slimExcept ?? [], [...slimKeep, ...WATCH_LINK]);
        // Device Hub can hold the Watch's input too. The repair closes apps, so it comes first.
        const input = serveSim(["repair-input", "-d", own.udid]);
        installWatchApp(project, udid, own.udid);
        const restart = !input.output.includes("no restart needed");
        const url = await startHelper(own.udid, restart, token);
        state.watchServeSim = own.udid;
        writeState(directory, state);
        return { udid: own.udid, name: own.name, url };
      })
    : undefined;
  const watchRemote = watch && (await shareAs("watchRemote", watch));
  // Again, because a build can take longer than the idle time.
  markUsed(directory);
  recordEvent({ event: "up", lane: current.lane.id, install: installed.action, steps });

  console.log(
    [
      "",
      `UDID:  ${udid}`,
      `Metro: ${metroUrl}  (log: ${metroLog})`,
      ...Object.entries(servers).map(([name, { url, log }]) => `${name}: ${url}  (log: ${log})`),
      `Watch it: ${preview}`,
      ...(remote ? [`On your phone: ${remoteLink(remote)}`] : []),
      ...(watch ? [`Apple Watch: ${watch.udid}  (${watch.url})`] : []),
      ...(watchRemote ? [`Apple Watch, on your phone: ${remoteLink(watchRemote)}`] : []),
      ...(remote && hours > 0
        ? [`The lane and its link stop after ${hours} hour${hours === 1 ? "" : "s"} without use. Again: simlane up --remote`]
        : []),
      `Took: ${Object.entries(steps)
        .filter(([, ms]) => ms >= 1000)
        .map(([name, ms]) => `${name} ${(ms / 1000).toFixed(0)}s`)
        .join(", ")}`,
      "Next: simlane ax, simlane tap @eN, simlane shot, simlane logs. Stop it all: simlane down",
    ].join("\n"),
  );
  return { udid, steps };
}
