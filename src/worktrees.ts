/**
 * `simlane clean --merged`: removes the worktree, the lane, the Xcode DerivedData and the local
 * branch of every pull request that has merged, or that was closed at least a day ago. A closed
 * pull request keeps its commits on GitHub. Then it deletes simulators that nobody booted for a
 * week, and lists old worktrees that never had a pull request.
 *
 * With branch names it cleans only those. A named branch goes even when its pull request closed
 * today, or when it has no pull request and no change of its own.
 *
 * A worktree in use is kept: a process works in it, or an agent touched its lease file in the last
 * hour. `--force` removes it anyway.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { clean, cleanIdle } from "./down.ts";
import { attempt } from "./process.ts";

export type Worktree = { path: string; branch?: string; locked?: boolean };
export type PullState = "OPEN" | "MERGED" | "CLOSED";
export type Pull = {
  number: number;
  state: PullState;
  closedAt?: string | null;
  headRefName: string;
  headRefOid: string;
};
export type Branch = {
  name: string;
  worktree?: string;
  // Every local commit is in the pull request or on main, so nothing local is lost.
  tipInPull: (pull: Pull) => boolean;
  tipOnMain: () => boolean;
  dirty: boolean;
  locked?: boolean;
  // Why the worktree is in use, if it is.
  inUse?: string;
};
export type Removal = { branch: string; worktree?: string; pull?: number };
export type Skip = { branch: string; reason: string };

// An agent may close a pull request and go on in the same worktree.
const CLOSED_GRACE_MS = 24 * 60 * 60 * 1000;
const IDLE_SIMULATOR_DAYS = 7;
const FORGOTTEN_WORKTREE_DAYS = 7;

// Any agent harness may touch this file in a worktree's git dir
// (`git rev-parse --git-dir`) while it works there. A session that started in the
// main checkout and moved into the worktree has no process whose working folder
// is the worktree, so `lsof` alone cannot see it.
export const AGENT_LEASE_FILE = "agent-active";
export const AGENT_LEASE_MINUTES = 60;

/** Parses `lsof -a -d cwd -F pn`: each process is a `p<pid>` line, then an `n<path>` line. */
export function parseCwds(lsof: string) {
  const cwds = new Map<number, string>();
  let pid: number | undefined;
  for (const line of lsof.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== undefined) cwds.set(pid, line.slice(1));
  }
  return cwds;
}

export type Process = { ppid: number; command: string };

/** Parses `ps -axo pid=,ppid=,command=`. */
export function parseProcesses(ps: string) {
  const processes = new Map<number, Process>();
  for (const line of ps.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (match) processes.set(Number(match[1]), { ppid: Number(match[2]), command: match[3] ?? "" });
  }
  return processes;
}

/** This process and its parents, such as the post-merge shell that started it. */
export function selfAndParents(pid: number, processes: Map<number, Process>) {
  const chain = new Set<number>();
  for (let current: number | undefined = pid; current && !chain.has(current);) {
    chain.add(current);
    current = processes.get(current)?.ppid;
  }
  return chain;
}

export function inUseReason(input: {
  worktree: string;
  cwds: Map<number, string>;
  processes: Map<number, Process>;
  exclude: Set<number>;
  leaseMinutesAgo?: number;
}) {
  const users = [...input.cwds]
    .filter(([pid, cwd]) => !input.exclude.has(pid) && isInside(cwd, input.worktree))
    .map(([pid]) => pid);
  const [first] = users;
  if (first !== undefined) {
    const command = (input.processes.get(first)?.command ?? "unknown").slice(0, 80);
    const more = users.length > 1 ? ` and ${users.length - 1} more` : "";
    return `in use by ${first} (${command})${more}`;
  }
  const minutes = input.leaseMinutesAgo;
  if (minutes !== undefined && minutes < AGENT_LEASE_MINUTES)
    return `an agent used it ${Math.floor(minutes)} minutes ago`;
  return undefined;
}

export function parseWorktrees(porcelain: string): Worktree[] {
  return porcelain
    .trim()
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const lines = block.split("\n");
      const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
      const branch = lines
        .find((line) => line.startsWith("branch refs/heads/"))
        ?.slice("branch refs/heads/".length);
      const locked = lines.some((line) => line === "locked" || line.startsWith("locked "));
      return { path: path ?? "", branch, ...(locked ? { locked } : {}) };
    })
    .filter((worktree) => worktree.path);
}

export function planCleanup(input: {
  branches: Branch[];
  pulls: Pull[];
  now: number;
  /** The default branch. */
  main: string;
  mainCheckout: string;
  current: string;
  only?: string[];
  force?: boolean;
}) {
  const remove: Removal[] = [];
  const skip: Skip[] = [];
  const only = input.only;
  for (const name of only ?? []) {
    if (name === input.main) skip.push({ branch: name, reason: `is ${name}` });
    else if (!input.branches.some((branch) => branch.name === name))
      skip.push({ branch: name, reason: "is not a local branch" });
  }
  for (const branch of input.branches) {
    if (branch.name === input.main) continue;
    if (only && !only.includes(branch.name)) continue;
    const own = input.pulls.filter((pull) => pull.headRefName === branch.name);
    if (own.some((pull) => pull.state === "OPEN")) {
      if (only) skip.push({ branch: branch.name, reason: "has an open PR" });
      continue;
    }
    const finished = own.filter(
      (pull) =>
        pull.state === "MERGED" ||
        only ||
        input.now - Date.parse(pull.closedAt ?? "") >= CLOSED_GRACE_MS,
    );
    // A branch name can be reused, so match the pull request by its last commit too.
    const pull = finished.find((pull) => branch.tipInPull(pull));
    if (!pull && finished.length > 0) {
      skip.push({
        branch: branch.name,
        reason: "has changes that are not in its finished PR or on main",
      });
      continue;
    }
    if (!pull && !only) continue;
    if (!pull && !branch.tipOnMain()) {
      skip.push({ branch: branch.name, reason: "has commits but no PR" });
      continue;
    }
    if (branch.worktree === input.mainCheckout)
      skip.push({ branch: branch.name, reason: "is checked out in the main checkout" });
    else if (branch.worktree && isInside(input.current, branch.worktree))
      skip.push({ branch: branch.name, reason: "is the current worktree" });
    else if (branch.locked) skip.push({ branch: branch.name, reason: "is locked" });
    else if (branch.inUse && !input.force) skip.push({ branch: branch.name, reason: branch.inUse });
    else if (branch.dirty) skip.push({ branch: branch.name, reason: "has uncommitted changes" });
    else remove.push({ branch: branch.name, worktree: branch.worktree, pull: pull?.number });
  }
  return { remove, skip };
}

/** Worktrees no cleanup removes, because they have no pull request: a human decides. */
export function forgottenWorktrees(input: {
  branches: (Branch & { lastCheckout?: number })[];
  pulls: Pull[];
  mainCheckout: string;
  now: number;
}): string[] {
  const oldest = input.now - FORGOTTEN_WORKTREE_DAYS * 24 * 60 * 60 * 1000;
  return input.branches
    .filter(
      ({ name, worktree, inUse, lastCheckout }) =>
        worktree !== undefined &&
        worktree !== input.mainCheckout &&
        !inUse &&
        lastCheckout !== undefined &&
        lastCheckout < oldest &&
        !input.pulls.some((pull) => pull.headRefName === name),
    )
    .map((branch) => {
      const work = [
        !branch.tipOnMain() && "commits that are not on main",
        branch.dirty && "uncommitted changes",
      ].filter(Boolean);
      return `${branch.name}: ${work.join(" and ") || "no changes"}`;
    });
}

export type Git = (args: string[]) => { ok: boolean; out: string };

// `git cherry <upstream> <branch>` marks a local commit `-` when upstream has the
// same change under another hash, as after a rebase, and `+` when it does not.
function unmatchedCommits(git: Git, upstream: string, ref: string) {
  const cherry = git(["cherry", upstream, ref]);
  if (!cherry.ok) return undefined;
  return cherry.out
    .split("\n")
    .filter((line) => line.startsWith("+ "))
    .map((line) => line.slice(2).trim());
}

/**
 * Whether every commit on `ref` is already in the pull request or on main,
 * so removing the branch loses no change.
 */
export function localChangesMerged(git: Git, ref: string, pullHead: string, main: string) {
  if (git(["merge-base", "--is-ancestor", ref, pullHead]).ok) return true;
  const notInPull = unmatchedCommits(git, pullHead, ref);
  const notOnMain = unmatchedCommits(git, main, ref);
  if (!notInPull || !notOnMain) return false;
  const left = notInPull.filter((commit) => notOnMain.includes(commit));
  if (left.length === 0) return true;
  const mainTree = git(["rev-parse", `${main}^{tree}`]);
  if (!mainTree.ok) return false;
  // A branch rebased before its merge can hold an older copy of a commit. Its
  // patch-id differs when only the nearby lines changed, so instead replay the
  // commit onto main: if main's tree stays the same, main already has the change.
  // A conflict counts as a real change.
  return left.every((commit) => {
    const replay = git(["merge-tree", "--write-tree", `--merge-base=${commit}^`, main, commit]);
    return replay.ok && replay.out.split("\n")[0] === mainTree.out;
  });
}

// A worktree is moved here in one rename, then deleted. Deleting node_modules
// takes long enough that a caller with a time limit can kill it halfway, and a
// half-deleted worktree looks like uncommitted work, so later runs keep it
// forever. Here a killed run leaves only this folder, and the next run deletes it.
export function trashFolder(repo: string) {
  return join(repo, ".worktrees", ".removing");
}

function isInside(path: string, directory: string) {
  return path === directory || path.startsWith(`${directory}/`);
}

const FETCH_TIMEOUT_MS = 60_000;

/**
 * Drops the variables a Git hook exports for its own repository, such as GIT_DIR, so that git reads
 * the worktree it runs in. GIT_CONFIG_COUNT stays, although Git lists it with them: a caller can use
 * it to replace a Keychain credential helper, which would otherwise open a dialog and wait forever.
 */
export function dropHookVariables(env: Record<string, string | undefined>) {
  const listed = attempt(["git", "rev-parse", "--local-env-vars"]).stdout;
  for (const name of listed.trim().split("\n")) if (name !== "GIT_CONFIG_COUNT") delete env[name];
}

function gitFetch(repo: string) {
  const result = spawnSync("git", ["fetch", "--quiet", "--prune", "origin"], {
    cwd: repo,
    stdio: ["ignore", "inherit", "inherit"],
    timeout: FETCH_TIMEOUT_MS,
  });
  if (result.status === 0) return;
  const stuck = (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  const why = stuck ? "did not finish in 60 seconds; Git may wait for a Keychain dialog" : "failed";
  console.warn(`git fetch ${why}. Using the refs already fetched.`);
}

export async function cleanMerged(options: { only: string[]; dryRun: boolean; force: boolean }) {
  const { only, dryRun, force } = options;
  dropHookVariables(process.env);
  const run = (command: string, args: string[], cwd = process.cwd()) => {
    const { ok, stdout, output } = attempt([command, ...args], { cwd });
    return { ok, out: stdout.trim(), output };
  };

  const commonDir = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!commonDir.ok) throw new Error("Run this inside a git repository.");
  const repo = dirname(commonDir.out);
  if (!dryRun) rmSync(trashFolder(repo), { recursive: true, force: true });
  gitFetch(repo);

  const listed = run(
    "gh",
    [
      ...["pr", "list", "--state", "all", "--limit", "500"],
      ...["--json", "number,state,closedAt,headRefName,headRefOid"],
    ],
    repo,
  );
  if (!listed.ok) throw new Error(`Cannot list pull requests.\n${listed.output}`);
  const pulls = JSON.parse(listed.out) as Pull[];

  const remoteHead = run("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], repo);
  const main = remoteHead.ok ? remoteHead.out.replace(/^origin\//, "") : "main";
  const mainRef = `refs/remotes/origin/${main}`;
  const git: Git = (args) => run("git", args, repo);

  const worktrees = parseWorktrees(run("git", ["worktree", "list", "--porcelain"], repo).out);
  const names = run("git", ["for-each-ref", "--format=%(refname:short)", "refs/heads"], repo)
    .out.split("\n")
    .filter(Boolean);
  // A failed lsof or ps finds nobody. Uncommitted and unpushed work is still kept.
  const cwds = parseCwds(run("lsof", ["-a", "-d", "cwd", "-F", "pn"]).out);
  const processes = parseProcesses(run("ps", ["-axo", "pid=,ppid=,command="]).out);
  const exclude = selfAndParents(process.pid, processes);
  const modified = (worktree: string, file: string) => {
    const path = run("git", ["rev-parse", "--path-format=absolute", "--git-path", file], worktree);
    try {
      return statSync(path.out).mtimeMs;
    } catch {
      return undefined;
    }
  };

  const branches = names.map((name) => {
    const found = worktrees.find((worktree) => worktree.branch === name);
    const worktree = found?.path;
    const lease = worktree && modified(worktree, AGENT_LEASE_FILE);
    return {
      name,
      worktree,
      tipInPull: (pull: Pull) =>
        localChangesMerged(git, `refs/heads/${name}`, pull.headRefOid, mainRef),
      tipOnMain: () => localChangesMerged(git, `refs/heads/${name}`, mainRef, mainRef),
      // Git writes this log at every commit and checkout.
      lastCheckout: worktree ? modified(worktree, "logs/HEAD") : undefined,
      dirty: worktree ? run("git", ["status", "--porcelain"], worktree).out !== "" : false,
      locked: found?.locked,
      inUse: worktree
        ? inUseReason({
            worktree,
            cwds,
            processes,
            exclude,
            leaseMinutesAgo: lease ? (Date.now() - lease) / 60_000 : undefined,
          })
        : undefined,
    };
  });

  const plan = planCleanup({
    branches,
    pulls,
    now: Date.now(),
    main,
    mainCheckout: repo,
    current: resolve(process.cwd()),
    only: only.length > 0 ? only : undefined,
    force,
  });

  for (const { branch, reason } of plan.skip) console.log(`Kept ${branch}: ${reason}.`);
  for (const { branch, worktree, pull } of plan.remove) {
    const what = worktree ? `${branch} and ${worktree}` : branch;
    const why = pull ? `#${pull}` : "no changes of its own";
    if (worktree) await clean({ worktree, dryRun, quiet: true });
    if (dryRun) {
      console.log(`Would remove ${what} (${why}).`);
      continue;
    }
    if (worktree) {
      const trash = join(trashFolder(repo), `${basename(worktree)}-${process.pid}`);
      try {
        mkdirSync(trashFolder(repo), { recursive: true });
        renameSync(worktree, trash);
      } catch (error) {
        console.log(`Kept ${branch}: cannot move the worktree away. ${error}`);
        continue;
      }
      run("git", ["worktree", "prune"], repo);
      rmSync(trash, { recursive: true, force: true });
      // Again, because Xcode's DerivedData counts as orphaned only once the worktree is gone.
      await clean({ worktree, dryRun, quiet: true });
    }
    const deletion = run("git", ["branch", "-D", branch], repo);
    console.log(deletion.ok ? `Removed ${what} (${why}).` : `Kept ${branch}: ${deletion.output}`);
  }
  if (!dryRun) run("git", ["worktree", "prune"], repo);
  if (only.length > 0) return;

  await cleanIdle({ days: IDLE_SIMULATOR_DAYS, dryRun, quiet: true });
  const forgotten = forgottenWorktrees({ branches, pulls, mainCheckout: repo, now: Date.now() });
  if (forgotten.length === 0) return;
  console.log(
    `\nWorktrees with no PR, untouched for ${FORGOTTEN_WORKTREE_DAYS} days. ` +
      "`simlane clean --merged <branch>` removes one that has no changes:",
  );
  for (const line of forgotten) console.log(`  ${line}`);
}
