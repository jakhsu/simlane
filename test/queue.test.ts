import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimDirectory, isClaimed } from "../src/directory-lock.ts";
import { laneToReclaim } from "../src/down.ts";
import { sleep } from "../src/process.ts";
import {
  reclaimMinutes,
  reservePlace,
  startingSimulators,
  takeTurn,
  waitMinutes,
} from "../src/queue.ts";
import { limitError, type Simulator } from "../src/simulators.ts";

const temporary = () => mkdtempSync(join(tmpdir(), "simlane-queue-"));
const quiet = { onWait: () => {}, pollMs: 5 };

/** One place, that only a starting simulator can hold. */
const onePlace = (starting: readonly string[]) => (starting.length > 0 ? "full" : undefined);

test("two that start together do not both get the last place", async () => {
  const cache = temporary();
  const reserve = (simulator: string) =>
    reservePlace({ ...quiet, simulator, refusal: onePlace, waitMs: 100, cache });
  const results = await Promise.allSettled([reserve("App one"), reserve("App two")]);
  expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(startingSimulators(cache)).toHaveLength(1);
});

test("waits until a place is free, and tells once", async () => {
  const cache = temporary();
  const first = await reservePlace({
    ...quiet,
    simulator: "App one",
    refusal: onePlace,
    waitMs: 0,
    cache,
  });
  const told: string[] = [];
  const second = reservePlace({
    simulator: "App two",
    refusal: onePlace,
    waitMs: 5000,
    onWait: (reason) => told.push(reason),
    cache,
    pollMs: 5,
  });
  await sleep(50);
  first!.release();
  (await second)!.release();
  expect(told).toEqual(["full"]);
  expect(startingSimulators(cache)).toEqual([]);
});

test("refuses at once when it may not wait, and leaves the queue free", async () => {
  const cache = temporary();
  const refused = reservePlace({
    ...quiet,
    simulator: "App",
    refusal: () => "full",
    waitMs: 0,
    cache,
  });
  expect(refused).rejects.toThrow("full");
  await refused.catch(() => {});
  expect(isClaimed(join(cache, "queue"))).toBe(false);
});

test("one that may not wait does not wait behind another either", async () => {
  const cache = temporary();
  const full = { ...quiet, refusal: () => "full", cache, graceMs: 20 };
  const waiting = reservePlace({ ...full, simulator: "App one", waitMs: 300 }).catch(() => "gave up");
  const started = Date.now();
  await expect(reservePlace({ ...full, simulator: "App two", waitMs: 0 })).rejects.toThrow("queue");
  expect(Date.now() - started).toBeLessThan(250);
  expect(await waiting).toBe("gave up");
});

test("lanes take turns, but none waits for ever", async () => {
  const cache = temporary();
  const take = (waitMs: number) => takeTurn({ ...quiet, waitMs, cache });
  const turn = await take(0);
  expect(turn).toBeDefined();
  expect(await take(20)).toBeUndefined();
  const next = take(5000);
  turn!.release();
  expect(await next).toBeDefined();
});

test("a lock of a dead process, or a very old one, is free", () => {
  const lock = (pid: number, ageMs: number) => {
    const directory = temporary();
    mkdirSync(directory, { recursive: true });
    const file = join(directory, ".lock");
    writeFileSync(file, `${pid}\n`);
    const time = new Date(Date.now() - ageMs);
    utimesSync(file, time, time);
    return directory;
  };
  expect(isClaimed(lock(process.pid, 5000), 60_000)).toBe(true);
  expect(isClaimed(lock(process.pid, 90_000), 60_000)).toBe(false);
  expect(isClaimed(lock(999_999, 5000), 60_000)).toBe(false);
  expect(claimDirectory(lock(process.pid, 90_000), 60_000)).toBeDefined();
});

test("reclaims the lane idle for longest, never one in use, shared or starting", () => {
  const make = (id: string, idleMinutes: number | undefined, extra = {}) => ({
    id,
    simulator: `App ${id}`,
    booted: true,
    used: () =>
      idleMinutes === undefined ? undefined : new Date(Date.now() - idleMinutes * 60_000),
    shared: () => false,
    ...extra,
  });
  const lanes = [
    make("busy", 5),
    make("idle", 40),
    make("idlest", 90),
    make("shared", 100, { shared: () => true }),
    make("starting", 100),
    make("own", 100),
    make("off", 100, { booted: false }),
    make("unknown", undefined),
  ];
  const options = { hours: 0.5, except: "own", starting: ["App starting"] };
  expect(laneToReclaim(lanes, options)?.id).toBe("idlest");
  expect(laneToReclaim(lanes, { ...options, hours: 2 })).toBeUndefined();
});

test("a simulator that is starting counts toward the limit, once", () => {
  const simulators: Simulator[] = [{ udid: "A", name: "App one", state: "Booted" }];
  const options = { simulators, target: { name: "App new" }, limit: 2, checkouts: new Map() };
  expect(limitError({ ...options, starting: ["App one", "App new"] })).toBeUndefined();
  expect(limitError({ ...options, starting: ["App two"] })).toContain("App two: another");
});

test("the waiting times can change or be turned off", () => {
  expect(waitMinutes(undefined)).toBe(10);
  expect(waitMinutes("0")).toBe(0);
  expect(reclaimMinutes("")).toBe(30);
  expect(() => reclaimMinutes("soon")).toThrow("SIMLANE_RECLAIM_MINUTES");
});
