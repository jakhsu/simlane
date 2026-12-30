/**
 * The app's console output, `console.log` included. Metro's log drops it, because React Native no
 * longer forwards it, so this reads the app's debugger as React Native DevTools does.
 */
import { currentLane, debuggerTargets } from "./lanes.ts";
import { sleep } from "./process.ts";

type RemoteObject = {
  type: string;
  subtype?: string;
  value?: unknown;
  description?: string;
  preview?: { overflow?: boolean; properties?: { name: string; value?: string; type: string }[] };
};
export type ConsoleEvent = { type: string; args: RemoteObject[]; timestamp: number };

const ANSI = /\u001b\[[0-9;]*m/g;

function show(arg: RemoteObject): string {
  if (arg.type === "string") return String(arg.value);
  if (arg.type === "undefined") return "undefined";
  if ("value" in arg) return JSON.stringify(arg.value);
  const properties = arg.preview?.properties;
  if (!properties) return arg.description ?? arg.type;
  const array = arg.subtype === "array";
  const shown = properties.map((p) => {
    const value = p.type === "string" ? JSON.stringify(p.value) : String(p.value);
    return array ? value : `${p.name}: ${value}`;
  });
  if (arg.preview?.overflow) shown.push("…");
  return array ? `[${shown.join(", ")}]` : `{${shown.join(", ")}}`;
}

export function formatConsoleEvent(event: ConsoleEvent): string {
  const time = new Date(event.timestamp).toTimeString().slice(0, 8);
  const text = event.args.map(show).join(" ").replace(ANSI, "");
  return `${time} ${event.type.padEnd(7)} ${text}`;
}

async function openDebugger(): Promise<WebSocket> {
  const { state } = await currentLane();
  if (!state.metro) throw new Error("This checkout has no Metro. Run `simlane up`.");
  const targets = await debuggerTargets(state.metro.port).catch(() => {
    throw new Error(`Metro does not answer on port ${state.metro!.port}. Run \`simlane up\`.`);
  });
  const target = targets.at(-1);
  if (!target) throw new Error("The app is not connected to Metro. Run `simlane up`.");
  // Metro accepts the socket only from its own origin.
  const origin = `http://${state.host}:${state.metro.port}`;
  return new WebSocket(target.webSocketDebuggerUrl, { headers: { Origin: origin } } as never);
}

/** Streams until the socket closes. Returns the timestamp of the last event it saw. */
function stream(socket: WebSocket, after: number, print: (event: ConsoleEvent) => void) {
  let last = after;
  return new Promise<number>((done) => {
    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({ id: 1, method: "Runtime.enable" }));
    });
    socket.addEventListener("message", (message) => {
      const data = JSON.parse(String(message.data)) as { method?: string; params?: ConsoleEvent };
      if (data.method !== "Runtime.consoleAPICalled" || !data.params) return;
      // Each new connection gets the app's earlier output again.
      if (data.params.timestamp <= last) return;
      last = data.params.timestamp;
      print(data.params);
    });
    socket.addEventListener("close", () => done(last));
    socket.addEventListener("error", () => done(last));
  });
}

/** Runs until Ctrl-C, or for `seconds`. Reconnects after the app reloads. */
export async function logs(options: { grep?: string; seconds?: number }) {
  if (options.seconds !== undefined) setTimeout(() => process.exit(0), options.seconds * 1000);
  let last = 0;
  let waiting = false;
  for (;;) {
    try {
      last = await stream(await openDebugger(), last, (event) => {
        const line = formatConsoleEvent(event);
        if (!options.grep || line.includes(options.grep)) console.log(line);
      });
      waiting = false;
    } catch (error) {
      if (!waiting) console.error(error instanceof Error ? error.message : String(error));
      waiting = true;
    }
    await sleep(2000);
  }
}
