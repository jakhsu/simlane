import { describe, expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isShared, parseTailnet, remoteToken } from "../src/remote.ts";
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
  const remote = { group: process.pid, port: 7300, target: "http://127.0.0.1:3100", url: "" };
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
