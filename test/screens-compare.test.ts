import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LayoutNode, ScreenResult, ScreenSheet } from "../src/screens-sheet.ts";
import {
  compareScreens,
  compareSheets,
  compareSummary,
  describeChange,
  layoutChanges,
  layoutOf,
} from "../src/screens-compare.ts";

const video = (w: number, h: number): LayoutNode => ({
  role: "GenericElement",
  label: "Video",
  frame: { x: 70, y: 114, w, h },
});
const next = (y: number): LayoutNode => ({
  role: "button",
  label: "Next",
  frame: { x: 207, y, w: 175, h: 52 },
});

const result = (language: "en-US" | "fr-FR", layout?: LayoutNode[]): ScreenResult => ({
  state: "onboarding-4",
  language,
  filename: `onboarding-4-${language}.png`,
  ...(layout ? { layout } : {}),
});

const sheet = (results: ScreenResult[]): ScreenSheet => ({
  createdAt: "2026-12-19T07:00:00.000Z",
  device: "iPhone 17 · iOS 27.2",
  commit: "main 7a4662cb",
  options: { home: "tw" },
  states: { "onboarding-4": "Video" },
  languages: { "en-US": "English", "fr-FR": "Français" },
  results,
});

describe("layout changes", () => {
  test("reports a resized and a moved element in points", () => {
    const changes = layoutChanges([video(261, 520), next(772)], [video(300, 598), next(790)]);
    expect(changes.map(describeChange)).toEqual([
      '"Video": 261×520 → 300×598 pt (+39×+78)',
      '"Next": moved 207,772 → 207,790 (0,+18)',
    ]);
  });

  test("reports elements that appear or go away, and keeps repeated labels apart", () => {
    const changes = layoutChanges([next(700), next(772)], [next(700), video(10, 10)]);
    expect(changes.map(describeChange)).toEqual([
      '"Video" appeared: 10×10 pt at 70,114',
      '"Next" #2 went away (was 175×52 pt)',
    ]);
  });

  test("ignores elements with no label or testID, and the status bar", () => {
    const unnamed = { frame: { x: 0, y: 100, w: 1, h: 1 } };
    const clock = (label: string) => ({ label, frame: { x: 56, y: 22, w: 37, h: 20 } });
    expect(layoutChanges([unnamed, clock("2:53 PM")], [clock("2:54 PM")])).toEqual([]);
  });
});

describe("layout from the accessibility tree", () => {
  test("keeps elements with a label or testID and a frame", () => {
    const frame = (y: number) => ({ x: 0, y, w: 10, h: 20 });
    expect(
      layoutOf({
        screen: { width: 402, height: 874 },
        nodes: [
          { ref: "@e1", role: "text", label: "2:47 PM", frame: frame(22) },
          { ref: "@e2", role: "button", label: "Skip", frame: frame(70) },
          { ref: "@e3", id: "video-frame", frame: frame(114) },
          { ref: "@e4", role: "GenericElement", frame: frame(200) },
          { ref: "@e5", label: "No frame" },
        ],
      }),
    ).toEqual([
      { role: "text", label: "2:47 PM", frame: frame(22) },
      { role: "button", label: "Skip", frame: frame(70) },
      { id: "video-frame", frame: frame(114) },
    ]);
  });
});

describe("sheet comparison", () => {
  test("pairs screens by state and language", () => {
    const comparisons = compareSheets(
      sheet([result("en-US", [video(261, 520)]), result("fr-FR")]),
      sheet([result("en-US", [video(300, 598)]), result("fr-FR")]),
      (before) => before.language === "fr-FR",
    );
    expect(comparisons.map((entry) => [entry.language, entry.samePixels])).toEqual([
      ["en-US", false],
      ["fr-FR", true],
    ]);
    expect(compareSummary(comparisons)).toEqual([
      "onboarding-4 · en-US",
      '  "Video": 261×520 → 300×598 pt (+39×+78)',
      "1 of 2 screens differ.",
    ]);
  });

  test("says when a run was taken without --layout", () => {
    const comparisons = compareSheets(
      sheet([result("en-US")]),
      sheet([result("en-US", [video(1, 1)])]),
      () => false,
    );
    expect(comparisons[0]!.changes).toBeUndefined();
    expect(compareSummary(comparisons)[1]).toContain("--layout");
  });
});

describe("compare folders", () => {
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
  });

  async function run(name: string, png: string, layout: LayoutNode[]) {
    const root = directories.at(-1)!;
    const folder = join(root, name);
    await mkdir(folder);
    await writeFile(join(folder, result("en-US").filename), png);
    await writeFile(
      join(folder, "manifest.json"),
      JSON.stringify(sheet([result("en-US", layout)])),
    );
    return folder;
  }

  test("writes a sheet with copies of both images", async () => {
    directories.push(await mkdtemp(join(tmpdir(), "screens-compare-")));
    const root = directories.at(-1)!;
    const before = await run("before", "old", [video(261, 520)]);
    const after = await run("after", "new", [video(300, 598)]);
    const output = join(root, "compare");
    const { sheet: html } = await compareScreens({ before, after, output });
    const page = await readFile(html, "utf8");
    expect(page).toContain("261×520 → 300×598 pt");
    expect(page).toContain('src="before/onboarding-4-en-US.png"');
    expect(await readFile(join(output, "after", result("en-US").filename), "utf8")).toBe("new");
    // A second run replaces its own folder.
    await compareScreens({ before, after, output });
  });

  test("refuses a folder it did not create", async () => {
    directories.push(await mkdtemp(join(tmpdir(), "screens-compare-")));
    const root = directories.at(-1)!;
    const before = await run("before", "old", []);
    const output = join(root, "mine");
    await mkdir(output);
    await writeFile(join(output, "notes.txt"), "keep");
    await expect(compareScreens({ before, after: before, output })).rejects.toThrow(
      "did not make it",
    );
  });
});
