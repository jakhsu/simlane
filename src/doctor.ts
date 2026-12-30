import { arch, platform, totalmem } from "node:os";
import { loadProject, DEFAULTS, findConfig } from "./config.ts";
import { devHost } from "./network.ts";
import { attempt } from "./process.ts";
import { serveSimBinary } from "./serve-sim.ts";
import { listRuntimes, pickRuntime } from "./simulators.ts";

/** The simslim version this release was tested with. It is young and changes fast. */
const SIMSLIM = "0.19.0";

type Result = { level: "ok" | "warn" | "fail"; text: string; fix?: string };

const ok = (text: string): Result => ({ level: "ok", text });
const warn = (text: string, fix?: string): Result => ({ level: "warn", text, fix });
const fail = (text: string, fix?: string): Result => ({ level: "fail", text, fix });

function tool(argv: string[], label: string, fix: string, level: "warn" | "fail" = "fail"): Result {
  const result = attempt(argv);
  if (result.ok) return ok(`${label} ${result.output.split("\n")[0]}`);
  return { level, text: `${label} is missing`, fix };
}

/** Says what this Mac lacks, and how to fix each item. Changes nothing. */
export async function doctor(): Promise<number> {
  const results: Result[] = [];
  if (platform() !== "darwin") {
    console.log("✗ simlane needs macOS: Apple's simulators run nowhere else.");
    return 1;
  }
  results.push(ok(`macOS on ${arch()}, ${Math.round(totalmem() / 1024 ** 3)} GB memory`));
  results.push(
    tool(["xcodebuild", "-version"], "Xcode:", "Install Xcode, then `sudo xcode-select -s /Applications/Xcode.app`."),
  );

  let minIos: number = DEFAULTS.minIos;
  let deviceType: string = DEFAULTS.deviceType;
  if (findConfig(process.cwd())) {
    try {
      const { config } = await loadProject();
      minIos = config.simulator?.minIos ?? minIos;
      deviceType = config.simulator?.deviceType ?? deviceType;
      results.push(ok(`config for ${config.name}`));
    } catch (error) {
      results.push(fail(error instanceof Error ? error.message : String(error)));
    }
  } else {
    results.push(warn("no simlane.config.ts here", "Run `simlane init` in the repository root."));
  }

  try {
    const runtime = pickRuntime(listRuntimes(), deviceType, minIos);
    results.push(
      runtime
        ? ok(`iOS ${runtime.version} runtime`)
        : fail(`no iOS ${minIos}+ runtime for ${deviceType.split(".").at(-1)}`, "Run `xcodebuild -downloadPlatform iOS`."),
    );
  } catch {
    results.push(fail("simctl does not answer", "Open Xcode once and accept its license."));
  }

  results.push(
    tool(["node", "--version"], "Node:", "Install Node 20 or later; serve-sim runs on it."),
    tool(["git", "--version"], "Git:", "Run `xcode-select --install`."),
    tool(["pod", "--version"], "CocoaPods:", "Run `brew install cocoapods`. Only builds need it.", "warn"),
    tool(["ffmpeg", "-version"], "ffmpeg:", "Run `brew install ffmpeg`. Only recordings of a still screen need it.", "warn"),
  );
  try {
    serveSimBinary();
    results.push(ok("serve-sim, pinned by simlane"));
  } catch (error) {
    results.push(fail(error instanceof Error ? error.message : String(error)));
  }

  const simslim = attempt(["simslim", "--version"]);
  const version = /\d+\.\d+\.\d+/.exec(simslim.output)?.[0];
  results.push(
    !simslim.ok
      ? warn("simslim is missing: each simulator uses about 4 GB instead of 1 to 2", "Run `brew install mobai-app/tap/simslim`.")
      : version === SIMSLIM
        ? ok(`simslim ${version}`)
        : warn(`simslim ${version}; simlane was tested with ${SIMSLIM}`),
  );

  try {
    results.push(ok(`LAN address ${devHost()}`));
  } catch (error) {
    results.push(fail(error instanceof Error ? error.message : String(error)));
  }
  if (attempt(["pgrep", "-x", "DeviceHub"]).ok) {
    results.push(warn("Device Hub is open and takes over taps", "Close it when no other session uses a simulator: closing it shuts all of them down."));
  }
  const swap = /used = ([\d.]+)M/.exec(attempt(["sysctl", "vm.swapusage"]).stdout)?.[1];
  if (Number(swap) > 8 * 1024) {
    results.push(warn(`${(Number(swap) / 1024).toFixed(0)} GB of swap in use`, "Find what holds the memory before you trust a benchmark: `top -o mem`."));
  }

  const mark = { ok: "✓", warn: "!", fail: "✗" };
  for (const { level, text, fix } of results) {
    console.log(`${mark[level]} ${text}${fix ? `\n    ${fix}` : ""}`);
  }
  return results.some(({ level }) => level === "fail") ? 1 : 0;
}
