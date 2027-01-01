#!/usr/bin/env bun
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { bench } from "./bench.ts";
import { record, shot } from "./capture.ts";
import { findConfig, loadProject } from "./config.ts";
import { doctor } from "./doctor.ts";
import { clean, cleanIdle, down, stopIdleLanes } from "./down.ts";
import { init } from "./init.ts";
import { bootedSimulator, currentLane } from "./lanes.ts";
import { logs } from "./logs.ts";
import { screens } from "./screens.ts";
import { serveSim } from "./serve-sim.ts";
import { sessionEnd } from "./session-end.ts";
import { status } from "./status.ts";
import { cleanMerged } from "./worktrees.ts";
import { ax, touch } from "./touch.ts";
import { StepError, up } from "./up.ts";

const HELP = `simlane: one iOS simulator, Metro and set of servers per git worktree

Set up
  doctor                      what this Mac lacks, and how to fix it
  init [app folder]           write simlane.config.ts from the Expo config

This checkout's lane
  up [--narrow] [--watch] [--remote] [--device <UDID or name>] [--metro-port <port>] [--port <server>=<port>]
                              start what is missing and open the app; safe to run again.
                              When every place is taken, it stops a lane idle for 30
                              minutes, or waits up to 10 minutes for a place.
                              --watch also pairs an Apple Watch and opens its app.
                              --remote also shows the simulator to your phone, live and with
                              touch, over Tailscale, until \`down\`; the lane also stops
                              itself after an hour without use (SIMLANE_IDLE_HOURS)
  down                        stop its servers, serve-sim and simulator
  ax [--json]                 what is on screen, with @eN refs and points to tap
  tap <x> <y> | tap @eN       tap, then print what changed, with refs to tap next
  swipe <x1> <y1> <x2> <y2> [--ms 200]
  type <text>                 type into the focused field
  shot [file]                 save a screenshot and print its path. \`screens --pr\` puts
                              those in .screens/before and .screens/after in the pull
                              request
  record <seconds> [file]     save a video and print its path
  tap, swipe, shot, record --watch
                              the same on the Apple Watch, which has no ax: tap by points
  screens [--states <a,b>] [--languages <a,b>] [--changed] [--output <dir>]
                              save an image of each screen the config names, in each
                              language; compare two runs, or show them in the pull
                              request. See \`screens --help\`
  logs [--grep <text>] [--seconds <n>]
                              the app's console output, until Ctrl-C

Every lane on this Mac
  status                      lanes and booted simulators: memory, idle time, and the
                              page that shows each one live
  down --idle <hours> [--dry-run]
                              stop the lanes nobody used for that long; \`up\` does this
                              for other lanes after an hour (SIMLANE_IDLE_HOURS)
  clean [--worktree <path>] [--dry-run]
                              delete lanes whose worktree is gone, or the given one,
                              and the Xcode DerivedData of deleted workspaces
  clean --idle <days> [--dry-run]
                              delete this project's shut-down simulators that nobody booted
                              for that long; the worktrees stay
  clean --merged [<branch>...] [--force] [--dry-run]
                              after a pull: remove the worktree, lane and branch of every
                              finished pull request, then \`--idle 7\`; keeps unsaved work

  bench [--reps 3] [--label <text>]
                              time this lane and compare with the last run
  session-end                 Claude Code SessionEnd hook: \`down\` if the session ran \`up\`

tap and swipe exit 0 when the screen changed, 2 when it did not, 1 on an error.`;

function positive(value: string | undefined, name: string): number {
  const number = Number(value);
  if (!(number > 0)) throw new Error(`${name} must be a number above 0, not "${value ?? ""}".`);
  return number;
}

function port(value: string, flag: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1024 || number > 65535) {
    throw new Error(`${flag} must be a port number from 1024 to 65535.`);
  }
  return number;
}

async function runUp(args: string[]) {
  const { config } = await loadProject();
  const own = config.flags ?? {};
  const { values } = parseArgs({
    args,
    options: {
      narrow: { type: "boolean", default: false },
      watch: { type: "boolean", default: false },
      remote: { type: "boolean", default: false },
      device: { type: "string" },
      "metro-port": { type: "string" },
      port: { type: "string", multiple: true },
      ...Object.fromEntries(Object.keys(own).map((name) => [name, { type: "boolean" as const }])),
    },
  });
  const typed = values as Record<string, string | boolean | string[] | undefined>;
  const names = (config.servers ?? []).map(({ name }) => name);
  const ports = ((typed.port as string[] | undefined) ?? []).map((entry) => {
    const [name = "", value = ""] = entry.split("=");
    if (!names.includes(name)) {
      throw new Error(
        `--port takes <server>=<port>. The servers are: ${names.join(", ") || "none"}.`,
      );
    }
    return [name, port(value, "--port")] as const;
  });
  await up({
    narrow: typed.narrow === true,
    watch: typed.watch === true,
    remote: typed.remote === true,
    device: typed.device as string | undefined,
    metroPort: typed["metro-port"]
      ? port(typed["metro-port"] as string, "--metro-port")
      : undefined,
    ports: new Map(ports),
    flags: Object.fromEntries(Object.keys(own).map((name) => [name, typed[name] === true])),
  });
}

async function serveSimOnLane(command: string, args: string[]) {
  const { udid } = bootedSimulator(await currentLane());
  const result = serveSim([command, ...args, "-d", udid]);
  console.log(result.output);
  return result.ok ? 0 : 1;
}

async function help() {
  console.log(HELP);
  if (!findConfig(process.cwd())) return;
  const { flags = {} } = (await loadProject()).config;
  const lines = Object.entries(flags).map(([name, text]) => `  up --${name}`.padEnd(30) + text);
  if (lines.length > 0) console.log(`\nThis project adds\n${lines.join("\n")}`);
}

const ON_WATCH = ["tap", "swipe", "shot", "record"];

async function main([command, ...given]: string[]): Promise<number | void> {
  const watch = ON_WATCH.includes(command ?? "") && given.includes("--watch");
  if (["ax", "type"].includes(command ?? "") && given.includes("--watch")) {
    throw new Error(
      command === "ax"
        ? "watchOS gives no accessibility tree. Look at `simlane shot --watch`, and tap by points."
        : "simlane cannot type on the Watch.",
    );
  }
  const args = watch ? given.filter((arg) => arg !== "--watch") : given;
  switch (command) {
    case "doctor":
      return doctor();
    case "init":
      return init(resolve(args[0] ?? "."));
    case "up":
      return runUp(args);
    case "down": {
      const { values } = parseArgs({
        args,
        options: { idle: { type: "string" }, "dry-run": { type: "boolean", default: false } },
      });
      if (values.idle === undefined) {
        if (values["dry-run"]) throw new Error("--dry-run needs --idle <hours>.");
        return down();
      }
      const hours = positive(values.idle, "--idle");
      if ((await stopIdleLanes({ hours, dryRun: values["dry-run"] })) === 0) {
        console.log(`No running lane was idle for ${hours} hours.`);
      }
      return;
    }
    case "ax":
      return ax(args.includes("--json"));
    case "type":
      return serveSimOnLane("type", args);
    case "tap":
    case "swipe":
      return touch([command, ...args], watch);
    case "shot":
      return console.log(await shot(args[0], watch));
    case "record":
      return console.log(await record(positive(args[0], "seconds"), args[1], watch));
    case "screens":
      return screens(args);
    case "logs": {
      const { values } = parseArgs({
        args,
        options: { grep: { type: "string" }, seconds: { type: "string" } },
      });
      const seconds = values.seconds ? positive(values.seconds, "--seconds") : undefined;
      return logs({ grep: values.grep, seconds });
    }
    case "status":
      return status();
    case "clean": {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          worktree: { type: "string" },
          idle: { type: "string" },
          merged: { type: "boolean", default: false },
          force: { type: "boolean", default: false },
          "dry-run": { type: "boolean", default: false },
        },
      });
      if (values.merged) {
        if (values.worktree || values.idle) {
          throw new Error("Use --merged without --worktree or --idle.");
        }
        const { force, "dry-run": dryRun } = values;
        return cleanMerged({ only: positionals, force, dryRun });
      }
      if (positionals.length > 0 || values.force) {
        throw new Error("Only `clean --merged` takes branch names and --force.");
      }
      if (values.idle !== undefined) {
        if (values.worktree) throw new Error("Use --idle or --worktree, not both.");
        return cleanIdle({ days: positive(values.idle, "--idle"), dryRun: values["dry-run"] });
      }
      const worktree = values.worktree ? resolve(values.worktree) : undefined;
      return clean({ worktree, dryRun: values["dry-run"] });
    }
    case "bench": {
      const { values } = parseArgs({
        args,
        options: { reps: { type: "string", default: "3" }, label: { type: "string", default: "" } },
      });
      return bench({ reps: positive(values.reps, "--reps"), label: values.label });
    }
    case "session-end":
      return sessionEnd();
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return help();
    default:
      console.error(`Unknown command ${command}.\n\n${HELP}`);
      return 1;
  }
}

try {
  process.exitCode = (await main(process.argv.slice(2))) ?? 0;
} catch (error) {
  const step = error instanceof StepError ? `${error.step} failed. ` : "";
  console.error(`${step}${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
