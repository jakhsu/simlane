import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isShared, parseTailnet, remoteToken } from "../src/remote.ts";
import { sleep, waitFor } from "../src/process.ts";
import { acceptsToken } from "../src/serve-sim.ts";

describe("the tailnet", () => {
  const status = (extra: object) =>
    JSON.stringify({ BackendState: "Running", Self: { DNSName: "mac.tail1.ts.net." }, ...extra });

  test("uses HTTPS only when it has certificates for this Mac", () => {
    const certs = status({ CertDomains: ["mac.tail1.ts.net"] });
    expect(parseTailnet(certs, "ts")).toEqual({ cli: "ts", host: "mac.tail1.ts.net", https: true });
    expect(parseTailnet(certs, "ts", false).https).toBe(false);
    expect(parseTailnet(status({ CertDomains: null }), "ts").https).toBe(false);
  });

  test("says so when Tailscale is off", () => {
    expect(() => parseTailnet(status({ BackendState: "Stopped" }), "ts")).toThrow("connected");
  });
});

test("every lane gets the same token, which only this user can read", () => {
  const cache = mkdtempSync(join(tmpdir(), "simlane-"));
  const token = remoteToken(cache);
  expect(token).toMatch(/^[0-9a-f]{48}$/);
  expect(remoteToken(cache)).toBe(token);
  expect(statSync(join(cache, "remote-token")).mode & 0o777).toBe(0o600);
});

test("a process id that another program took over is not a shared lane", () => {
  const remote = { group: process.pid, port: 7300, target: "http://127.0.0.1:3100", url: "", hours: 2 };
  expect(isShared(remote)).toBe(false);
  expect(isShared(undefined)).toBe(false);
});

test("checks the token as a request from another device", async () => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: ({ headers }) =>
      new Response("", {
        status:
          !headers.has("x-forwarded-for") || headers.get("authorization") === "Bearer right"
            ? 200
            : 401,
      }),
  });
  const url = `http://127.0.0.1:${server.port}`;
  expect(await acceptsToken(url, "right")).toBe(true);
  expect(await acceptsToken(url, "wrong")).toBe(false);
  await server.stop(true);
  expect(await acceptsToken(url, "right")).toBe(false);
});

test("stops sharing only after no device was connected for a while", async () => {
  const directory = mkdtempSync(join(tmpdir(), "simlane-"));
  // Stands in for Tailscale: prints where it would send a device, and waits.
  const cli = join(directory, "tailscale");
  writeFileSync(cli, '#!/bin/sh\necho "$2 $3"\nexec sleep 60\n');
  chmodSync(cli, 0o755);
  const page = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    // A live page: the answer goes on until the device leaves.
    fetch: () => new Response(new ReadableStream({ start: (stream) => stream.enqueue("live") })),
  });
  const target = `http://127.0.0.1:${page.port}`;
  const idleMs = 1000;
  const script = join(import.meta.dir, "../src/remote-serve.ts");
  const hours = String(idleMs / 3_600_000);
  const lane = join(directory, "lane");
  const shared = Bun.spawn([process.execPath, script, cli, "https", "7300", target, hours, lane], {
    stdout: "pipe",
  });
  const output = shared.stdout.getReader();
  const first = new TextDecoder().decode((await output.read()).value);
  expect(first).toStartWith("--https=7300 http://127.0.0.1:");
  const device = new AbortController();
  const response = await fetch(first.trim().split(" ")[1]!, { signal: device.signal });
  expect(new TextDecoder().decode((await response.body!.getReader().read()).value)).toBe("live");

  await sleep(idleMs * 2);
  expect(shared.exitCode).toBeNull();
  expect(existsSync(join(lane, "used"))).toBe(true);

  device.abort();
  await waitFor(() => shared.exitCode ?? undefined, 5000, () => "still shared").catch((error) => {
    shared.kill();
    throw error;
  });
  expect(new TextDecoder().decode((await output.read()).value)).toContain("no device was connected");
  await page.stop(true);
}, 15_000);
