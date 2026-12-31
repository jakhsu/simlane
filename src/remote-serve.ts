/**
 * Runs `tailscale serve` for one simulator until that simulator shuts down, or no device was
 * connected for some hours. A process of its own, because the agent that shared the simulator can
 * be gone by then.
 *
 * `bun remote-serve.ts <tailscale> <http|https> <port> <target> <helper> <hours> <lane directory>`
 */
import { spawn } from "node:child_process";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { markUsed } from "./session.ts";

const [cli, scheme, port, target, helper, hours, directory] = process.argv.slice(2) as [
  ...[string, string, string, string, string, string, string],
];
const { hostname, port: targetPort } = new URL(target);
const idleMs = Number(hours) * 60 * 60 * 1000;

const devices = new Set<Socket>();
let lastConnected = Date.now();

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
  device.on("close", () => {
    devices.delete(device);
    lastConnected = Date.now();
  });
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

  const check = () => {
    if (devices.size > 0) {
      lastConnected = Date.now();
      // Else another lane's `up` could stop this one while somebody uses it on a phone.
      markUsed(directory);
    } else if (idleMs > 0 && Date.now() - lastConnected >= idleMs) {
      console.log(`Stopped: no device was connected for ${hours} hours.`);
      serve.kill("SIGTERM");
    }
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
