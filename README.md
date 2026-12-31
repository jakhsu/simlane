# simlane

One iOS simulator, Metro and set of dev servers per git worktree, for Expo apps. Made for several
coding agents that work on one Mac at the same time.

```sh
simlane up       # this worktree's own simulator, with the app open on its own Metro
simlane ax       # what is on screen
simlane tap @e4  # tap it, and say whether the screen changed
simlane shot     # screenshot
simlane down     # stop all of it
```

## Why

An app connects to one Metro at a time. When two worktrees share a simulator, the last one to open
the app wins, and the other session looks at the wrong code without knowing it. simlane gives each
worktree a lane, and makes a lane cheap:

- **No rebuild.** It finds an app on any simulator that was built from the same native code, by
  Expo fingerprint, and copies it. It also keeps copies of the latest builds, so deleting every
  simulator does not cost a build.
- **Less memory.** It boots simulators with [simslim](https://github.com/MobAI-App/simslim), which
  turns off daemons that apps do not use.
- **Faster builds.** When a build is needed, all worktrees share one Xcode compilation cache.
- **A limit.** It refuses to boot one simulator too many, and says which worktree holds the others.
- **No forgotten lanes.** `simlane up` first stops other lanes that nobody used for 4 hours. A lane is
  in use when somebody runs a command on it, or when Metro or a server writes a log, as after an
  edit. The simulator keeps its app and data, so `simlane up` there brings it back in a minute
  or two. Tapping by hand in Simulator does not count.
- **Apple Watch.** `simlane up --watch` pairs a Watch with the lane's iPhone and opens the Watch app.
- **Honest taps.** `tap` and `swipe` say whether the screen changed.

## Install

It needs macOS, Xcode, [Bun](https://bun.com) and Node 20 or later. Not published to npm yet:

```sh
bun add -d github:jakhsu/simlane#v0.7.0
bun run simlane doctor  # says what this Mac lacks, and how to fix it
```

Use `bun run simlane`, not `bunx simlane`: when it is not installed, `bunx` would download whatever
package has that name on npm.

For agents, install the skill: `npx skills add jakhsu/simlane`.

## Set up a repository

1. The app needs `expo-dev-client`.
2. `bun run simlane init <app folder>` writes `simlane.config.ts` in the repository root.
3. `bun run simlane up`.

```ts
import { defineConfig } from "simlane";

export default defineConfig({
  name: "myapp",
  app: { root: "apps/mobile", bundleId: "com.example.myapp.dev", schemes: ["exp+myapp"] },
  servers: [
    {
      name: "API",
      port: 8787,
      cwd: "apps/api",
      command: ({ port }) => ["bun", "run", "dev", "--port", String(port)],
      ready: /Ready on http/,
    },
  ],
  metro: { env: ({ servers }) => ({ EXPO_PUBLIC_API_URL: servers.API!.url }) },
  simulator: { slimExcept: ["photos"], permissions: ["location"], location: "25.03,121.56" },
});
```

`openApp` is where an app signs in or loads sample data; end it with `app.open()`. `flags` adds your own switches to `up`.

For an app with a Watch app inside, add `watch: { sources: ["apps/mobile/targets/watch"] }`. Then
`simlane up --watch` opens both, and `tap`, `swipe`, `shot` and `record` take `--watch`. Name every
folder of Watch source: an Expo fingerprint leaves them out, and an old Watch app would look current.
A change there makes `up --watch` build again; a plain `up` does not.

[src/config.ts](src/config.ts) describes every field. [src/index.ts](src/index.ts) lists what your own
scripts can import, such as this checkout's simulator, its Metro and the app's debugger.

These keep a Mac clean. Each takes `--dry-run`:

- After a pull, as a `post-merge` Git hook: `simlane clean --merged`. For each pull request that
  merged, or closed a day ago, it removes the worktree, its lane, its Xcode DerivedData and the
  local branch. It keeps a worktree with uncommitted changes, with commits that are in no pull
  request, that is locked (`git worktree lock`), or that a process or agent uses. An agent can mark
  its worktree by touching `agent-active` in its git dir once an hour. The command then does
  `--idle 7`, and lists week-old worktrees that never had a pull request. It needs `gh`.
- `simlane clean --idle 7` alone deletes simulators that nobody booted for a week. A shut-down
  simulator uses no memory, but about 0.7 GB of disk.
- In a script of your own that removes a worktree: `simlane clean --worktree <path>`. Without a
  path, `clean` deletes every lane whose worktree is gone.
- In Claude Code's `.claude/settings.json`, as a `SessionEnd` hook: `bun run simlane session-end`.

## Measure

`simlane bench` times this lane three times: a new simulator, a run with nothing to do, a cold
boot, one accessibility read, one tap, and memory. It saves the result and compares it with the
last one. Every `up`, and every refusal, also adds a line to `~/Library/Caches/simlane/events.jsonl`.
Nothing leaves the Mac.

## Settings

| Variable | Effect |
| --- | --- |
| `SIMLANE_MAX` | How many other simulators may be booted (default 3) |
| `SIMLANE_IDLE_HOURS` | `simlane up` first stops other lanes that nobody used for this long (default 4; 0 turns it off) |
| `SIMLANE_HOST` | The address the app uses to reach Metro and the servers (default: the LAN address) |
| `SIMLANE_BUILD_CACHE=0` | Build without the compilation cache |
| `SIMLANE_HOME` | Where state, logs and caches live (default `~/Library/Caches/simlane`) |

## Limits

- Expo apps on iOS only.
- With Xcode 27's Device Hub open, touch input breaks. simlane repairs it, but `ax` is then empty
  until the next boot.
- The Watch gives no accessibility tree, so there is no `ax`: tap by points and look at the screenshot.
  Workout mirroring does not work between simulators.
- A build for Sign in with Apple or associated domains opens Device Hub for a moment; simlane ends it.
- Slim simulators have no Siri, Spotlight, iCloud, widgets or universal links.
- The compilation cache turns on Swift explicit modules, which is tested on simulator builds only.

## License

MIT
