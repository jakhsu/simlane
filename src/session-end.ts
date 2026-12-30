import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findConfig } from "./config.ts";

type HookInput = { cwd?: string; transcript_path?: string; reason?: string };

/**
 * Only a session that ran `simlane up` stops the lane, so it never stops another session's in the
 * same checkout. It reads the commands of tool calls, not prose, which also mentions the command.
 */
export function shouldStop(input: HookInput, transcript: string): boolean {
  // `/clear` keeps the session and its task going.
  if (input.reason === "clear") return false;
  return /"command":"(?:[^"\\]|\\.)*?(?:\bsimlane up\b|\bbun run sim\b(?! --stop))/.test(transcript);
}

/** A Claude Code `SessionEnd` hook. The hook's budget is 1.5 seconds, so the stop runs on its own. */
export function sessionEnd() {
  const input = JSON.parse(readFileSync(0, "utf8")) as HookInput;
  if (!input.cwd || !input.transcript_path || !existsSync(input.transcript_path)) return;
  if (!findConfig(input.cwd)) return;
  if (!shouldStop(input, readFileSync(input.transcript_path, "utf8"))) return;
  const log = openSync(join(tmpdir(), "simlane-session-end.log"), "a");
  spawn(process.execPath, [join(import.meta.dir, "cli.ts"), "down"], {
    cwd: input.cwd,
    detached: true,
    stdio: ["ignore", log, log],
  }).unref();
  closeSync(log);
}
