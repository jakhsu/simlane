import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isShared, parseTailnet, remotePort, remoteToken } from "../src/remote.ts";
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
  const remote = { group: process.pid, port: 7300, target: "http://127.0.0.1:3100", helper: 1, url: "", hours: 2 };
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

test("each simulator keeps a port of its own", () => {
  const free = () => false;
  const port = remotePort("App one-1", new Set(), free);
  expect(port).toBeGreaterThanOrEqual(20_000);
  expect(port).toBeLessThan(30_000);
  expect(remotePort("App one-1", new Set(), free)).toBe(port);
  expect(remotePort("App one-1 Watch", new Set(), free)).not.toBe(port);
  // Another lane's port, even while that lane is stopped, or one that a program holds.
  const next = remotePort("App one-1", new Set([port]), free);
  expect(next).not.toBe(port);
  expect(remotePort("App one-1", new Set(), (candidate) => candidate === port)).toBe(next);
});

describe("a shared simulator", () => {
  /** Shares a live page, with a script for Tailscale and a sleeping process for serve-sim. */
  async function shareStub(idleMs: number) {
    const directory = mkdtempSync(join(tmpdir(), "simlane-"));
    const cli = join(directory, "tailscale");
    // Prints where Tailscale would send a device, and waits.
    writeFileSync(cli, '#!/bin/sh\necho "$2 $3"\nexec sleep 60\n');
    chmodSync(cli, 0o755);
    const page = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      // The answer goes on until the device leaves.
      fetch: () => new Response(new ReadableStream({ start: (stream) => stream.enqueue("live") })),
    });
    const helper = Bun.spawn(["sleep", "60"]);
    const lane = join(directory, "lane");
    const shared = Bun.spawn(
      [
        ...[process.execPath, join(import.meta.dir, "../src/remote-serve.ts")],
        ...[cli, "https", "20000", `http://127.0.0.1:${page.port}`, String(helper.pid)],
        ...[String(idleMs / 3_600_000), lane],
      ],
      { stdout: "pipe" },
    );
    const output = shared.stdout.getReader();
    const read = async () => new TextDecoder().decode((await output.read()).value);
    const first = await read();
    expect(first).toStartWith("--https=20000 http://127.0.0.1:");
    const device = new AbortController();
    const response = await fetch(first.trim().split(" ")[1]!, { signal: device.signal });
    const body = response.body!.getReader();
    expect(new TextDecoder().decode((await body.read()).value)).toBe("live");
    return {
      ...{ body, device, helper, lane, read, shared },
      ended: () => waitFor(() => shared.exitCode ?? undefined, 5000, () => "still shared"),
      async [Symbol.asyncDispose]() {
        shared.kill();
        helper.kill();
        await page.stop(true);
      },
    };
  }

  test("is shared until no device was connected for a while", async () => {
    await using stub = await shareStub(1000);
    await sleep(2000);
    expect(stub.shared.exitCode).toBeNull();
    expect(existsSync(join(stub.lane, "used"))).toBe(true);
    stub.device.abort();
    await stub.ended();
    expect(await stub.read()).toContain("no device was connected");
  }, 15_000);

  test("is shared no more once it shuts down, also with a device connected", async () => {
    await using stub = await shareStub(0);
    stub.helper.kill();
    await stub.ended();
    expect(await stub.read()).toContain("no longer running");
    const rest = await stub.body.read().catch(() => ({ done: true }));
    expect(rest.done).toBe(true);
  }, 15_000);
});
