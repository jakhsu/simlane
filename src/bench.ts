import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { cpus, loadavg, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { currentLane } from "./lanes.ts";
import { attempt, trySimctl } from "./process.ts";
import { serveSim } from "./serve-sim.ts";
import { CACHE } from "./session.ts";
import { measure } from "./status.ts";
import { deleteSimulator, listSimulators } from "./simulators.ts";

export type Samples = Record<string, number[]>;
type Run = { at: string; label: string; machine: string; versions: string; samples: Samples };

export function median(values: readonly number[]): number {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const show = (value: number) => (value < 10 ? value.toFixed(2) : value.toFixed(1));

/** One line per measure: median, range, and the change from the run before it. */
export function report(now: Samples, before?: Samples): string[] {
  return Object.entries(now).map(([name, values]) => {
    const middle = median(values);
    const old = before?.[name]?.length ? median(before[name]) : undefined;
    const change = old ? `  ${show(old)} before, ${Math.round((middle / old - 1) * 100)}%` : "";
    const range = `${show(Math.min(...values))}–${show(Math.max(...values))}`;
    return `${name.padEnd(12)} ${show(middle).padStart(7)}  (${range}, n=${values.length})${change}`;
  });
}

/**
 * Times this checkout's lane: `new` (no simulator yet), `warm` (nothing to do), `cold` (after
 * `simlane down`), one accessibility read, one tap, and memory. It deletes only its own simulator.
 */
export async function bench(options: { reps: number; label: string }) {
  const { lane, project } = await currentLane();
  const file = join(CACHE, "bench", `${project.config.name}.jsonl`);
  const samples: Samples = {};
  const add = (name: string, value: number) => (samples[name] ??= []).push(value);
  const cli = (command: string) => {
    const started = performance.now();
    const result = spawnSync(process.execPath, [join(import.meta.dir, "cli.ts"), command], {
      cwd: project.checkout,
      encoding: "utf8",
    });
    if (result.status !== 0) throw new Error(`simlane ${command} failed.\n${result.stdout}${result.stderr}`);
    return (performance.now() - started) / 1000;
  };
  const own = () => listSimulators().find(({ name }) => name === lane.simulator);
  const timed = (name: string, argv: string[]) => {
    const started = performance.now();
    const { ok, output } = serveSim(argv);
    if (!ok) throw new Error(output);
    add(name, (performance.now() - started) / 1000);
  };

  for (let rep = 1; rep <= options.reps; rep += 1) {
    console.log(`Round ${rep} of ${options.reps}, load ${loadavg()[0]!.toFixed(1)}`);
    cli("down");
    const old = own();
    if (old) deleteSimulator(old.udid);
    add("new s", cli("up"));
    add("warm s", cli("up"));
    const { udid } = own()!;
    for (let index = 0; index < 5; index += 1) {
      timed("ax s", ["ax", "--refs", "-d", udid]);
      // The top centre of the status bar: a tap there changes nothing in most apps.
      timed("tap s", ["tap", "0.5", "0.01", "-d", udid]);
    }
    const memory = measure(udid);
    if (memory) {
      add("memory GB", memory.gigabytes);
      add("processes", memory.processes);
    }
    cli("down");
    add("cold s", cli("up"));
  }
  cli("down");
  trySimctl("shutdown", own()?.udid ?? "");

  const history = existsSync(file)
    ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Run)
    : [];
  const line = (argv: string[]) => attempt(argv).output.split("\n")[0] ?? "";
  const entry: Run = {
    at: new Date().toISOString(),
    label: options.label,
    machine: `${cpus()[0]?.model}, ${cpus().length} cores, ${Math.round(totalmem() / 1024 ** 3)} GB`,
    versions: [line(["xcodebuild", "-version"]), line(["simslim", "--version"])].join(", "),
    samples,
  };
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
  console.log(`\n${entry.machine}; ${entry.versions}`);
  console.log(report(samples, history.at(-1)?.samples).join("\n"));
  console.log(`Saved to ${file}`);
}
