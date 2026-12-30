import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appIdentity,
  hashSources,
  keepApp,
  keptApps,
  planApp,
  type DevApp,
} from "../src/builds.ts";
import { xcconfig } from "../src/compilation-cache.ts";

describe("which app to install", () => {
  const app = (udid: string, native: string | undefined, mtime = 0): DevApp => ({
    udid,
    path: `/${udid}/App.app`,
    mtime,
    native,
  });

  test("keeps the target's own app when its native code matches", () => {
    expect(planApp([app("own", "f"), app("other", "f", 9)], "own", "f")).toEqual({ action: "keep" });
  });

  test("copies the newest match", () => {
    const newest = app("new", "f", 2);
    const apps = [app("own", "old"), app("older", "f", 1), newest];
    expect(planApp(apps, "own", "f")).toEqual({ action: "copy", app: newest });
  });

  test("copies a kept app before one on a simulator, which can be deleted meanwhile", () => {
    const kept: DevApp = { path: "/apps/f/App.app", mtime: 0, native: "f" };
    expect(planApp([app("other", "f", 9), kept], "own", "f")).toEqual({ action: "copy", app: kept });
  });

  test("needs the same Watch sources only when the Watch is wanted", () => {
    const own = app("own", "f-old");
    expect(planApp([own], "own", "f-new")).toEqual({ action: "keep" });
    expect(planApp([own], "own", "f-new", true)).toEqual({ action: "build" });
    expect(planApp([app("own", "g-new")], "own", "f-new")).toEqual({ action: "build" });
  });

  test("builds when no app matches, or when an app has no record", () => {
    expect(planApp([app("own", undefined), app("b", "old")], "own", "f")).toEqual({ action: "build" });
  });
});

test("an app keeps its identity when it is copied, and loses it when it changes", () => {
  const make = (code: string) => {
    const path = join(mkdtempSync(join(tmpdir(), "simlane-")), "Demo.app");
    mkdirSync(join(path, "_CodeSignature"), { recursive: true });
    writeFileSync(join(path, "_CodeSignature/CodeResources"), "hashes");
    writeFileSync(join(path, "Demo"), code);
    return path;
  };
  expect(appIdentity(make("a"))).toBe(appIdentity(make("a"))!);
  expect(appIdentity(make("a"))).not.toBe(appIdentity(make("b"))!);
  expect(appIdentity("/nowhere/Demo.app")).toBeUndefined();
});

test("the compilation cache maps the checkout to a fixed name", () => {
  expect(xcconfig("/repo/.worktrees/a", "/cas")).toContain('"/repo/.worktrees/a=/^repo"');
});

test("a kept app outlives its source, and the newest two of the newest two fingerprints stay", () => {
  const root = mkdtempSync(join(tmpdir(), "simlane-"));
  const folder = join(root, "apps");
  const source = join(root, "Demo.app");
  const build = (text: string) => {
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "Demo"), text);
  };
  build("one");
  keepApp(folder, source, "a");
  rmSync(source, { recursive: true });
  expect(keptApps(folder).map(({ native }) => native)).toEqual(["a"]);
  expect(existsSync(join(folder, "a/Demo.app/Demo"))).toBe(true);
  build("two");
  keepApp(folder, source, "b");
  Bun.sleepSync(5);
  keepApp(folder, source, "a");
  Bun.sleepSync(5);
  keepApp(folder, source, "c");
  const kept = () => keptApps(folder).map(({ native }) => native).sort();
  expect(kept()).toEqual(["a", "c"]);
  for (const native of ["c-1", "c-2"]) {
    Bun.sleepSync(5);
    keepApp(folder, source, native);
  }
  expect(kept()).toEqual(["a", "c-1", "c-2"]);
});

test("the Watch sources' hash follows content and names", () => {
  const root = mkdtempSync(join(tmpdir(), "simlane-"));
  Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  writeFileSync(join(root, ".gitignore"), "generated.*\n");
  mkdirSync(join(root, "watch/nested"), { recursive: true });
  writeFileSync(join(root, "watch/nested/App.swift"), "a");
  const first = hashSources(root, ["watch"]);
  writeFileSync(join(root, "watch/generated.entitlements"), "x");
  expect(hashSources(root, ["watch"])).toBe(first);
  writeFileSync(join(root, "watch/nested/App.swift"), "b");
  expect(hashSources(root, ["watch"])).not.toBe(first);
  expect(() => hashSources(root, ["gone"])).toThrow("gone");
});
