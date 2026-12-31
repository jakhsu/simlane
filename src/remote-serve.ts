/**
 * Runs `tailscale serve` for one simulator until that simulator shuts down. It also stops the lane
 * once nobody used it for some hours, because no other `simlane up` may come to do that. A process
 * of its own, because the agent that shared the simulator can be gone by then.
 *
 * `bun remote-serve.ts <tailscale> <http|https> <port> <target> <helper> <hours> <lane directory>`
 */
import { spawn } from "node:child_process";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { hoursSince, lastUsed, markUsed } from "./session.ts";

const [cli, scheme, port, target, helper, hours, directory] = process.argv.slice(2) as [
  ...[string, string, string, string, string, string, string],
];
const { hostname, port: targetPort } = new URL(target);
const idleMs = Number(hours) * 60 * 60 * 1000;

const devices = new Set<Socket>();

// Tailscale does not say who is connected, so its connections to serve-sim pass through here. They
// carry its forwarding headers, by which serve-sim knows to ask for the token.
const relay = createServer((device) => {
  const page = connect(Number(targetPort), hostname);
  devices.add(device);
  for (const [from, to] of [[device, page], [page, device]] as const) {
    from.setNoDelay(true);
    from.on("error", () => to.destroy());
    from.on("close", () => to.destroy());
    from.pipe(to);
  }
  device.on("close", () => devices.delete(device));
});

relay.listen(0, "127.0.0.1", () => {
  const { port: relayPort } = relay.address() as AddressInfo;
  // `-s` keeps the Mac awake only while it has mains power.
  spawn("caffeinate", ["-s", "-w", String(process.pid)], { stdio: "ignore" });
  const serve = spawn(cli, ["serve", `--${scheme}=${port}`, `http://127.0.0.1:${relayPort}`], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  serve.once("error", (error) => {
    console.error(String(error));
    process.exit(1);
  });
  serve.once("exit", (code) => process.exit(code ?? 1));

  let stopping = false;
  const check = () => {
    // A connected device is use, like a command on the lane.
    if (devices.size > 0) return markUsed(directory);
    const used = lastUsed(directory);
    if (stopping || idleMs === 0 || !used || hoursSince(used) < Number(hours)) return;
    stopping = true;
    console.log(`Stopping the lane: nobody used it for ${hours} hours.`);
    // Detached, because it ends this process too.
    spawn(process.execPath, [join(import.meta.dir, "cli.ts"), "down", "--idle", hours], {
      cwd: "/",
      detached: true,
      stdio: ["ignore", "inherit", "inherit"],
    }).once("exit", () => {
      stopping = false;
    });
  };
  setInterval(check, idleMs > 0 ? Math.min(60_000, idleMs / 4) : 60_000);

  // The simulator's serve-sim ends a few seconds after it, however it was shut down. Then the link
  // must end too: another simulator's serve-sim can get the same port.
  setInterval(() => {
    try {
      process.kill(Number(helper), 0);
    } catch {
      console.log("Stopped: the simulator is no longer running.");
      serve.kill("SIGTERM");
      for (const device of devices) device.destroy();
      relay.close();
    }
  }, 1000);
});
