import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REL, cli, configure, fakeClaude, goodConfig, repo, writeJson } from "../kernel/testkit.ts";

describe("exit codes", () => {
  it("BR-1: each outcome maps to its fixed exit code, and every failure explains itself on stderr", () => {
    const ok = repo();
    configure(ok.root, ok.home);
    expect(cli(["check"], { cwd: ok.root, home: ok.home }).code).toBe(0);

    const notIgnored = repo();
    writeJson(join(notIgnored.root, CONFIG_REL), goodConfig);
    const refused = cli(["check"], { cwd: notIgnored.root, home: notIgnored.home });
    expect(refused.code).toBe(1);
    expect(refused.stderr.startsWith("delegate: ")).toBe(true);

    const usage = cli(["--nope"], { cwd: ok.root, home: ok.home });
    expect(usage.code).toBe(2);
    expect(usage.stderr.startsWith("delegate: ")).toBe(true);

    const empty = repo();
    const missing = cli(["check"], { cwd: empty.root, home: empty.home });
    expect(missing.code).toBe(3);
    expect(missing.stderr.startsWith("delegate: ")).toBe(true);

    const env = cli(["check", "--project", "/does/not/exist"], { cwd: ok.root, home: ok.home });
    expect(env.code).toBe(4);
    expect(env.stderr.startsWith("delegate: ")).toBe(true);

    writeJson(join(empty.home, ".claude/delegate.template.json"), goodConfig);
    expect(cli(["init"], { cwd: empty.root, home: empty.home }).code).toBe(0);
    const conflict = cli(["init"], { cwd: empty.root, home: empty.home });
    expect(conflict.code).toBe(5);
    expect(conflict.stderr.startsWith("delegate: ")).toBe(true);

    const fake = fakeClaude();
    const worker = cli(["run", "do x"], { cwd: ok.root, home: ok.home, env: { PATH: fake.path, FAKE_CLAUDE_EXIT: "7" } });
    expect(worker.code).toBe(7);
    const nested = cli(["run", "do x"], { cwd: ok.root, home: ok.home, env: { PATH: fake.path, CLAUDE_DELEGATE_CHILD: "1" } });
    expect(nested.code).toBe(1);
    expect(nested.stderr.startsWith("delegate: ")).toBe(true);

    // reason: BR-1, as-owner returns the command's own exit code and uses 2 for its own usage error;
    // the "other" row adds no `delegate: ` line, the command's stderr is all there is.
    const own = cli(["as-owner", "--", "sh", "-c", "echo own >&2; exit 7"], { cwd: ok.root, home: ok.home });
    expect(own.code).toBe(7);
    expect(own.stderr).toBe("own\n");
    expect(cli(["as-owner", "--"], { cwd: ok.root, home: ok.home }).code).toBe(2);
  });
});

describe("usage errors", () => {
  const { root, home } = repo();
  configure(root, home);
  const run = (...args: string[]) => cli(args, { cwd: root, home });

  it("BR-2: no command, an unknown command or option, a missing value or a stray argument exits 2 naming it", () => {
    const cases: [string[], string][] = [
      [[], "missing command"],
      [["nope"], "nope"],
      [["toString"], "toString"],
      [["constructor"], "constructor"],
      [["--nope"], "--nope"],
      [["check", "--project"], "--project"],
      [["check", "--force"], "--force"],
      [["check", "extra"], "extra"],
      [["run"], "run"],
      [["run", "a", "b"], "quote the prompt"],
      [["run", ""], "empty"],
      [["run", "--profile"], "--profile"],
      [["hook"], "hook"],
      [["hook", "nope"], "nope"],
      [["as-owner"], "as-owner"],
      [["as-owner", "--"], "as-owner"],
      [["as-owner", "echo", "ok"], "as-owner"],
    ];
    for (const [args, named] of cases) {
      const r = run(...args);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(named);
      expect(r.stderr.startsWith("delegate: ")).toBe(true);
      expect(r.stdout).toBe("");
    }
    const emptyStdin = cli(["run", "-"], { cwd: root, home, stdin: "" });
    expect(emptyStdin.code).toBe(2);
    expect(emptyStdin.stderr).toContain("empty");
  });

  it("BR-2: --help prints usage and exits 0 without doing anything", () => {
    const top = run("--help");
    expect(top.code).toBe(0);
    expect(top.stdout).toContain("init");
    expect(top.stdout).toContain("check");
    expect(top.stdout).toContain("run");
    expect(top.stdout).toContain("hook");
    expect(top.stdout).toContain("as-owner");

    const fresh = repo();
    const sub = cli(["init", "--help"], { cwd: fresh.root, home: fresh.home });
    expect(sub.code).toBe(0);
    expect(sub.stdout).toContain("--force");
    expect(existsSync(join(fresh.root, ".claude"))).toBe(false);
    // reason: BR-2 — macOS may create Library/ in a fresh HOME; what matters is that delegate wrote nothing
    expect(existsSync(join(fresh.home, ".claude"))).toBe(false);
  });
});
