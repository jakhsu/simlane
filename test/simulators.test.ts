import { describe, expect, test } from "bun:test";
import {
  isPaired,
  idleSimulators,
  limitError,
  parseSimulators,
  pickRuntime,
  replacementReason,
  setupCommands,
  simulatorLimit,
  type Runtime,
  type Simulator,
} from "../src/simulators.ts";

const PHONE = "com.apple.CoreSimulator.SimDeviceType.iPhone-17";
const runtime = (version: string, extra: Partial<Runtime> = {}): Runtime => ({
  identifier: `com.apple.CoreSimulator.SimRuntime.iOS-${version.replace(".", "-")}`,
  version,
  platform: "iOS",
  isAvailable: true,
  supportedDeviceTypes: [{ identifier: PHONE }],
  ...extra,
});

describe("runtime", () => {
  test("picks the newest by number, not by text", () => {
    const picked = pickRuntime([runtime("27.2"), runtime("27.10"), runtime("26.5")], PHONE, 26);
    expect(picked?.version).toBe("27.10");
  });

  test("skips old, unavailable and unsupported runtimes", () => {
    const runtimes = [
      runtime("18.6"),
      runtime("27.2", { isAvailable: false }),
      runtime("27.1", { supportedDeviceTypes: [] }),
    ];
    expect(pickRuntime(runtimes, PHONE, 26)).toBeUndefined();
  });

  test("replaces a simulator that is too old or another model", () => {
    const own = (version: string, deviceType: string): Simulator => ({
      udid: "A",
      name: "Lane",
      state: "Shutdown",
      runtime: runtime(version).identifier,
      deviceType,
    });
    expect(replacementReason(own("27.2", PHONE), PHONE, 26)).toBeUndefined();
    expect(replacementReason(own("18.6", PHONE), PHONE, 26)).toBe("it ran iOS 18");
    expect(replacementReason(own("27.2", "iPad"), PHONE, 26)).toBe("it was another iPhone model");
  });
});

describe("limit", () => {
  const booted = (udid: string, name: string): Simulator => ({ udid, name, state: "Booted" });
  const checkouts = new Map([["App one", "/repo/one"]]);
  const simulators = [booted("A", "App one"), booted("B", "Someone's iPhone")];

  test("refuses one more and says where each came from", () => {
    const error = limitError({ simulators, target: { name: "App new" }, limit: 2, checkouts });
    expect(error).toContain("`simlane down` in /repo/one");
    expect(error).toContain("xcrun simctl shutdown B");
  });

  test("allows room under the limit, and a target that is already booted", () => {
    const options = { simulators, checkouts };
    expect(limitError({ ...options, target: { name: "App new" }, limit: 3 })).toBeUndefined();
    expect(limitError({ ...options, target: { name: "App one" }, limit: 1 })).toBeUndefined();
  });

  test("reads SIMLANE_MAX over the config, and rejects nonsense", () => {
    expect(simulatorLimit(undefined)).toBe(3);
    expect(simulatorLimit("", 5)).toBe(5);
    expect(simulatorLimit("1", 5)).toBe(1);
    expect(() => simulatorLimit("two")).toThrow("SIMLANE_MAX");
  });
});

test("only a shut-down lane that nobody used for long is idle", () => {
  const make = (name: string, state: string, lastUsedAt?: string): Simulator => ({
    udid: name,
    name,
    state,
    lastUsedAt,
  });
  const old = "2026-01-01T00:00:00Z";
  const simulators = [
    make("App old", "Shutdown", old),
    make("App recent", "Shutdown", "2026-01-09T00:00:00Z"),
    make("App booted", "Booted", old),
    make("App new", "Shutdown"),
    make("Someone's iPhone", "Shutdown", old),
  ];
  const lanes = new Set(["App old", "App recent", "App booted", "App new"]);
  const idle = idleSimulators(simulators, lanes, new Date("2026-01-08T00:00:00Z"));
  expect(idle.map(({ name }) => name)).toEqual(["App old"]);
});

test("reads simctl's device list", () => {
  const json = JSON.stringify({
    devices: { "iOS-27-2": [{ udid: "A", name: "Lane", state: "Booted", deviceTypeIdentifier: PHONE }] },
  });
  expect(parseSimulators(json)).toEqual([
    { udid: "A", name: "Lane", state: "Booted", runtime: "iOS-27-2", deviceType: PHONE },
  ]);
});

test("sets up schemes, permissions, location and the app's own commands", () => {
  const commands = setupCommands("A", {
    name: "app",
    app: { root: ".", bundleId: "com.example.app", schemes: ["exp+app"] },
    simulator: { permissions: ["camera"], location: "25,121", setup: ({ udid }) => [["ui", udid]] },
  });
  expect(commands[0]).toContain("com.apple.CoreSimulator.CoreSimulatorBridge-->exp+app");
  expect(commands).toContainEqual(["privacy", "A", "grant", "camera", "com.example.app"]);
  expect(commands).toContainEqual(["location", "A", "set", "25,121"]);
  expect(commands.map((command) => command[5])).toContain("EXDevMenuShowsAtLaunch");
  expect(commands.at(-1)).toEqual(["ui", "A"]);
});

test("finds a pair by both of its simulators", () => {
  const pairs = JSON.stringify({ pairs: { P: { watch: { udid: "W" }, phone: { udid: "A" } } } });
  expect(isPaired(pairs, "W", "A")).toBe(true);
  expect(isPaired(pairs, "W", "B")).toBe(false);
  expect(isPaired("{}", "W", "A")).toBe(false);
});

test("a booted Watch does not count toward the limit", () => {
  const watch = {
    udid: "W",
    name: "App other Watch",
    state: "Booted",
    runtime: "com.apple.CoreSimulator.SimRuntime.watchOS-27-2",
  };
  const options = { simulators: [watch], target: { name: "App own" }, checkouts: new Map() };
  expect(limitError({ ...options, limit: 1 })).toBeUndefined();
});
