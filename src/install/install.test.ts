import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, tmp, writeJson } from "../kernel/testkit.ts";
import { HOOK_COMMANDS } from "./install.ts";

const MAIN_DIR = new URL("../cli/main.ts", import.meta.url).pathname;

function freshHome() {
  const home = tmp();
  const dir = join(home, ".claude/skills/delegate");
  return {
    home,
    dir,
    program: join(dir, "bin/delegate"),
    settings: join(home, ".claude/settings.json"),
    install: () => cli(["install"], { cwd: home, home }),
  };
}

const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const snapshot = (h: ReturnType<typeof freshHome>) =>
  [h.program, join(h.dir, "SKILL.md"), h.settings].map((p) => readFileSync(p, "utf8")).join("\n---\n");

/** Every hook command registered for an event, flattened. */
const commands = (settings: any, event: string): string[] =>
  (settings.hooks?.[event] ?? []).flatMap((g: any) => g.hooks.map((h: any) => h.command));

describe("program and skill", () => {
  it("BR-14: from source, install writes a working wrapper and the skill", () => {
    const h = freshHome();
    const r = h.install();
    expect(r.code).toBe(0);
    expect((statSync(h.program).mode & 0o777).toString(8)).toBe("755");
    expect(readFileSync(h.program, "utf8")).toContain(MAIN_DIR);
    const help = Bun.spawnSync([h.program, "--help"], { env: { PATH: process.env["PATH"]!, HOME: h.home } });
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain("run");
    const skill = readFileSync(join(h.dir, "SKILL.md"), "utf8");
    expect(skill.startsWith("---\nname: delegate\n")).toBe(true);
    expect(skill).toContain("delegate run");
  });

  it("BR-14: the bash version is replaced and its hook script removed", () => {
    const h = freshHome();
    mkdirSync(join(h.dir, "bin"), { recursive: true });
    writeFileSync(h.program, "#!/usr/bin/env bash\n# old\n");
    writeFileSync(join(h.dir, "bin/delegate-hook"), "#!/usr/bin/env bash\n");
    expect(h.install().code).toBe(0);
    expect(readFileSync(h.program, "utf8")).not.toContain("# old");
    expect(existsSync(join(h.dir, "bin/delegate-hook"))).toBe(false);
  });

  it("BR-14: installing twice leaves the same files", () => {
    const h = freshHome();
    h.install();
    const first = snapshot(h);
    expect(h.install().code).toBe(0);
    expect(snapshot(h)).toBe(first);
  });

  it("BR-14: a compiled binary copies itself and still carries the skill", () => {
    const out = join(tmp(), "delegate");
    const build = Bun.spawnSync([process.execPath, "build", "--compile", MAIN_DIR, "--outfile", out], { stdout: "pipe", stderr: "pipe" });
    expect(build.exitCode).toBe(0);
    const h = freshHome();
    const r = Bun.spawnSync([out, "install"], { cwd: h.home, env: { PATH: process.env["PATH"]!, HOME: h.home }, stderr: "pipe" });
    expect(r.exitCode).toBe(0);
    expect(Buffer.compare(readFileSync(h.program), readFileSync(out))).toBe(0);
    expect(readFileSync(join(h.dir, "SKILL.md"), "utf8")).toContain("delegate run");
  }, 60_000);
});

describe("hooks in settings.json", () => {
  it("BR-15: a missing settings.json is created with exactly the two hooks", () => {
    const h = freshHome();
    expect(h.install().code).toBe(0);
    const s = readJson(h.settings);
    expect(s.hooks.SessionStart).toEqual([{ hooks: [{ type: "command", command: HOOK_COMMANDS.sessionStart }] }]);
    expect(s.hooks.PreToolUse).toEqual([{ matcher: "Agent|Task", hooks: [{ type: "command", command: HOOK_COMMANDS.preAgent }] }]);
    expect(HOOK_COMMANDS.preAgent).toBe('"$HOME"/.claude/skills/delegate/bin/delegate hook pre-agent');
  });

  it("BR-15: other settings and other hooks stay; the old bash entries are replaced, not duplicated", () => {
    const h = freshHome();
    const other = { type: "command", command: "echo other" };
    writeJson(h.settings, {
      model: "x",
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: '"$HOME"/.claude/skills/delegate/bin/delegate-hook session-start' }] }],
        PreToolUse: [
          { matcher: "Bash", hooks: [other] },
          { matcher: "Agent|Task", hooks: [{ type: "command", command: '"$HOME"/.claude/skills/delegate/bin/delegate-hook pre-agent' }, other] },
        ],
      },
    });
    expect(h.install().code).toBe(0);
    const s = readJson(h.settings);
    expect(s.model).toBe("x");
    expect(commands(s, "SessionStart")).toEqual([HOOK_COMMANDS.sessionStart]);
    expect(commands(s, "PreToolUse").sort()).toEqual([HOOK_COMMANDS.preAgent, "echo other", "echo other"].sort());
    expect(s.hooks.PreToolUse[0]).toEqual({ matcher: "Bash", hooks: [other] });
    expect(s.hooks.PreToolUse[1]).toEqual({ matcher: "Agent|Task", hooks: [other] });
    expect(commands(s, "PreToolUse").filter((c) => c.includes("delegate-hook"))).toEqual([]);
  });

  it("BR-15: installing twice gives the same settings with one entry each", () => {
    const h = freshHome();
    h.install();
    const first = readFileSync(h.settings, "utf8");
    h.install();
    expect(readFileSync(h.settings, "utf8")).toBe(first);
    expect(commands(readJson(h.settings), "PreToolUse")).toEqual([HOOK_COMMANDS.preAgent]);
  });

  it("BR-15: a settings.json that is not a JSON object exits 3 and nothing is written", () => {
    for (const content of ["{oops", "[]", '{"hooks": []}']) {
      const h = freshHome();
      mkdirSync(join(h.home, ".claude"), { recursive: true });
      writeFileSync(h.settings, content);
      const r = h.install();
      expect(r.code).toBe(3);
      expect(r.stderr).toContain("settings.json");
      expect(readFileSync(h.settings, "utf8")).toBe(content);
      expect(existsSync(h.program)).toBe(false);
    }
  });

  it("BR-15: the file keeps its permissions", () => {
    const h = freshHome();
    writeJson(h.settings, { model: "x" });
    Bun.spawnSync(["chmod", "600", h.settings]);
    h.install();
    expect((statSync(h.settings).mode & 0o777).toString(8)).toBe("600");
  });
});
