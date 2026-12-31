import { spawn } from "node:child_process";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { bootedSimulator, currentLane } from "./lanes.ts";
import { attempt, run, simctl, sleep } from "./process.ts";
import { isCaptured } from "./screens-sheet.ts";

async function target(file: string | undefined, extension: string, watch: boolean) {
  const current = await currentLane();
  const { udid } = bootedSimulator(current, watch);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const path = resolve(file ?? join(current.lane.directory, "captures", `${stamp}.${extension}`));
  mkdirSync(dirname(path), { recursive: true });
  return { udid, path };
}

export async function shot(file?: string, watch = false): Promise<string> {
  const { udid, path } = await target(file, "png", watch);
  if (isCaptured(dirname(path), basename(path))) {
    throw new Error(
      `${path} is from \`simlane screens\`, and its manifest.json would describe the wrong image. Use another name.`,
    );
  }
  simctl("io", udid, "screenshot", path);
  return path;
}

/** Records for `seconds`. */
export async function record(seconds: number, file?: string, watch = false): Promise<string> {
  const { udid, path } = await target(file, "mp4", watch);
  const recorder = spawn(
    "xcrun",
    ["simctl", "io", udid, "recordVideo", "--codec=h264", "--force", path],
    { stdio: "ignore" },
  );
  const exited = new Promise<void>((done) => recorder.once("exit", () => done()));
  await Promise.race([sleep(seconds * 1000), exited]);
  // Any other signal leaves a file without its index, which no player opens.
  recorder.kill("SIGINT");
  await exited;
  holdLastFrame(path, seconds);
  return path;
}

/** simctl writes a frame only when the screen changes, so a still screen gives a 0-second video. */
function holdLastFrame(path: string, seconds: number) {
  const probe = attempt([
    ...["ffprobe", "-v", "error", "-show_entries", "format=duration"],
    ...["-of", "default=nw=1:nk=1", path],
  ]);
  if (probe.missing) return;
  const missing = seconds - Number(probe.stdout.trim());
  if (!(missing > 0.5)) return;
  const padded = `${path}.padded.mp4`;
  try {
    run([
      ...["ffmpeg", "-v", "error", "-y", "-i", path],
      ...["-vf", `tpad=stop_mode=clone:stop_duration=${missing},fps=30`],
      ...["-pix_fmt", "yuv420p", "-movflags", "+faststart", padded],
    ]);
    renameSync(padded, path);
  } finally {
    rmSync(padded, { force: true });
  }
}
