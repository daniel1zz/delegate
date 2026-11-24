import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, tmp, writeJson } from "../kernel/testkit.ts";

const MAIN_DIR = new URL("../caller-contract/main.ts", import.meta.url).pathname;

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
  [h.program, join(h.dir, "SKILL.md")].map((p) => readFileSync(p, "utf8")).join("\n---\n");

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

  it("BR-14: a Bun JavaScript bundle copies itself and installs again without referencing the package", () => {
    const out = join(tmp(), "delegate");
    const build = Bun.spawnSync([process.execPath, "build", "--target=bun", MAIN_DIR, "--outfile", out], { stdout: "pipe", stderr: "pipe" });
    expect(build.exitCode).toBe(0);
    const h = freshHome();
    const env = { PATH: process.env["PATH"]!, HOME: h.home };
    expect(Bun.spawnSync([out, "install"], { cwd: h.home, env, stderr: "pipe" }).exitCode).toBe(0);
    const original = readFileSync(h.program);
    expect(Buffer.compare(original, readFileSync(out))).toBe(0);
    rmSync(out);
    expect(Bun.spawnSync([h.program, "--help"], { env }).exitCode).toBe(0);
    expect(Bun.spawnSync([h.program, "install"], { cwd: h.home, env, stderr: "pipe" }).exitCode).toBe(0);
    expect(Buffer.compare(readFileSync(h.program), original)).toBe(0);
  }, 60_000);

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

  it("BR-14: the installed binary, run directly or through a symlink, installs again without destroying itself", () => {
    const out = join(tmp(), "delegate");
    expect(Bun.spawnSync([process.execPath, "build", "--compile", MAIN_DIR, "--outfile", out]).exitCode).toBe(0);
    const h = freshHome();
    const env = { PATH: process.env["PATH"]!, HOME: h.home };
    expect(Bun.spawnSync([out, "install"], { cwd: h.home, env }).exitCode).toBe(0);
    const original = readFileSync(h.program);
    const link = join(tmp(), "delegate");
    symlinkSync(h.program, link);
    for (const self of [h.program, link]) {
      const r = Bun.spawnSync([self, "install"], { cwd: h.home, env, stderr: "pipe" });
      expect({ self, code: r.exitCode }).toEqual({ self, code: 0 });
      expect(Buffer.compare(readFileSync(h.program), original)).toBe(0);
      expect(Bun.spawnSync([h.program, "--help"], { env }).exitCode).toBe(0);
    }
  }, 60_000);
});

describe("global settings.json", () => {
  const own = (cmd: string) => ({ type: "command", command: `"$HOME"/.claude/skills/delegate/bin/${cmd}` });

  it("BR-15: no settings.json stays absent; one without delegate entries is untouched byte for byte", () => {
    const none = freshHome();
    expect(none.install().code).toBe(0);
    expect(existsSync(none.settings)).toBe(false);

    const h = freshHome();
    mkdirSync(join(h.home, ".claude"), { recursive: true });
    const content = '{"model":"x",   "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "echo"}]}]}}';
    writeFileSync(h.settings, content);
    expect(h.install().code).toBe(0);
    expect(readFileSync(h.settings, "utf8")).toBe(content);
  });

  it("BR-15: old delegate entries are removed, everything else stays, and the user is pointed to delegate init", () => {
    const h = freshHome();
    const other = { type: "command", command: "echo other" };
    writeJson(h.settings, {
      model: "x",
      hooks: {
        SessionStart: [{ hooks: [own("delegate-hook session-start")] }],
        PreToolUse: [
          { matcher: "Bash", hooks: [other] },
          { matcher: "Agent|Task", hooks: [own("delegate hook pre-agent"), other] },
        ],
      },
    });
    const r = h.install();
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("delegate init");
    expect(readJson(h.settings)).toEqual({
      model: "x",
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [other] }, { matcher: "Agent|Task", hooks: [other] }] },
    });
  });

  it("BR-15: when only delegate entries were there, hooks disappears; permissions are kept", () => {
    const h = freshHome();
    writeJson(h.settings, { model: "x", hooks: { PreToolUse: [{ matcher: "Agent|Task", hooks: [own("delegate-hook pre-agent")] }] } });
    Bun.spawnSync(["chmod", "600", h.settings]);
    h.install();
    expect(readJson(h.settings)).toEqual({ model: "x" });
    expect((statSync(h.settings).mode & 0o777).toString(8)).toBe("600");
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
});
