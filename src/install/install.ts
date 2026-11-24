import { chmodSync, copyFileSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Exit } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import { readSettings, withoutDelegateHooks, writeSettings } from "../routing/register.ts";
import skill from "./SKILL.md" with { type: "text" };

const shQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** Writes bin/delegate (BR-14): a copy of this binary or bundle, or a wrapper around the TypeScript source. */
function writeProgram(target: string): string {
  // reason: BR-14, a `bun build --compile` binary runs its entry from Bun's embedded
  // filesystem (Bun.main under /$bunfs/), so process.execPath is the program itself.
  const compiled = Bun.main.startsWith("/$bunfs/");
  // reason: BR-14, BR-29, an npm bundle must be copied: a wrapper around Bun.main would
  // retain the npx cache or global package as a hidden dependency.
  if (compiled || !Bun.main.endsWith(".ts")) {
    const source = compiled ? process.execPath : Bun.main;
    // reason: BR-14, the installed program (or a symlink to it) running install is already in
    // place; copying a file onto itself fails and has deleted it.
    if (existsSync(target) && realpathSync(source) === realpathSync(target)) return "already in place";
    replaceFile(target, (tmp) => copyFileSync(source, tmp));
    return `copied ${source}`;
  }
  replaceFile(target, (tmp) => writeFileSync(tmp, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(Bun.main)} "$@"\n`));
  return `wrapper running ${Bun.main}`;
}

/** Writes a 755 file next to target, then renames it over target, so a failure never leaves half a program. */
function replaceFile(target: string, write: (tmp: string) => void): void {
  const tmp = `${target}.delegate-${process.pid}.tmp`;
  try {
    write(tmp);
    chmodSync(tmp, 0o755);
    renameSync(tmp, target);
  } finally {
    rmSync(tmp, { force: true });
  }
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
