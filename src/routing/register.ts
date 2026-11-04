// Where delegate's hooks are registered (D-1): only in a project's .claude/settings.local.json.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Exit, fail } from "../kernel/errors.ts";

/** Marks a hook command as delegate's own, the old bash `delegate-hook` included. */
const OWN_MARKER = ".claude/skills/delegate/bin/delegate";
const BIN_IN_HOOK = `"$HOME"/${OWN_MARKER}`;
export const HOOK_COMMANDS = {
  sessionStart: `${BIN_IN_HOOK} hook session-start`,
  preAgent: `${BIN_IN_HOOK} hook pre-agent`,
} as const;
export const LOCAL_SETTINGS_REL = ".claude/settings.local.json";

export type Json = Record<string, unknown>;
interface HookGroup {
  matcher?: string;
  hooks: { type: string; command?: string }[];
}

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** A Claude Code settings file, {} when missing; exits 3 when it is not usable (nothing is written yet). */
export function readSettings(path: string, rerun: string): Json {
  if (!existsSync(path)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(Exit.config, `${path} is not valid JSON (${(e as Error).message}); fix it, then run ${rerun} again`);
  }
  if (!isObject(raw)) fail(Exit.config, `${path} is not a JSON object; fix it, then run ${rerun} again`);
  if (raw["hooks"] !== undefined && !isObject(raw["hooks"])) {
    fail(Exit.config, `${path}: "hooks" is not an object; fix it, then run ${rerun} again`);
  }
  return raw;
}

const isOwn = (h: unknown) =>
  isObject(h) && typeof h["command"] === "string" && (h["command"] as string).includes(OWN_MARKER);

/** Settings without any delegate hook entry; groups and events left empty are dropped. */
export function withoutDelegateHooks(settings: Json): { settings: Json; removed: number } {
  if (!isObject(settings["hooks"])) return { settings, removed: 0 };
  const hooks: Json = { ...settings["hooks"] };
  let removed = 0;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups
      .map((g) => {
        if (!isObject(g) || !Array.isArray(g["hooks"])) return g;
        const own = (g["hooks"] as unknown[]).filter(isOwn).length;
        removed += own;
        return own === 0 ? g : { ...g, hooks: (g["hooks"] as unknown[]).filter((h) => !isOwn(h)) };
      })
      .filter((g) => !(isObject(g) && Array.isArray(g["hooks"]) && (g["hooks"] as unknown[]).length === 0));
    if (kept.length === 0) delete hooks[event];
    else hooks[event] = kept;
  }
  const out: Json = { ...settings, hooks };
  if (Object.keys(hooks).length === 0) delete out["hooks"];
  return { settings: out, removed };
}

/** Settings with exactly the two current delegate hook entries. */
export function withDelegateHooks(settings: Json): Json {
  const base = withoutDelegateHooks(settings).settings;
  const hooks: Json = { ...((base["hooks"] as Json | undefined) ?? {}) };
  const add = (event: string, group: HookGroup) => {
    hooks[event] = [...((hooks[event] as HookGroup[] | undefined) ?? []), group];
  };
  add("SessionStart", { hooks: [{ type: "command", command: HOOK_COMMANDS.sessionStart }] });
  add("PreToolUse", { matcher: "Agent|Task", hooks: [{ type: "command", command: HOOK_COMMANDS.preAgent }] });
  return { ...base, hooks };
}

/** Writes through a temporary file in the same directory, keeping the file's permissions. */
export function writeSettings(path: string, settings: Json): void {
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o644;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.delegate-${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}
