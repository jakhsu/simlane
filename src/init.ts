import { existsSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { CONFIG_FILE } from "./config.ts";
import { attempt, run } from "./process.ts";

type ExpoConfig = { slug?: string; scheme?: string | string[]; ios?: { bundleIdentifier?: string } };

export function configSource(name: string, root: string, expo: ExpoConfig): string {
  const schemes = [expo.scheme ?? [], expo.slug ? `exp+${expo.slug}` : []].flat();
  const config = {
    name,
    app: { root, bundleId: expo.ios?.bundleIdentifier ?? "com.example.app", schemes },
  };
  return `import { defineConfig } from "simlane";\n\nexport default defineConfig(${JSON.stringify(config, null, 2)});\n`;
}

/** Writes a first config from the Expo config of the app in `appRoot`. */
export function init(appRoot: string) {
  const top = attempt(["git", "rev-parse", "--show-toplevel"]);
  if (!top.ok) throw new Error("Run this inside a git repository.");
  const checkout = top.stdout.trim();
  const file = join(checkout, CONFIG_FILE);
  if (existsSync(file)) throw new Error(`${file} already exists.`);
  const expo = JSON.parse(
    run(["bunx", "expo", "config", "--json"], {
      cwd: appRoot,
      env: { APP_VARIANT: "development" },
    }),
  ) as ExpoConfig;
  // A linked worktree has its own folder name; the main checkout has the project's.
  const common = run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
  const name = basename(dirname(common)).replace(/[^A-Za-z0-9-]/g, "-");
  writeFileSync(file, configSource(name, relative(checkout, appRoot) || ".", expo));
  console.log(`Wrote ${file}. Check bundleId, then run \`simlane doctor\` and \`simlane up\`.`);
}
