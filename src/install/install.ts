import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Exit } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { readSettings, withoutDelegateHooks, writeSettings } from "../routing/register.ts";
import skill from "./SKILL.md" with { type: "text" };

const shQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** Writes bin/delegate (BR-14): a copy of this binary, or a wrapper around the source. */
function writeProgram(target: string): string {
  // reason: BR-14, a `bun build --compile` binary runs its entry from Bun's embedded
  // filesystem (Bun.main under /$bunfs/), so process.execPath is the program itself.
  if (Bun.main.startsWith("/$bunfs/")) {
    copyFileSync(process.execPath, target);
    chmodSync(target, 0o755);
    return `copied ${process.execPath}`;
  }
  writeFileSync(target, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(Bun.main)} "$@"\n`);
  chmodSync(target, 0o755);
  return `wrapper running ${Bun.main}`;
}

/** `delegate install` (BR-14, BR-15). */
export function install(home: string, io: Output): number {
  const claudeDir = join(home, ".claude");
  const settingsPath = join(claudeDir, "settings.json");
  const settings = readSettings(settingsPath, "delegate install");

  const dir = join(claudeDir, "skills", "delegate");
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const program = join(bin, "delegate");
  io.err(`delegate: wrote ${program} (${writeProgram(program)})`);
  const oldHook = join(bin, "delegate-hook");
  if (existsSync(oldHook)) {
    rmSync(oldHook);
    io.err(`delegate: removed ${oldHook} (replaced by delegate hook)`);
  }
  writeFileSync(join(dir, "SKILL.md"), skill);
  io.err(`delegate: wrote ${join(dir, "SKILL.md")}`);

  // reason: D-1, hooks live in each enabled project's settings.local.json (delegate init);
  // global entries would run delegate in every project, so they are removed, not added.
  const { settings: cleaned, removed } = withoutDelegateHooks(settings);
  if (removed > 0) {
    writeSettings(settingsPath, cleaned);
    io.err(`delegate: removed ${removed} delegate hook entr${removed === 1 ? "y" : "ies"} from ${settingsPath} (hooks are per project now: run delegate init in each project)`);
  }
  return Exit.ok;
}
