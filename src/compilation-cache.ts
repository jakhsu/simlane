import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { arch } from "node:os";
import { join } from "node:path";
import type { Env, Project } from "./config.ts";
import { claimDirectory, type DirectoryLock } from "./directory-lock.ts";
import { run, say } from "./process.ts";
import { CACHE } from "./session.ts";

/**
 * Xcode's own limit (COMPILATION_CACHE_LIMIT_SIZE) reads as 0 from an xcconfig file in Xcode
 * 27.2, and `expo run` takes no build settings, so the cache starts over at this size.
 */
const LIMIT_KB = 10 * 1024 * 1024;

/**
 * Makes a simulator build use a compilation cache shared by every checkout. Xcode's cache keys
 * include source paths, so the checkout and its build folders are mapped to fixed names.
 *
 * Swift is cached only with explicit modules, which React Native turns off for its prebuilt core.
 * Turning them back on is tested on the simulator only.
 */
export function xcconfig(checkout: string, cas: string): string {
  const mappings = `"${checkout}=/^repo" "$(OBJROOT)=/^obj" "$(SYMROOT)=/^sym"`;
  return [
    "COMPILATION_CACHE_ENABLE_CACHING = YES",
    `COMPILATION_CACHE_CAS_PATH = ${cas}`,
    "CLANG_ENABLE_PREFIX_MAPPING = YES",
    `CLANG_OTHER_PREFIX_MAPPINGS = ${mappings}`,
    "SWIFT_ENABLE_PREFIX_MAPPING = YES",
    `SWIFT_OTHER_PREFIX_MAPPINGS = ${mappings}`,
    "SWIFT_ENABLE_EXPLICIT_MODULES = YES",
    // A build for no simulator in particular would build both architectures.
    `EXCLUDED_ARCHS = ${arch() === "arm64" ? "x86_64" : "arm64"}`,
    "",
  ].join("\n");
}

/** Returns undefined, and the build runs uncached, when it is off or the folder is busy. */
export function openCompilationCache(
  project: Project,
): { env: Env; release: () => void } | undefined {
  if (process.env.SIMLANE_BUILD_CACHE === "0") return undefined;
  const directory = join(CACHE, "compilation", project.config.name);
  const name = createHash("sha256").update(project.checkout).digest("hex").slice(0, 16);
  const cas = join(directory, "cas");
  const builds = join(directory, "builds");

  // Held while this build registers, so no other build starts while the cache is being deleted.
  const opening = claimDirectory(directory);
  if (!opening) return undefined;
  let build: DirectoryLock | undefined;
  try {
    build = claimDirectory(join(builds, name));
    if (!build) return undefined;
    const inUse = readdirSync(builds)
      .filter((entry) => entry !== name)
      .some((entry) => {
        const other = claimDirectory(join(builds, entry));
        other?.release();
        return other === undefined;
      });
    const sizeKb = existsSync(cas) ? Number.parseInt(run(["du", "-sk", cas]), 10) : 0;
    if (sizeKb > LIMIT_KB && !inUse) {
      say("Build", "the compilation cache passed 10 GB; starting it over");
      rmSync(cas, { recursive: true, force: true });
    }
  } finally {
    opening.release();
  }

  // One file per checkout, as the mapping names it and checkouts build at the same time.
  const file = join(directory, "xcconfig", `${name}.xcconfig`);
  mkdirSync(join(directory, "xcconfig"), { recursive: true });
  writeFileSync(file, xcconfig(project.checkout, cas));
  say("Build", `compilation cache in ${directory}; SIMLANE_BUILD_CACHE=0 turns it off`);
  return { env: { XCODE_XCCONFIG_FILE: file }, release: build.release };
}
