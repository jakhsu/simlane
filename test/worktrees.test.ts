import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type Branch,
  forgottenWorktrees,
  type Git,
  inUseReason,
  localChangesMerged,
  parseCwds,
  parseProcesses,
  parseWorktrees,
  planCleanup,
  type Pull,
  selfAndParents,
  dropHookVariables,
} from "../src/worktrees.ts";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const pull: Pull = { number: 7, state: "MERGED", headRefName: "fix-a", headRefOid: "abc" };

function branch(overrides: Partial<Branch> & { name: string }): Branch {
  return { tipInPull: () => true, tipOnMain: () => false, dirty: false, ...overrides };
}

function plan(branches: Branch[], pulls = [pull]) {
  return planCleanup({ branches, pulls, now: NOW, main: "main", mainCheckout: "/repo", current: "/repo" });
}

test("parses branches and detached worktrees", () => {
  const porcelain = [
    "worktree /repo\nHEAD 111\nbranch refs/heads/main",
    "worktree /repo/.worktrees/fix-a\nHEAD 222\nbranch refs/heads/fix-a",
    "worktree /tmp/check\nHEAD 333\ndetached",
  ].join("\n\n");
  expect(parseWorktrees(`${porcelain}\n`)).toEqual([
    { path: "/repo", branch: "main" },
    { path: "/repo/.worktrees/fix-a", branch: "fix-a" },
    { path: "/tmp/check", branch: undefined },
  ]);
});

test("removes a merged branch and its worktree", () => {
  expect(plan([branch({ name: "fix-a", worktree: "/repo/.worktrees/fix-a" })])).toEqual({
    remove: [{ branch: "fix-a", worktree: "/repo/.worktrees/fix-a", pull: 7 }],
    skip: [],
  });
});

test("removes a merged branch without a worktree", () => {
  expect(plan([branch({ name: "fix-a" })]).remove).toEqual([{ branch: "fix-a", pull: 7 }]);
});

test("ignores main and branches without a merged pull request", () => {
  expect(plan([branch({ name: "main" }), branch({ name: "wip" })])).toEqual({
    remove: [],
    skip: [],
  });
});

test("keeps a branch with commits after the merged pull request", () => {
  expect(plan([branch({ name: "fix-a", tipInPull: () => false })])).toEqual({
    remove: [],
    skip: [{ branch: "fix-a", reason: "has changes that are not in its finished PR or on main" }],
  });
});

test("keeps a worktree with uncommitted changes", () => {
  const result = plan([branch({ name: "fix-a", worktree: "/repo/.worktrees/fix-a", dirty: true })]);
  expect(result.remove).toEqual([]);
  expect(result.skip).toEqual([{ branch: "fix-a", reason: "has uncommitted changes" }]);
});

test("keeps the current worktree and the main checkout", () => {
  const current = planCleanup({
    branches: [branch({ name: "fix-a", worktree: "/repo/.worktrees/fix-a" })],
    pulls: [pull],
    now: NOW,
    main: "main", mainCheckout: "/repo",
    current: "/repo/.worktrees/fix-a/packages/mobile",
  });
  expect(current.skip).toEqual([{ branch: "fix-a", reason: "is the current worktree" }]);

  expect(plan([branch({ name: "fix-a", worktree: "/repo" })]).skip).toEqual([
    { branch: "fix-a", reason: "is checked out in the main checkout" },
  ]);
});

const pullB: Pull = { number: 8, state: "MERGED", headRefName: "fix-b", headRefOid: "def" };

function planOnly(only: string[], branches: Branch[], current = "/repo") {
  return planCleanup({
    branches,
    pulls: [pull, pullB],
    now: NOW,
    main: "main", mainCheckout: "/repo",
    current,
    only,
  });
}

test("with names, cleans only the named branches", () => {
  const result = planOnly(
    ["fix-b"],
    [branch({ name: "fix-a" }), branch({ name: "fix-b" }), branch({ name: "fix-c" })],
  );
  expect(result).toEqual({ remove: [{ branch: "fix-b", pull: 8 }], skip: [] });
});

test("with several names, cleans each of them", () => {
  const result = planOnly(
    ["fix-b", "fix-a"],
    [branch({ name: "fix-a" }), branch({ name: "fix-b" })],
  );
  expect(result.remove).toEqual([
    { branch: "fix-a", pull: 7 },
    { branch: "fix-b", pull: 8 },
  ]);
});

test("a named branch that is not local is reported", () => {
  expect(planOnly(["nope"], [branch({ name: "fix-a" })])).toEqual({
    remove: [],
    skip: [{ branch: "nope", reason: "is not a local branch" }],
  });
});

test("a named branch with commits and no pull request is kept", () => {
  expect(planOnly(["wip"], [branch({ name: "wip" })])).toEqual({
    remove: [],
    skip: [{ branch: "wip", reason: "has commits but no PR" }],
  });
});

test("a named branch with no pull request and no changes of its own is removed", () => {
  const wip = branch({ name: "wip", worktree: "/repo/.worktrees/wip", tipOnMain: () => true });
  expect(planOnly(["wip"], [wip]).remove).toEqual([
    { branch: "wip", worktree: "/repo/.worktrees/wip", pull: undefined },
  ]);
  expect(plan([wip]).remove).toEqual([]);
  expect(planOnly(["wip"], [{ ...wip, dirty: true }]).remove).toEqual([]);
});

test("a closed pull request is removed after a day, or at once by name", () => {
  const closed = (closedAt: string): Pull => ({ ...pull, state: "CLOSED", closedAt });
  const branches = [branch({ name: "fix-a" })];
  expect(plan(branches, [closed("2026-12-29T11:00:00Z")]).remove).toHaveLength(1);
  const today = [closed("2026-12-30T11:00:00Z")];
  expect(plan(branches, today)).toEqual({ remove: [], skip: [] });
  const named = { branches, pulls: today, now: NOW, main: "main", mainCheckout: "/repo", current: "/repo" };
  expect(planCleanup({ ...named, only: ["fix-a"] }).remove).toHaveLength(1);
});

test("a branch with an open pull request stays, even when an older one finished", () => {
  const open: Pull = { ...pull, number: 9, state: "OPEN" };
  expect(plan([branch({ name: "fix-a" })], [pull, open]).remove).toEqual([]);
});

test("lists old worktrees that never had a pull request", () => {
  const old = NOW - 8 * 24 * 60 * 60 * 1000;
  const at = (name: string, more: Partial<Branch> = {}, lastCheckout = old) => ({
    ...branch({ name, worktree: `/repo/.worktrees/${name}`, tipOnMain: () => true, ...more }),
    lastCheckout,
  });
  const branches = [
    at("empty"),
    at("work", { dirty: true, tipOnMain: () => false }),
    at("recent", {}, NOW),
    at("busy", { inUse: "in use by 1" }),
    at("fix-a"),
    at("main", { worktree: "/repo" }),
  ];
  expect(forgottenWorktrees({ branches, pulls: [pull], mainCheckout: "/repo", now: NOW })).toEqual([
    "empty: no changes",
    "work: commits that are not on main and uncommitted changes",
  ]);
});

test("a named main is kept", () => {
  expect(planOnly(["main"], [branch({ name: "main" })])).toEqual({
    remove: [],
    skip: [{ branch: "main", reason: "is main" }],
  });
});

test("a named branch still keeps the safety rules", () => {
  const result = planOnly(
    ["fix-a", "fix-b"],
    [
      branch({ name: "fix-a", worktree: "/repo/.worktrees/fix-a", dirty: true }),
      branch({ name: "fix-b", tipInPull: () => false }),
    ],
  );
  expect(result).toEqual({
    remove: [],
    skip: [
      { branch: "fix-a", reason: "has uncommitted changes" },
      { branch: "fix-b", reason: "has changes that are not in its finished PR or on main" },
    ],
  });
  const current = planOnly(
    ["fix-a"],
    [branch({ name: "fix-a", worktree: "/repo/.worktrees/fix-a" })],
    "/repo/.worktrees/fix-a",
  );
  expect(current.skip).toEqual([{ branch: "fix-a", reason: "is the current worktree" }]);
});

test("parses a locked worktree", () => {
  const porcelain =
    "worktree /repo/.worktrees/fix-a\nHEAD 222\nbranch refs/heads/fix-a\nlocked busy\n";
  expect(parseWorktrees(porcelain)).toEqual([
    { path: "/repo/.worktrees/fix-a", branch: "fix-a", locked: true },
  ]);
});

test("keeps a locked worktree", () => {
  const result = plan([
    branch({ name: "fix-a", worktree: "/repo/.worktrees/fix-a", locked: true }),
  ]);
  expect(result).toEqual({ remove: [], skip: [{ branch: "fix-a", reason: "is locked" }] });
});

test("keeps a worktree in use, unless forced", () => {
  const inUse = branch({
    name: "fix-a",
    worktree: "/repo/.worktrees/fix-a",
    inUse: "in use by 42 (sleep 600)",
  });
  expect(plan([inUse])).toEqual({
    remove: [],
    skip: [{ branch: "fix-a", reason: "in use by 42 (sleep 600)" }],
  });
  const forced = planCleanup({
    branches: [inUse],
    pulls: [pull],
    now: NOW,
    main: "main", mainCheckout: "/repo",
    current: "/repo",
    force: true,
  });
  expect(forced.remove).toEqual([{ branch: "fix-a", worktree: "/repo/.worktrees/fix-a", pull: 7 }]);
});

const lsof = [
  "p10",
  "fcwd",
  "n/repo",
  "p42",
  "fcwd",
  "n/repo/.worktrees/fix-a/packages/api",
  "p43",
  "fcwd",
  "n/repo/.worktrees/fix-ab",
  "p50",
  "fcwd",
  "n/repo/.worktrees/fix-a",
].join("\n");
const ps = ["    1     0 /sbin/launchd", "   10     1 git pull", "   42    10 sleep 600"].join(
  "\n",
);

test("parses process working folders and the process table", () => {
  expect([...parseCwds(lsof)]).toEqual([
    [10, "/repo"],
    [42, "/repo/.worktrees/fix-a/packages/api"],
    [43, "/repo/.worktrees/fix-ab"],
    [50, "/repo/.worktrees/fix-a"],
  ]);
  expect(parseProcesses(ps).get(42)).toEqual({ ppid: 10, command: "sleep 600" });
  expect([...selfAndParents(42, parseProcesses(ps))]).toEqual([42, 10, 1]);
});

test("a worktree is in use when a process works inside it", () => {
  const input = {
    worktree: "/repo/.worktrees/fix-a",
    cwds: parseCwds(lsof),
    processes: parseProcesses(ps),
    exclude: new Set<number>(),
  };
  expect(inUseReason(input)).toBe("in use by 42 (sleep 600) and 1 more");
  // Only the folder itself and what is under it: not a sibling with a longer name.
  expect(inUseReason({ ...input, worktree: "/repo/.worktrees/fix-ab" })).toBe(
    "in use by 43 (unknown)",
  );
  expect(inUseReason({ ...input, exclude: new Set([42, 50]) })).toBeUndefined();
});

test("a worktree is in use when an agent touched its lease in the last hour", () => {
  const input = {
    worktree: "/repo/.worktrees/fix-a",
    cwds: new Map<number, string>(),
    processes: new Map(),
    exclude: new Set<number>(),
  };
  expect(inUseReason({ ...input, leaseMinutesAgo: 12.7 })).toBe("an agent used it 12 minutes ago");
  expect(inUseReason({ ...input, leaseMinutesAgo: 61 })).toBeUndefined();
  expect(inUseReason(input)).toBeUndefined();
});

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

// main: base, then a change next to `edit` lands. Pull request #706 (`edit`) and
// #707 (`feature`) were made on base, then rebased onto main before each merged.
// The local branch still holds the commits from before the rebase.
function rebasedRepo() {
  const repo = mkdtempSync(join(tmpdir(), "simlane-worktree-clean-"));
  temporary.push(repo);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  const git: Git = (args) => {
    const result = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
    return { ok: result.status === 0, out: result.stdout.trim() };
  };
  function must(...args: string[]) {
    const result = git(args);
    if (!result.ok) throw new Error(`git ${args.join(" ")} failed`);
    return result.out;
  }
  function commit(message: string, files: Record<string, string>) {
    for (const [file, content] of Object.entries(files)) writeFileSync(join(repo, file), content);
    must("add", ".");
    must("commit", "--quiet", "-m", message);
    return must("rev-parse", "HEAD");
  }
  const lines = (word: string, line6: string) =>
    ["1", "2", "3", word, "5", line6, "7", "8", "9"].join("\n") + "\n";

  must("init", "--quiet", "--initial-branch=main");
  must("config", "user.name", "Clean Test");
  must("config", "user.email", "clean-test@example.com");
  must("config", "core.hooksPath", "/dev/null");
  const base = commit("base", { "a.ts": lines("ONE", "6") });

  must("switch", "--quiet", "-c", "local");
  const edit = commit("edit", { "a.ts": lines("ONE", "6 edited") });
  const feature = commit("feature", { "feature.ts": "feature\n" });

  must("switch", "--quiet", "main");
  commit("two", { "a.ts": lines("TWO", "6") });
  commit("edit", { "a.ts": lines("TWO", "6 edited") });
  const pullHead = commit("feature", { "feature.ts": "feature\n" });

  return { git, must, commit, base, edit, feature, pullHead, lines };
}

test("a branch rebased before its merge has all its changes on main", () => {
  const { git, must, base, edit, feature, pullHead } = rebasedRepo();
  expect(localChangesMerged(git, "local", pullHead, "main")).toBe(true);

  // Only the commit with the same patch-id as the pull request's head.
  must("switch", "--quiet", "-c", "only-feature", base);
  must("cherry-pick", feature);
  must("switch", "--quiet", "main");
  expect(localChangesMerged(git, "only-feature", pullHead, "main")).toBe(true);

  // The edit alone: its patch-id differs from main's because a nearby line changed.
  must("branch", "--quiet", "-f", "only-edit", edit);
  expect(git(["cherry", "main", "only-edit"]).out).toStartWith("+ ");
  expect(localChangesMerged(git, "only-edit", pullHead, "main")).toBe(true);
});

test("a branch with a change that is not on main is kept", () => {
  const { git, must, commit, pullHead } = rebasedRepo();
  must("switch", "--quiet", "local");
  commit("more", { "more.ts": "not merged\n" });
  must("switch", "--quiet", "main");
  expect(localChangesMerged(git, "local", pullHead, "main")).toBe(false);
});

test("a local commit that conflicts with main is kept", () => {
  const { git, must, commit, base, pullHead, lines } = rebasedRepo();
  must("switch", "--quiet", "-c", "other", base);
  commit("three", { "a.ts": lines("THREE", "6") });
  must("switch", "--quiet", "main");
  expect(localChangesMerged(git, "other", pullHead, "main")).toBe(false);
});

test("a local commit whose change main later replaced is kept", () => {
  const { git, must, commit, edit, pullHead, lines } = rebasedRepo();
  commit("later", { "a.ts": lines("TWO", "6 changed again") });
  must("branch", "--quiet", "only-edit", edit);
  expect(localChangesMerged(git, "only-edit", pullHead, "main")).toBe(false);
});

test("a hook's repository variables are dropped, but not the credential settings", () => {
  const env = { GIT_DIR: "/other/.git", GIT_CONFIG_COUNT: "1", PATH: "/bin" };
  dropHookVariables(env);
  expect(env).toEqual({ GIT_CONFIG_COUNT: "1", PATH: "/bin" } as typeof env);
});
