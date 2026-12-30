import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

/** The Mac's LAN address, so a phone can use the same servers. Never a VPN or loopback. */
export function devHost(
  override = process.env.SIMLANE_HOST,
  interfaces: Record<string, NetworkInterfaceInfo[] | undefined> = networkInterfaces(),
): string {
  if (override?.trim()) return override.trim();
  const candidates = Object.entries(interfaces)
    .filter(([name]) => /^en\d+$/.test(name))
    .flatMap(([name, addresses]) =>
      (addresses ?? [])
        .filter((a) => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254."))
        .map(({ address }) => ({ name, address })),
    );
  const builtIn = candidates.find((entry) => entry.name === "en0");
  if (builtIn) return builtIn.address;
  if (candidates.length === 1) return candidates[0]!.address;
  throw new Error("Could not choose a LAN address. Connect to a network, or set SIMLANE_HOST.");
}
