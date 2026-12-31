import { afterEach, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPrScreensBlock,
  columnName,
  githubWebUrl,
  insertPrScreensBlock,
  PR_SCREENS_END,
  PR_SCREENS_START,
  publishPrScreens,
} from "../src/screens-pr.ts";
import type { ScreenSheet } from "../src/screens-sheet.ts";

const REPO = "https://github.com/owner/app";
const COMMIT = "fedcba9876543210fedcba9876543210fedcba98";

function sheet(device: string, overrides: Partial<ScreenSheet> = {}): ScreenSheet {
  return {
    createdAt: "2026-12-23T10:22:16.778Z",
    device,
    commit: "camera-denied-card e9817f67",
    commitSha: "e9817f671910ca9b607898c86318dc45a7e4696b",
    options: { home: "tw" },
    states: { "camera-denied": "Camera access is off" },
    languages: { "en-US": "English", "fr-FR": "Français" },
    results: [
      { state: "camera-denied", language: "en-US", filename: "camera-denied-en-US.png" },
      { state: "camera-denied", language: "fr-FR", filename: "camera-denied-fr-FR.png" },
    ],
    ...overrides,
  };
}

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function git(cwd: string, ...args: string[]) {
  const child = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(stderr);
  return stdout.trim();
}

test("columnName keeps a folder name usable as a path", () => {
  expect(columnName(".screens/before")).toBe("before");
  expect(columnName("/tmp/Narrow After/")).toBe("narrow-after");
  expect(() => columnName("/tmp/___")).toThrow("Cannot name a column");
});

test("the block shows each state and language once, with a cell per folder", () => {
  const after = sheet("iPhone SE (3rd generation) · iOS 27.2");
  after.results[1] = {
    ...after.results[1]!,
    notes: ["cut off: Accès à l’appareil photo requis"],
  };
  const block = buildPrScreensBlock({
    columns: [
      {
        name: "before",
        sheet: sheet("iPhone 17 · iOS 27.2", {
          results: [
            {
              state: "camera-denied",
              language: "en-US",
              filename: "camera-denied-en-US.png",
              error: "Timed out",
            },
          ],
        }),
      },
      { name: "after", sheet: after },
    ],
    repoUrl: REPO,
    commit: COMMIT,
    language: "zh-TW",
  });
  expect(block.startsWith(PR_SCREENS_START)).toBe(true);
  expect(block.endsWith(PR_SCREENS_END)).toBe(true);
  expect(block).toContain("**after**：iPhone SE (3rd generation) · iOS 27.2");
  expect(block).toContain(`${REPO}/raw/${COMMIT}/after/camera-denied-fr-FR.jpg`);
  expect(block).toContain("沒拍到：Timed out");
  expect(block).toContain("沒有拍");
  expect(block).toContain("⚠️ cut off: Accès à l’appareil photo requis");
  expect(block.match(/<tr>\n/g)).toHaveLength(2);
});

test("insertPrScreensBlock replaces the old block, or goes before the evidence", () => {
  const block = `${PR_SCREENS_START}\nnew\n${PR_SCREENS_END}`;
  const old = `summary\n\n${PR_SCREENS_START}\nold\n${PR_SCREENS_END}\n\n<details>\nevidence`;
  expect(insertPrScreensBlock(old, block)).toBe(`summary\n\n${block}\n\n<details>\nevidence`);
  expect(insertPrScreensBlock("summary\n\n<details>\nevidence", block)).toBe(
    `summary\n\n${block}\n\n<details>\nevidence`,
  );
  expect(insertPrScreensBlock("summary\n", block)).toBe(`summary\n\n${block}\n`);
});

test("publishPrScreens pushes one parentless commit of JPEGs to the branch's ref", async () => {
  const root = await mkdtemp(join(tmpdir(), "simlane-pr-screens-test-"));
  directories.push(root);
  const bare = join(root, "remote.git");
  const repo = join(root, "repo");
  await git(root, "init", "--quiet", "--bare", bare);
  await git(root, "init", "--quiet", repo);
  await git(repo, "config", "user.email", "test@example.com");
  await git(repo, "config", "user.name", "Test");
  await git(repo, "remote", "add", "origin", bare);
  const folders = ["before", "after"].map((name) => join(root, ".screens", name));
  for (const folder of folders) {
    await mkdir(folder, { recursive: true });
    const captured = sheet("iPhone 17 · iOS 27.2");
    await writeFile(join(folder, "manifest.json"), JSON.stringify(captured));
    for (const result of captured.results)
      await writeFile(join(folder, result.filename), result.filename);
  }
  const options = {
    folders,
    branch: "camera-denied-card",
    repoRoot: repo,
    convert: (png: string, jpg: string) => copyFile(png, jpg),
  };

  await publishPrScreens(options);
  const second = await publishPrScreens(options);
  expect(second.ref).toBe("refs/pr-screens/camera-denied-card");
  expect(await git(bare, "rev-parse", second.ref)).toBe(second.commit);
  expect(await git(bare, "rev-list", "--count", second.ref)).toBe("1");
  const files = (await git(bare, "ls-tree", "-r", "--name-only", second.ref)).split("\n");
  expect(files.sort()).toEqual([
    "after/camera-denied-en-US.jpg",
    "after/camera-denied-fr-FR.jpg",
    "before/camera-denied-en-US.jpg",
    "before/camera-denied-fr-FR.jpg",
  ]);
  expect(second.block).toContain(`/raw/${second.commit}/before/camera-denied-en-US.jpg`);
  expect(await git(repo, "status", "--porcelain")).toBe("");

  await expect(publishPrScreens({ ...options, branch: "main" })).rejects.toThrow("not on main");
});

test("githubWebUrl reads https and ssh remotes", () => {
  expect(githubWebUrl("https://github.com/owner/app.git")).toBe(REPO);
  expect(githubWebUrl("git@github.com:owner/app.git")).toBe(REPO);
  expect(githubWebUrl("/tmp/bare")).toBeUndefined();
});
