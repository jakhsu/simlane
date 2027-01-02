# simlane

One iOS simulator, Metro and set of dev servers per git worktree, for Expo apps. Made for several
coding agents that work on one Mac at the same time.

```sh
simlane up       # this worktree's own simulator, with the app open on its own Metro
simlane ax       # what is on screen
simlane tap @e4  # tap it, and say whether the screen changed
simlane shot     # screenshot
simlane screens  # an image of every screen in every language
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
- **A limit.** It never boots one simulator too many. When every place is taken, `simlane up` stops
  the lane that was idle for longest, if that is 30 minutes or more and no phone link is open to it.
  With no such lane it waits up to 10 minutes for a place, then says which worktrees hold them.
- **One start at a time.** Booting, installing and bundling take most of the CPU for a minute, so
  lanes that start together take turns. None waits more than 3 minutes for its turn.
- **No forgotten lanes.** `simlane up` first stops other lanes that nobody used for an hour. A lane is
  in use when somebody runs a command on it, or when Metro or a server writes a log, as after an
  edit. The simulator keeps its app and data, so `simlane up` there brings it back in a minute
  or two. Tapping by hand in Simulator does not count. This includes a worktree's simulator that
  something else booted, such as `simctl boot`.
- **Apple Watch.** `simlane up --watch` pairs a Watch with the lane's iPhone and opens the Watch app.
- **On your phone.** `simlane up --remote` shows the simulator live on your phone, and takes touch.
- **Honest taps.** `tap` and `swipe` wait for the screen to rest, say whether it changed, and list
  what is new with the refs and points for the next tap. A looping animation does not slow them down.
- **Fast reads.** A small program inside the simulator reads the whole screen at once: `ax` takes about
  0.1 seconds and `tap` 0.7. `up` compiles it with your Xcode. It uses private Apple functions, adapted
  from [agent-device](https://github.com/callstack/agent-device). When it cannot read a screen, such as
  a web page, [serve-sim](https://www.npmjs.com/package/serve-sim) does, in about a second.

## Install

It needs macOS, Xcode, [Bun](https://bun.com) and Node 20 or later. Not published to npm yet:

```sh
bun add -d github:jakhsu/simlane#v0.13.0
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

## On your phone

`simlane up --remote` prints a link that opens the lane's simulator on your phone, wherever you are:
you see the app live, and tap and swipe it. It needs [Tailscale](https://tailscale.com) on the Mac
and on the phone.

- Only devices that your tailnet lets reach this Mac can open it, and only with the token in the
  link. Nothing is on the public internet. Who has the link can use the simulator, so do not post it.
- Treat the link as access to a part of this Mac, not only to the app. The simulator shares the Mac's
  network, so its Safari can open your `localhost` servers, and an app in it runs as your user. Sign in
  with test accounts only. When you lose a phone, remove it from the tailnet.
- One token serves all lanes of this Mac, in `~/Library/Caches/simlane/remote-token`. For a new one,
  delete that file and run `simlane up --remote` again in each shared lane.
- Each lane has its own link, the same one each time. It ends with the simulator, however that shuts
  down, and does not open another lane's simulator later. `simlane status` prints it again.
- A shared lane that nobody used for an hour stops itself, link and all, so nothing stays open when
  you forget it. A connected phone counts as use. `simlane up --remote` brings back the same link.
- With mains power, the Mac stays awake while a lane is shared. On battery, or with the lid closed and
  no display, it can still sleep.
- Turn on [HTTPS certificates](https://tailscale.com/kb/1153/enabling-https) in Tailscale. Browsers
  decode H.264 only over HTTPS; without it the page uses about ten times the data. The first use
  puts the Mac's Tailscale name, such as `my-mac.tail1234.ts.net`, in the public certificate log
  for good. `SIMLANE_REMOTE_HTTPS=0` keeps to HTTP, which Tailscale still encrypts.

## Screens

`simlane screens` saves one image of each screen in each language, with a sheet to look through
them. Your config names the screens and says how to open one:

```ts
screens: {
  states: {
    home: { description: "First tab", sources: ["src/app/index.tsx"] },
    settings: { description: "Settings tab", sources: ["src/app/settings.tsx"] },
  },
  languages: { en: "English", ja: "日本語" },
  drawnIn: "apps/mobile",
  async open(app, { state, language, fresh }) {
    if (fresh) {
      app.editAsyncStorage((manifest) => withLanguage(manifest, language));
      await app.open();
    }
    app.simctl("openurl", app.udid, `myapp:///${state}`);
    await app.waitFor(
      async () => app.elements().some(({ label }) => label === titles[language][state]) || undefined,
      30_000,
      () => `${state} did not open`,
    );
  },
},
```

Wait for text that only that screen shows, in the wanted language: a link that returns has not
opened anything yet. `screens` can be a function that imports your app's own translations, so other
commands stay fast.

simlane takes the image once the screen stands still, and never keeps one that React Native's
"Refreshing..." banner or error screen covers: it restarts the app and tries again.

```sh
simlane screens --output .screens/before   # before you edit; put .screens/ in .gitignore
simlane screens --changed --output .screens/after  # only what your changes can reach
simlane screens --compare .screens/before .screens/after
simlane screens --pr                       # both, side by side in the pull request
```

`--changed` matches changed files with each state's `sources`. A file in `drawnIn` that no state
lists captures every state, so a missing entry costs time, never a missed screen. Add `--layout` to
both captures and `--compare` also prints what moved or changed size. `--pr` needs `gh`. It pushes
the images to `refs/pr-screens/<branch>`, which a normal clone never downloads; anyone who can read
the repository can see them. A pre-push hook of your own must let that ref through.

For a screen that no state covers, take the images yourself, with the same file name in both
folders:

```sh
simlane shot .screens/before/dev.png       # before you edit
simlane shot .screens/after/dev.png        # after
simlane screens --pr                       # with the captured screens, if there are any
```

simlane does not check these images for a banner or an error screen, so look at each one. The pull
request marks them "Taken by hand", because nothing records their device, language or commit. A new
`simlane screens --output` run into the same folder keeps them; delete one that is out of date.
`--compare` leaves them out.

## Measure

`simlane bench` times this lane three times: a new simulator, a run with nothing to do, a cold
boot, one accessibility read, one tap, and memory. It saves the result and compares it with the
last one. Every `up`, and every refusal, also adds a line to `~/Library/Caches/simlane/events.jsonl`.
Nothing leaves the Mac.

## Settings

| Variable | Effect |
| --- | --- |
| `SIMLANE_MAX` | How many iPhone simulators may be booted at once, with this one (default 3) |
| `SIMLANE_IDLE_HOURS` | `simlane up` first stops other lanes that nobody used for this long, and a shared lane stops itself (default 1; 0 turns it off) |
| `SIMLANE_RECLAIM_MINUTES` | At the limit, a lane that nobody used for this long gives its place to a new one (default 30; 0 turns it off, and so does `SIMLANE_IDLE_HOURS=0`) |
| `SIMLANE_WAIT_MINUTES` | How long `simlane up` waits for a place at the limit (default 10; 0 refuses at once) |
| `SIMLANE_HOST` | The address the app uses to reach Metro and the servers (default: the LAN address) |
| `SIMLANE_REMOTE_HTTPS=0` | `up --remote` uses HTTP, so Tailscale requests no certificate |
| `SIMLANE_BUILD_CACHE=0` | Build without the compilation cache |
| `SIMLANE_HOME` | Where state, logs and caches live (default `~/Library/Caches/simlane`) |

## Limits

- Expo apps on iOS only.
- With Xcode 27's Device Hub open, touch input breaks. simlane repairs it, but `ax` is then empty
  until the next boot.
- The Watch gives no accessibility tree, so there is no `ax`: tap by points and look at the screenshot.
  Workout mirroring does not work between simulators.
- A build for Sign in with Apple or associated domains opens Device Hub for a moment; simlane ends it.
- Slim simulators have no Siri, Spotlight, iCloud, widgets or universal links. Each repository chooses
  what its app needs: `simulator.slimExcept` keeps whole simslim categories, and `simulator.slimKeep`
  single daemons, which costs less memory. Both apply from the next boot.
- The compilation cache turns on Swift explicit modules, which is tested on simulator builds only.

## License

MIT
