import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildApp, installApp, installWatchApp } from "./builds.ts";
import { DEFAULTS, type AppContext, type FlagValues, type RunningServer } from "./config.ts";
import { restoreInput } from "./device-hub.ts";
import { stopIdleLanes } from "./down.ts";
import { currentLane, debuggerTargets, type Current } from "./lanes.ts";
import { devHost } from "./network.ts";
import {
  firstFreePort,
  isRunning,
  listeningProcess,
  logSince,
  logSize,
  run,
  say,
  simctl,
  startServer,
  stopServer,
  tail,
  trySimctl,
  waitFor,
} from "./process.ts";
import { serveSim, startHelper } from "./serve-sim.ts";
import { idleHours, lane, markUsed, recordEvent, writeState, type ServerState } from "./session.ts";
import {
  boot,
  checkLimit,
  checkouts,
  findSimulator,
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

class NativeCodeMismatch extends Error {}

type StepTimes = Record<string, number>;

/** Leaves this checkout's simulator with the app open on this checkout's own servers. */
export async function up(options: UpOptions): Promise<{ udid: string; steps: StepTimes }> {
  if (options.narrow && options.device) throw new Error("Use --narrow or --device, not both.");
  const current = await currentLane();
  const { project, state } = current;
  const { config, checkout } = project;
  if (options.watch && !config.watch) {
    throw new Error("simlane.config.ts has no `watch`, so --watch has no Watch app to open.");
  }
  if (options.watch && options.device) throw new Error("Use --watch or --device, not both.");
  const { directory, simulator: simulatorName } = current.lane;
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
  await step("Limit", () => {
    const simulators = listSimulators();
    checkLimit({
      simulators,
      target: options.device ? findSimulator(simulators, options.device) : { name: simulatorName },
      limit: simulatorLimit(process.env.SIMLANE_MAX, config.simulator?.limit),
      checkouts: new Map(
        checkouts(checkout).map((path) => [lane(config.name, path).simulator, path]),
      ),
    });
  });
  const prepareContext = {
    checkout,
    host,
    flags: options.flags,
    say: (message: string) => say("App", message),
    run: (argv: readonly string[], runOptions = {}) =>
      run(argv, { cwd: checkout, ...runOptions }),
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
    boot(target, options.device ? false : (settings.slimExcept ?? []), config.watch && WATCH_LINK);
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
  const preview = await step("Input", () => startHelper(udid, repaired));
  state.serveSim = udid;
  writeState(directory, state);
  const watch = options.watch
    ? await step("Watch", async () => {
        const { deviceType, slimExcept } = config.watch!;
        const own = ownSimulator(
          current.lane.watch,
          listSimulators(),
          deviceType ?? DEFAULTS.watchDeviceType,
          0,
          "watchOS",
        );
        pairWatch(own.udid, udid);
        boot(own, slimExcept ?? [], WATCH_LINK);
        // Device Hub can hold the Watch's input too. The repair closes apps, so it comes first.
        const input = serveSim(["repair-input", "-d", own.udid]);
        installWatchApp(project, udid, own.udid);
        const url = await startHelper(own.udid, !input.output.includes("no restart needed"));
        state.watchServeSim = own.udid;
        writeState(directory, state);
        return { udid: own.udid, url };
      })
    : undefined;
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
      ...(watch ? [`Apple Watch: ${watch.udid}  (${watch.url})`] : []),
      `Took: ${Object.entries(steps)
        .filter(([, ms]) => ms >= 1000)
        .map(([name, ms]) => `${name} ${(ms / 1000).toFixed(0)}s`)
        .join(", ")}`,
      "Next: simlane ax, simlane tap @eN, simlane shot, simlane logs. Stop it all: simlane down",
    ].join("\n"),
  );
  return { udid, steps };
}

function appContext(options: {
  current: Current;
  udid: string;
  simulatorName: string;
  checkout: string;
  host: string;
  flags: FlagValues;
  say: AppContext["say"];
  run: AppContext["run"];
  metroPort: number;
  metroUrl: string;
  metroLog: string;
  servers: AppContext["servers"];
  relaunch: boolean;
  memory: Record<string, string>;
}): AppContext {
  const { current, simulatorName, metroPort, ...shared } = options;
  const { udid, metroUrl, metroLog } = shared;
  const { bundleId } = current.project.config.app;
  let launchedAt = logSize(metroLog);
  const stopApp = () => void trySimctl("terminate", udid, bundleId);
  const app: AppContext = {
    ...shared,
    bundleId,
    simctl,
    stopApp,
    logSize,
    logSince,
    launch() {
      launchedAt = logSize(metroLog);
      simctl("launch", "--terminate-running-process", udid, bundleId, "--initialUrl", metroUrl);
    },
    async isConnected() {
      try {
        const targets = await debuggerTargets(metroPort);
        return targets.some(
          ({ appId, deviceName }) => appId === bundleId && deviceName === simulatorName,
        );
      } catch {
        return false;
      }
    },
    editAsyncStorage(edit) {
      // The app caches the manifest while it runs, and would write the old content back.
      stopApp();
      const container = trySimctl("get_app_container", udid, bundleId, "data");
      if (!container.ok) return;
      const directory = join(
        container.stdout.trim(),
        "Library/Application Support",
        bundleId,
        "RCTAsyncLocalStorage_V1",
      );
      const file = join(directory, "manifest.json");
      mkdirSync(directory, { recursive: true });
      writeFileSync(file, edit(existsSync(file) ? readFileSync(file, "utf8") : ""));
    },
    waitFor: (check, timeoutMs, message) =>
      waitFor(
        () => {
          if (logSince(metroLog, launchedAt).includes("Cannot find native module")) {
            throw new NativeCodeMismatch();
          }
          return check();
        },
        timeoutMs,
        message,
      ),
    async open() {
      if (!app.relaunch && (await app.isConnected())) {
        app.say("already running on this checkout's Metro");
        return;
      }
      app.launch();
      await app.waitFor(
        async () => ((await app.isConnected()) ? true : undefined),
        240_000,
        () => `The app did not reach Metro within 4 minutes. ${metroLog}\n${tail(metroLog)}`,
      );
      app.say("open on this checkout's Metro");
    },
  };
  return app;
}
