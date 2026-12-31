import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppContext, FlagValues } from "./config.ts";
import { debuggerTargets, type Current } from "./lanes.ts";
import { logSince, logSize, run, say, simctl, tail, trySimctl, waitFor } from "./process.ts";
import { serveSimJson } from "./serve-sim.ts";
import type { Simulator } from "./simulators.ts";
import type { Snapshot } from "./touch.ts";

export class NativeCodeMismatch extends Error {}

/** The context of the lane that `simlane up` left running. */
export function runningApp(current: Current, simulator: Simulator, relaunch = false): AppContext {
  const { project, state, lane } = current;
  const { checkout } = project;
  const host = state.host ?? "127.0.0.1";
  const metroPort = state.metro?.port ?? 0;
  const url = (port: number) => `http://${host}:${port}`;
  return appContext({
    current,
    udid: simulator.udid,
    simulatorName: simulator.name,
    checkout,
    host,
    flags: {},
    say: (message) => say("App", message),
    run: (argv, options = {}) => run(argv, { cwd: checkout, ...options }),
    metroPort,
    metroUrl: url(metroPort),
    metroLog: join(lane.directory, "metro.log"),
    servers: Object.fromEntries(
      Object.entries(state.servers).map(([name, { port }]) => [
        name,
        { port, url: url(port), log: join(lane.directory, `${name}.log`) },
      ]),
    ),
    relaunch,
    memory: (state.memory[simulator.udid] ??= {}),
  });
}

export function appContext(options: {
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
    elements: () => serveSimJson<Snapshot>(["ax", "--refs", "-d", udid]).nodes,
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
