---
name: simlane
description: Runs an Expo app on this git worktree's own iOS simulator with its own Metro and servers, and drives it. Use when a repo has simlane.config.ts and you need to see, tap, screenshot, record or read logs from the app; when several agents need simulators at once; or when setting up a Mac or an Expo repo for that.
---

# simlane

Each git worktree gets a lane: its own simulator, Metro and servers. Run every command inside the
worktree you are working in. It then touches only your lane.

If `simlane` is not on the PATH, use `bun run simlane` from the repository root. Do not use
`bunx simlane`: when it is not installed, that downloads whatever package has the name on npm.

## Look at a change

1. `simlane up`. It is safe to run again: it skips what is done. The first run may build the app,
   which can take 10 minutes, so run it in the background with a long timeout.
2. Edit JS. The app updates by itself. Run `up` again only after native changes.
3. `simlane ax` lists what is on screen as `@eN` refs. Then `simlane tap @eN`, `simlane swipe …`,
   `simlane type "<text>"`. `tap` and `swipe` print what is new on the screen with its refs, and a
   ref they do not list still works, so you need no `ax` after them. An element under a tab bar or
   a keyboard is not listed: swipe to it first.
4. `simlane shot` or `simlane record 8` prints a file path. Look at the image before you say that
   the screen works.
5. When the human wants to look, give them the "Watch it" address that `up` prints: a page that shows
   the simulator live and takes taps. `simlane status` prints it again. Keep the lane up meanwhile.
   That address opens only on this Mac. When the human is on a phone or away from the Mac, run
   `simlane up --remote` and give them the whole "On your phone" link, with its `#token=…`. Give it to
   nobody else, and keep it out of commits, issues and pull requests. A connected phone
   counts as use; after an hour without use the lane stops, and the same command brings the link back.
6. When the config has `screens` (`simlane screens --list`), capture the screens your change touches:
   `simlane screens --states <a,b> --output .screens/before` before you edit and the same with
   `.screens/after` after it. Look at each image. Once the pull request is open,
   `simlane screens --pr` puts them in it, side by side. For a screen that no state covers,
   bring it up yourself and run `simlane shot .screens/before/<name>.png` before the
   edit and `simlane shot .screens/after/<name>.png` after it. `--pr` pairs them by file name.
7. `simlane down` when you finish. An idle lane holds several gigabytes.

When a command says that your simulator is not booted, run `simlane up` again. Another checkout's
`up` stops a lane that nobody used for an hour, or for 30 minutes when every place is taken. The app
and its data are still there.

For the Apple Watch, when the config has `watch`: `simlane up --watch`, then `tap`, `swipe`, `shot`
and `record` with `--watch`. It has no `ax`: tap by points, half of the screenshot's pixels, and look
at the screenshot that `tap` prints.

`simlane help` lists every command, and the flags this project adds to `up`.

## When a task ends

After the pull request merges, `simlane clean --merged` in the main checkout removes the worktree,
its lane and its branch; many repos run it after `git pull`. When you give a task up, close its pull
request and run `simlane clean --merged <branch>` there. It never removes unsaved work.

## Rules

- `tap` and `swipe` exit 2 when the screen did not change. Take a screenshot before you send it
  again: a second tap can undo the first. Do not hide their output with `/dev/null` or `| tail`.
- Stop only your own lane. Do not use `pkill`, `serve-sim --kill`, or quit Device Hub: each one
  also stops other sessions' simulators.
- When every place is taken, `up` waits up to 10 minutes for one by itself. Let it wait, and do other
  work meanwhile. When it refuses after that, run `simlane status`, and ask the human which one may stop. Do not raise `SIMLANE_MAX` yourself.
- An empty `ax` after "Device Hub had taken over touch input" is expected. Tap by coordinates from
  a screenshot, in points, not pixels.
- A slim simulator has no Siri, Spotlight, iCloud, widgets or universal links. To test those, set
  `simulator.slimExcept` (a whole category) or `simulator.slimKeep` (one daemon) in the config.

## Set up

- A new Mac: `simlane doctor`, then follow each fix it prints.
- A new Expo repo: read the README's "Set up a repository" section, then `simlane init`.
- A slower workflow: `simlane bench`, and compare with the last run. Check `simlane doctor` first,
  because a Mac that swaps gives false numbers.
