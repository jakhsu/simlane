/**
 * Reads the screen with `reader/reader.m`, a small program inside the simulator. It is compiled on
 * this Mac on first use, and starts again by itself when it is gone.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { run, sleep } from "./process.ts";
import { CACHE } from "./session.ts";
import type { AxNode, Snapshot } from "./touch.ts";

const SOURCES = join(import.meta.dir, "reader");
/** It ends with its simulator, so this only matters after an update of simlane. */
const IDLE_SECONDS = 2 * 60 * 60;
const START_MS = 5000;
/** More than the 4 seconds after which the reader gives up. */
const ANSWER_MS = 6000;

type RawNode = {
  class?: string;
  type?: number;
  label?: string;
  value?: string | number;
  placeholder?: string;
  id?: string;
  traits?: string;
  frame: [number, number, number, number];
  point: [number, number];
  /** Something covers it. Only a verified read knows. */
  covered?: boolean;
};
export type RawScreen = { screen: Snapshot["screen"]; nodes: RawNode[] };
export type Reading = {
  /** Every element, also a covered one: enough to see whether the screen still moves. */
  all: Snapshot;
  /** What a tap can reach, when the read was verified. */
  reachable: Snapshot;
};

/** XCUIElement.ElementType, with the names that serve-sim uses where it has one. */
const ROLES: Readonly<Record<number, string>> = {
  9: "button",
  20: "key",
  33: "slider",
  38: "picker",
  39: "picker wheel",
  40: "switch",
  41: "switch",
  42: "link",
  43: "image",
  45: "search field",
  48: "text",
  49: "text field",
  50: "secure text field",
  52: "text view",
  75: "cell",
};

const bit = (position: number) => 1n << BigInt(position);
const TRAITS = {
  button: bit(0),
  link: bit(1),
  image: bit(2),
  selected: bit(3),
  disabled: bit(8),
  adjustable: bit(12),
  heading: bit(16),
  tab: bit(28),
};

function roleOf(type: number | undefined, has: (trait: bigint) => boolean): string {
  if (has(TRAITS.tab)) return "tab";
  if (has(TRAITS.heading)) return "heading";
  const named = type === undefined ? undefined : ROLES[type];
  if (named) return named;
  for (const role of ["button", "link", "image", "adjustable"] as const) {
    if (has(TRAITS[role])) return role;
  }
  return "element";
}

function toNode(raw: RawNode, screen: Snapshot["screen"]): AxNode | undefined {
  const [x, y, w, h] = raw.frame;
  const traits = BigInt(raw.traits ?? "0");
  const has = (trait: bigint) => (traits & trait) !== 0n;
  const role = roleOf(raw.type, has);
  const label = raw.label?.trim() || raw.placeholder?.trim() || undefined;
  const value = raw.value === undefined ? undefined : String(raw.value);
  // The dimmed area behind a sheet: a nameless button as large as the screen.
  if (!label && !raw.id && !value && w >= screen.width && h >= screen.height) return undefined;
  const states = [has(TRAITS.selected) && "selected", has(TRAITS.disabled) && "disabled"];
  const state = states.filter(Boolean).join(" ");
  return {
    ref: "",
    role,
    ...(label && { label }),
    ...(raw.id && { id: raw.id }),
    ...(value && { value }),
    ...(state && { state }),
    frame: { x, y, w, h },
    point: raw.point,
  };
}

export function toReading({ screen, nodes }: RawScreen): Reading {
  const all: AxNode[] = [];
  const reachable: AxNode[] = [];
  for (const raw of nodes) {
    const node = toNode(raw, screen);
    if (!node) continue;
    all.push(node);
    if (!raw.covered) reachable.push(node);
  }
  return { all: { screen, nodes: all }, reachable: { screen, nodes: reachable } };
}

let sourceHash: string | undefined;
/** In the name of the program and its socket, so an updated simlane never talks to an old one. */
function version(): string {
  if (sourceHash) return sourceHash;
  const hash = createHash("sha256");
  for (const name of readdirSync(SOURCES).sort()) hash.update(readFileSync(join(SOURCES, name)));
  return (sourceHash = hash.digest("hex").slice(0, 8));
}

function program(): string {
  const directory = join(CACHE, "reader");
  const file = join(directory, `reader-${version()}`);
  if (existsSync(file)) return file;
  mkdirSync(directory, { recursive: true });
  const building = `${file}.${process.pid}`;
  const sources = readdirSync(SOURCES).filter((name) => name.endsWith(".m"));
  run([
    ...["xcrun", "--sdk", "iphonesimulator", "clang"],
    ...["-arch", process.arch === "arm64" ? "arm64" : "x86_64", "-mios-simulator-version-min=15.0"],
    ...["-fobjc-arc", "-O1", "-framework", "Foundation", "-framework", "CoreGraphics"],
    ...sources.map((name) => join(SOURCES, name)),
    ...["-o", building],
  ]);
  renameSync(building, file);
  return file;
}

/** Short, because a Unix socket's path holds 103 bytes at most. */
const socketOf = (udid: string) => join(CACHE, "reader", `${udid.slice(0, 13)}-${version()}.sock`);

function ask(path: string, verify: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = createConnection({ path });
    socket.setTimeout(ANSWER_MS, () => socket.destroy(new Error("The reader did not answer.")));
    socket.on("connect", () => socket.write(verify ? "v" : "t"));
    socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    socket.on("error", reject);
    socket.on("close", () => resolve(Buffer.concat(chunks).toString()));
  });
}

const notRunning = (error: unknown) =>
  ["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "");

const answers = (path: string) => ask(path, false).then(Boolean, () => false);

/** Starts the reader inside the booted simulator `udid`. It outlives this command. */
export async function startReader(udid: string) {
  const path = socketOf(udid);
  if (existsSync(path) && (await answers(path))) return;
  const child = Bun.spawn(["xcrun", "simctl", "spawn", udid, program(), path, String(IDLE_SECONDS)], {
    stdio: ["ignore", "ignore", "ignore"],
    detached: true,
  });
  child.unref();
  const deadline = Date.now() + START_MS;
  while (!existsSync(path) || !(await answers(path))) {
    if (Date.now() > deadline || child.exitCode) throw new Error("The reader did not start.");
    await sleep(50);
  }
}

/** One read of the simulator `udid`. Throws when serve-sim has to read this screen instead. */
export async function readWithReader(udid: string, verify: boolean): Promise<Reading> {
  const path = socketOf(udid);
  const text = await ask(path, verify).catch(async (error: unknown) => {
    if (!notRunning(error)) throw error;
    await startReader(udid);
    return ask(path, verify);
  });
  if (!text) throw new Error("The reader ended while it read the screen.");
  const reply = JSON.parse(text) as RawScreen | { error: string };
  if ("error" in reply) throw new Error(reply.error);
  return toReading(reply);
}
