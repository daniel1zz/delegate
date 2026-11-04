import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Exit, fail } from "../kernel/errors.ts";
import type { Output } from "../kernel/io.ts";
import skill from "./SKILL.md" with { type: "text" };

/** Marks a hook command as delegate's own, old bash `delegate-hook` included (BR-15). */
const OWN_MARKER = ".claude/skills/delegate/bin/delegate";
const BIN_IN_HOOK = `"$HOME"/${OWN_MARKER}`;
export const HOOK_COMMANDS = {
  sessionStart: `${BIN_IN_HOOK} hook session-start`,
  preAgent: `${BIN_IN_HOOK} hook pre-agent`,
} as const;

type Json = Record<string, unknown>;
interface HookGroup {
  matcher?: string;
  hooks: { type: string; command?: string }[];
}

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads settings.json, or exits 3 before anything is written (BR-15). */
function readSettings(path: string): Json {
  if (!existsSync(path)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(Exit.config, `${path} is not valid JSON (${(e as Error).message}); fix it, then run delegate install again`);
  }
  if (!isObject(raw)) fail(Exit.config, `${path} is not a JSON object; fix it, then run delegate install again`);
  if (raw["hooks"] !== undefined && !isObject(raw["hooks"])) {
    fail(Exit.config, `${path}: "hooks" is not an object; fix it, then run delegate install again`);
  }
  return raw;
}

/** Settings with every delegate hook entry replaced by exactly the two current ones (BR-15). */
export function mergeHooks(settings: Json): Json {
  const hooks: Json = { ...((settings["hooks"] as Json | undefined) ?? {}) };
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = (groups as HookGroup[])
      .map((g) =>
        isObject(g) && Array.isArray(g.hooks)
          ? { ...g, hooks: g.hooks.filter((h) => !(typeof h?.command === "string" && h.command.includes(OWN_MARKER))) }
          : g,
      )
      .filter((g) => !(isObject(g) && Array.isArray(g.hooks) && g.hooks.length === 0));
    if (kept.length === 0) delete hooks[event];
    else hooks[event] = kept;
  }
  const add = (event: string, group: HookGroup) => {
    hooks[event] = [...((hooks[event] as HookGroup[] | undefined) ?? []), group];
  };
  add("SessionStart", { hooks: [{ type: "command", command: HOOK_COMMANDS.sessionStart }] });
  add("PreToolUse", { matcher: "Agent|Task", hooks: [{ type: "command", command: HOOK_COMMANDS.preAgent }] });
  return { ...settings, hooks };
}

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

function writeAtomically(path: string, content: string): void {
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o644;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.delegate-${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

/** `delegate install` (BR-14, BR-15). */
export function install(home: string, io: Output): number {
  const claudeDir = join(home, ".claude");
  const settingsPath = join(claudeDir, "settings.json");
  const settings = readSettings(settingsPath);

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

  writeAtomically(settingsPath, `${JSON.stringify(mergeHooks(settings), null, 2)}\n`);
  io.err(`delegate: registered the SessionStart and PreToolUse(Agent|Task) hooks in ${settingsPath}`);
  return Exit.ok;
}
