import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REL, cli, goodConfig, repo, sh, tmp, writeJson } from "../kernel/testkit.ts";
import { HOOK_COMMANDS, LOCAL_SETTINGS_REL } from "./register.ts";

/** A git project whose user has a filled template, ready for `delegate init`. */
function project() {
  const { root, home } = repo();
  writeJson(join(home, ".claude/delegate.template.json"), goodConfig);
  const settings = join(root, LOCAL_SETTINGS_REL);
  return { root, home, settings, init: (...args: string[]) => cli(["init", ...args], { cwd: root, home }) };
}

const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const commands = (s: any, event: string): string[] => (s.hooks?.[event] ?? []).flatMap((g: any) => g.hooks.map((h: any) => h.command));

describe("hooks registered by delegate init", () => {
  it("BR-16: a new project gets exactly the two hooks, kept out of git", () => {
    const p = project();
    expect(p.init().code).toBe(0);
    const s = readJson(p.settings);
    expect(s.hooks.SessionStart).toEqual([{ hooks: [{ type: "command", command: HOOK_COMMANDS.sessionStart }] }]);
    expect(s.hooks.PreToolUse).toEqual([{ matcher: "Agent|Task", hooks: [{ type: "command", command: HOOK_COMMANDS.preAgent }] }]);
    expect(HOOK_COMMANDS.preAgent).toBe('"$HOME"/.claude/skills/delegate/bin/delegate hook pre-agent');
    expect(sh(p.root, ["git", "status", "--porcelain"], p.home)).toBe("");
    expect(readFileSync(join(p.root, ".git/info/exclude"), "utf8")).toContain(`/${LOCAL_SETTINGS_REL}\n`);
  });

  it("BR-16: other settings and hooks stay; old bash entries are replaced, not duplicated", () => {
    const p = project();
    const other = { type: "command", command: "echo other" };
    writeJson(p.settings, {
      permissions: { allow: ["Bash(ls)"] },
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [other] },
          { matcher: "Agent|Task", hooks: [{ type: "command", command: '"$HOME"/.claude/skills/delegate/bin/delegate-hook pre-agent' }, other] },
        ],
      },
    });
    expect(p.init().code).toBe(0);
    const s = readJson(p.settings);
    expect(s.permissions).toEqual({ allow: ["Bash(ls)"] });
    expect(s.hooks.PreToolUse.slice(0, 2)).toEqual([
      { matcher: "Bash", hooks: [other] },
      { matcher: "Agent|Task", hooks: [other] },
    ]);
    expect(commands(s, "PreToolUse").filter((c) => c.includes("skills/delegate"))).toEqual([HOOK_COMMANDS.preAgent]);
    expect(commands(s, "SessionStart")).toEqual([HOOK_COMMANDS.sessionStart]);
  });

  it("BR-16: running again (kept config, or --force) leaves the same file with one entry each", () => {
    const p = project();
    p.init();
    const first = readFileSync(p.settings, "utf8");
    expect(p.init("--force").code).toBe(0);
    expect(readFileSync(p.settings, "utf8")).toBe(first);
    expect(p.init().code).toBe(5);
    expect(readFileSync(p.settings, "utf8")).toBe(first);
  });

  it("BR-16: an existing config without --force is kept, and the hooks are still registered", () => {
    const p = project();
    writeJson(join(p.root, CONFIG_REL), { ...goodConfig, default: "strong" });
    const r = p.init();
    expect(r.code).toBe(5);
    expect(readJson(join(p.root, CONFIG_REL)).default).toBe("strong");
    expect(commands(readJson(p.settings), "PreToolUse")).toEqual([HOOK_COMMANDS.preAgent]);
  });

  it("BR-16: a broken settings.local.json exits 3 and nothing is written", () => {
    for (const content of ["{oops", "[]", '{"hooks": []}']) {
      const p = project();
      writeJson(p.settings, content);
      const r = p.init();
      expect(r.code).toBe(3);
      expect(r.stderr).toContain("settings.local.json");
      expect(readFileSync(p.settings, "utf8")).toBe(content);
      expect(existsSync(join(p.root, CONFIG_REL))).toBe(false);
    }
  });

  it("BR-16: the file keeps its permissions", () => {
    const p = project();
    writeJson(p.settings, { model: "x" });
    Bun.spawnSync(["chmod", "600", p.settings]);
    p.init();
    expect((statSync(p.settings).mode & 0o777).toString(8)).toBe("600");
  });

  it("BR-16: from a linked worktree, init registers the hooks in the main checkout", () => {
    const p = project();
    const wt = join(tmp(), "wt");
    sh(p.root, ["git", "worktree", "add", "-q", "-b", "side", wt], p.home);
    expect(cli(["init"], { cwd: wt, home: p.home }).code).toBe(0);
    expect(commands(readJson(p.settings), "PreToolUse")).toEqual([HOOK_COMMANDS.preAgent]);
    expect(existsSync(join(wt, LOCAL_SETTINGS_REL))).toBe(false);
  });
});

