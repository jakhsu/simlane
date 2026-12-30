import { attempt, say, simctl, trySimctl, waitFor } from "./process.ts";

const FLAG = "com.apple.coredevice.dtuhidd.active";

export function isInputTaken(notifyutilOutput: string): boolean {
  return notifyutilOutput.trim() === `${FLAG} 1`;
}

/**
 * `expo run:ios` on a simulator opens Device Hub, which then takes over input. When it was not
 * open before `work`, this ends it again. Only SIGKILL leaves the simulators running: a normal quit
 * shuts down every one, other sessions' too.
 */
export async function withoutDeviceHub<T>(work: () => T): Promise<T> {
  const open = () => /^\d+/.exec(attempt(["pgrep", "-x", "DeviceHub"]).stdout)?.[0];
  if (open()) return work();
  try {
    return work();
  } finally {
    const pid = open();
    if (pid) {
      process.kill(Number(pid), "SIGKILL");
      say("Build", "closed the Device Hub window that the build opened");
    }
  }
}

/**
 * Xcode 27's Device Hub takes over touch and keyboard input of every booted simulator, and
 * `serve-sim tap` then fails. Quitting Device Hub shuts down every simulator, other sessions'
 * too, so this repairs only one, the way `serve-sim repair-input` does. That restarts SpringBoard
 * and closes the app. After it, the accessibility snapshot is empty until the next boot.
 */
export async function restoreInput(udid: string, bundleId: string): Promise<boolean> {
  if (!isInputTaken(simctl("spawn", udid, "notifyutil", "-g", FLAG))) return false;
  const springBoard = () => {
    const { stdout } = attempt([
      ...["xcrun", "simctl", "spawn", udid],
      ...["launchctl", "print", "user/foreground/com.apple.SpringBoard"],
    ]);
    return stdout.includes("\tstate = running") ? /\tpid = (\d+)/.exec(stdout)?.[1] : undefined;
  };
  const before = springBoard();
  // The new backboardd reads the flag when it starts, so clear it first.
  simctl("spawn", udid, "notifyutil", "-s", FLAG, "0");
  simctl("spawn", udid, "launchctl", "kickstart", "-k", "system/com.apple.backboardd");
  await waitFor(
    () => {
      const pid = springBoard();
      // simctl keeps talking to the old SpringBoard for a few seconds; terminate then exits 64.
      const ready = pid && pid !== before && trySimctl("terminate", udid, bundleId).status !== 64;
      return ready ? true : undefined;
    },
    60_000,
    () => "SpringBoard did not come back within 60 seconds after the input repair.",
  );
  say(
    "Simulator",
    "Device Hub had taken over touch input; restarted SpringBoard to get it back. The " +
      "accessibility tree stays empty until the simulator boots with Device Hub closed, " +
      "so tap by coordinates from a screenshot.",
  );
  return true;
}
