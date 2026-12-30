import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appIdentity, planApp, type DevApp } from "../src/builds.ts";
import { xcconfig } from "../src/compilation-cache.ts";

describe("which app to install", () => {
  const app = (udid: string, fingerprint: string | undefined, mtime = 0): DevApp => ({
    udid,
    path: `/${udid}/App.app`,
    mtime,
    fingerprint,
  });

  test("keeps the target's own app when its native code matches", () => {
    expect(planApp([app("own", "f"), app("other", "f", 9)], "own", "f")).toEqual({ action: "keep" });
  });

  test("copies the newest match", () => {
    const newest = app("new", "f", 2);
    const apps = [app("own", "old"), app("older", "f", 1), newest];
    expect(planApp(apps, "own", "f")).toEqual({ action: "copy", app: newest });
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
