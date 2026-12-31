import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { median, report } from "../src/bench.ts";
import { strayLanes } from "../src/down.ts";
import { findConfig, loadProject } from "../src/config.ts";
import { planRemoval } from "../src/derived-data.ts";
import { isInputTaken } from "../src/device-hub.ts";
import { configSource } from "../src/init.ts";
import { formatConsoleEvent } from "../src/logs.ts";
import { devHost } from "../src/network.ts";
import { firstFreePort } from "../src/process.ts";
import { helperFromList, serveSimBinary } from "../src/serve-sim.ts";
import { shouldStop } from "../src/session-end.ts";
import { laneMetro } from "../src/lanes.ts";
import { CACHE, hoursSince, idleHours, lane, lastUsed, markUsed, writeState } from "../src/session.ts";

const temporary = () => mkdtempSync(join(tmpdir(), "simlane-"));

test("each checkout has its own lane, outside the checkout", () => {
  const one = lane("app", "/repo/.worktrees/one", "/cache");
  const other = lane("app", "/elsewhere/one", "/cache");
  expect(one.simulator).toMatch(/^App one-[0-9a-f]{8}$/);
  expect(one.directory).toStartWith("/cache/lanes/app/one-");
  expect(one.simulator).not.toBe(other.simulator);
});

test("a lane is used by a command or by a new log line", () => {
  const directory = temporary();
  const at = (name: string, hour: number) => {
    writeFileSync(join(directory, name), "");
    const time = new Date(Date.UTC(2026, 0, 1, hour));
    utimesSync(join(directory, name), time, time);
  };
  at("metro.log", 5);
  expect(lastUsed(directory)).toBeUndefined();
  at("used", 3);
  at("state.json", 9);
  expect(lastUsed(directory)?.getUTCHours()).toBe(5);
  at("used", 7);
  expect(hoursSince(lastUsed(directory)!, Date.UTC(2026, 0, 1, 11))).toBe(4);
  markUsed(directory);
  expect(hoursSince(lastUsed(directory)!)).toBeLessThan(1);
});

test("a stray is a booted lane simulator that `simlane up` did not start", () => {
  const cache = temporary();
  const [stray, tapped, known, off] = ["stray", "tapped", "known", "off"].map((name) =>
    lane("app", `/repo/${name}`, cache),
  );
  const bootedAt = "2026-01-01T00:00:00Z";
  const make = (name: string, state = "Booted") => ({ udid: name, name, state, lastUsedAt: bootedAt });
  markUsed(tapped!.directory);
  writeState(known!.directory, { checkout: "/repo/known", servers: {}, memory: {} });
  const simulators = [
    make("Someone's iPhone"),
    ...[stray!, tapped!, known!].map(({ simulator }) => make(simulator)),
    make(off!.simulator, "Shutdown"),
  ];
  const found = strayLanes([stray!, tapped!, known!, off!], simulators);
  expect(found.map(({ lane: { id } }) => id)).toEqual([stray!.id, tapped!.id]);
  expect(found[0]!.used).toEqual(new Date(bootedAt));
  expect(hoursSince(found[1]!.used)).toBeLessThan(1);
});

test("the idle time can change or be turned off", () => {
  expect(idleHours(undefined)).toBe(4);
  expect(idleHours("0.5")).toBe(0.5);
  expect(idleHours("0")).toBe(0);
  expect(() => idleHours("soon")).toThrow("SIMLANE_IDLE_HOURS");
});

describe("config", () => {
  test("is found from a folder below it", async () => {
    const root = temporary();
    mkdirSync(join(root, "packages/app"), { recursive: true });
    writeFileSync(
      join(root, "simlane.config.ts"),
      'import { appIdentity, defineConfig } from "simlane";\nappIdentity("/nowhere");\n' +
        'export default defineConfig({ name: "demo", app: { root: "packages/app", bundleId: "a.b" } });',
    );
    const project = await loadProject(join(root, "packages/app"));
    expect(project.checkout).toBe(root);
    expect(project.appRoot).toBe(join(root, "packages/app"));
  });

  test("other scripts can ask for a checkout's Metro", async () => {
    const root = temporary();
    writeFileSync(
      join(root, "simlane.config.ts"),
      'export default { name: "lane-test", app: { root: ".", bundleId: "a.b" } };',
    );
    expect(await laneMetro(root)).toBeUndefined();
    const { directory } = lane("lane-test", root);
    try {
      writeState(directory, {
        checkout: root,
        host: "192.0.2.1",
        servers: {},
        memory: {},
        metro: { port: 8085, group: 1, key: "" },
      });
      expect(await laneMetro(root)).toEqual({ port: 8085, url: "http://192.0.2.1:8085" });
    } finally {
      rmSync(join(CACHE, "lanes/lane-test"), { recursive: true, force: true });
    }
  });

  test("says how to start without one", async () => {
    expect(findConfig(temporary())).toBeUndefined();
    expect(loadProject(temporary())).rejects.toThrow("simlane init");
  });

  test("init takes the bundle identifier and schemes from Expo", () => {
    const source = configSource("demo", "app", {
      slug: "demo",
      scheme: "demo-dev",
      ios: { bundleIdentifier: "a.b" },
    });
    expect(source).toContain('"bundleId": "a.b"');
    expect(source).toContain('"exp+demo"');
  });
});

test("moves past ports that other lanes hold", () => {
  expect(firstFreePort(8081, (port) => port < 8083)).toBe(8083);
  expect(() => firstFreePort(8081, () => true, 2)).toThrow("8081 to 8082");
});

test("prefers the built-in interface, never a VPN", () => {
  const address = (value: string) =>
    [{ family: "IPv4", internal: false, address: value }] as never;
  expect(devHost("", { utun4: address("100.1.1.1"), en0: address("192.168.1.5") })).toBe("192.168.1.5");
  expect(() => devHost("", { utun4: address("100.1.1.1") })).toThrow("SIMLANE_HOST");
});

describe("serve-sim", () => {
  test("finds this simulator's helper among one or several", () => {
    const a = { device: "A", url: "http://a", pid: 1 };
    const b = { device: "B", url: "http://b", pid: 2 };
    expect(helperFromList(JSON.stringify({ running: true, ...a }), "A")).toEqual({ url: "http://a", pid: 1 });
    expect(helperFromList(JSON.stringify({ streams: [a, b] }), "B")).toEqual({ url: "http://b", pid: 2 });
    expect(helperFromList(JSON.stringify({ running: true, ...a }), "B")).toBeUndefined();
  });

  test("uses the pinned copy", () => {
    expect(serveSimBinary()).toEndWith("node_modules/serve-sim/dist/serve-sim.js");
  });
});

test("Device Hub holds the input only when its flag is 1", () => {
  expect(isInputTaken("com.apple.coredevice.dtuhidd.active 1\n")).toBe(true);
  expect(isInputTaken("com.apple.coredevice.dtuhidd.active 0\n")).toBe(false);
});

test("the session hook stops only a lane the session started", () => {
  const ran = '{"command":"cd app && bunx simlane up"}';
  expect(shouldStop({ reason: "exit" }, ran)).toBe(true);
  expect(shouldStop({ reason: "clear" }, ran)).toBe(false);
  expect(shouldStop({ reason: "exit" }, '{"text":"run simlane up"}')).toBe(false);
});

test("deletes DerivedData only when its workspace is gone", () => {
  const hash = "a".repeat(28);
  const folders = [
    { name: `App-${hash}`, workspace: "/gone/App.xcworkspace" },
    { name: `Live-${hash}`, workspace: "/live/App.xcworkspace" },
    { name: `Unknown-${hash}`, workspace: "" },
    { name: "ModuleCache.noindex", workspace: "" },
  ];
  const plan = planRemoval(folders, (path) => path.startsWith("/live"));
  expect(plan.map(({ name }) => name)).toEqual([`App-${hash}`]);
});

test("prints objects the way DevTools does", () => {
  const line = formatConsoleEvent({
    type: "log",
    timestamp: 0,
    args: [
      { type: "string", value: "user" },
      { type: "object", preview: { properties: [{ name: "id", type: "number", value: "1" }] } },
    ],
  });
  expect(line).toEndWith("log     user {id: 1}");
});

test("the benchmark compares medians with the run before", () => {
  expect(median([3, 1, 2])).toBe(2);
  expect(median([1, 2, 3, 4])).toBe(2.5);
  expect(report({ "warm s": [5] }, { "warm s": [10] })[0]).toContain("10.0 before, -50%");
});
