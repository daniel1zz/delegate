import { describe, expect, it } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { cli, configure, fakeClaude, goodConfig, repo } from "../kernel/testkit.ts";
import { projectSlug } from "./report.ts";

const LONG = "R".repeat(2000);
const asst = (text: string) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }) + "\n";
const tool = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } }) + "\n";
const user = JSON.stringify({ type: "user", message: { role: "user", content: "x".repeat(5000) } }) + "\n";
const REPORT_LINE = "delegate: the last message looks shorter than the report; the longest message of this run is in .delegate_report";
const CANNOT = "delegate: cannot check";

function setup() {
  const { root, home } = repo();
  configure(root, home, goodConfig);
  const fake = fakeClaude();
  const projects = join(home, ".claude", "projects");
  const dirOf = (cwd: string) => join(projects, projectSlug(realpathSync(cwd)));
  const go = (args: string[], env: Record<string, string> = {}) => cli(["run", ...args], { cwd: root, home, env: { PATH: fake.path, ...env } });
  return { root, home, fake, projects, dirOf, go };
}

const out = (result: string, extra: Record<string, unknown> = {}) => JSON.stringify({ type: "result", result, session_id: "s1", total_cost_usd: 0.5, ...extra });

describe("report of this run", () => {
  it("BR-21, BR-11: a short last message and a long earlier one adds delegate_report and the stderr line to the worker's stdout, other fields unchanged", () => {
    const s = setup();
    const r = s.go(["do x"], {
      FAKE_CLAUDE_STDOUT: out("see my previous message"),
      FAKE_CLAUDE_TRANSCRIPT_DIR: s.dirOf(s.root),
      FAKE_CLAUDE_TRANSCRIPT: user + asst(LONG) + tool + asst("see my previous message"),
    });
    // new session: the id is the one delegate generated, the stdout says s1, so the transcript is looked up by s1 → not found here
    expect(r.stderr).toContain(CANNOT);
    const r2 = s.go(["--resume", "s1", "do x"], {
      FAKE_CLAUDE_STDOUT: out("see my previous message"),
      FAKE_CLAUDE_TRANSCRIPT_DIR: s.dirOf(s.root),
      FAKE_CLAUDE_TRANSCRIPT: user + asst(LONG) + tool + asst("see my previous message"),
    });
    const j = JSON.parse(r2.stdout);
    expect(j.delegate_report).toBe(LONG);
    expect(j.delegate_report_reason).toContain("23");
    expect(j.delegate_report_reason).toContain("2000");
    expect(j.result).toBe("see my previous message");
    expect(j.total_cost_usd).toBe(0.5);
    expect(j.session_id).toBe("s1");
    expect(r2.stderr).toContain(REPORT_LINE);
    expect(r2.code).toBe(0);
  });

  it("BR-21: a new session without session_id in stdout is read by the id delegate passed to the worker", () => {
    const s = setup();
    const r = s.go(["do x"], {
      FAKE_CLAUDE_STDOUT: JSON.stringify({ result: "done" }) + "\n",
      FAKE_CLAUDE_TRANSCRIPT_DIR: s.dirOf(s.root),
      FAKE_CLAUDE_TRANSCRIPT: asst(LONG) + asst("done"),
    });
    expect(r.stdout.endsWith("\n")).toBe(true);
    expect(JSON.parse(r.stdout).delegate_report).toBe(LONG);
    expect(r.stderr).toContain(REPORT_LINE);
  });

  it("BR-21: thresholds: L < 3R, L < 500, R >= 1000 and the result being the longest message add nothing", () => {
    const s = setup();
    const cases: [string, string][] = [
      ["r".repeat(900), asst("R".repeat(2000))], // L < 3R
      ["ok", asst("R".repeat(400))], // L < 500
      ["r".repeat(1000), asst("R".repeat(5000))], // R not < 1000
      ["short", asst("short")], // same message
    ];
    for (const [result, transcript] of cases) {
      const r = s.go(["--resume", "s1", "do x"], {
        FAKE_CLAUDE_STDOUT: out(result),
        FAKE_CLAUDE_TRANSCRIPT_DIR: s.dirOf(s.root),
        FAKE_CLAUDE_TRANSCRIPT: transcript,
      });
      expect(r.stdout).toBe(out(result));
      expect(r.stderr).not.toContain(REPORT_LINE);
      expect(r.stderr).not.toContain(CANNOT);
    }
    // exactly at the limits: L = 500, R = 166 (3R = 498 <= L), is a report
    const r = s.go(["--resume", "s1", "do x"], {
      FAKE_CLAUDE_STDOUT: out("r".repeat(166)),
      FAKE_CLAUDE_TRANSCRIPT_DIR: s.dirOf(s.root),
      FAKE_CLAUDE_TRANSCRIPT: asst("R".repeat(500)),
    });
    expect(JSON.parse(r.stdout).delegate_report).toBe("R".repeat(500));
  });

  it("BR-21: on --resume, a report written by an earlier run is not picked", () => {
    const s = setup();
    const dir = s.dirOf(s.root);
    mkdirSync(dir, { recursive: true });
    // the earlier run's report is already in the file; the fake appends only a short message
    Bun.write(join(dir, "s1.jsonl"), asst("O".repeat(3000)));
    const r = s.go(["--resume", "s1", "do x"], {
      FAKE_CLAUDE_STDOUT: out("ok"),
      FAKE_CLAUDE_TRANSCRIPT_DIR: dir,
      FAKE_CLAUDE_TRANSCRIPT: asst("ok"),
    });
    expect(r.stdout).toBe(out("ok"));
    expect(r.stderr).not.toContain(REPORT_LINE);
    expect(r.stderr).not.toContain(CANNOT);
  });

  it("BR-21: a worker that exits non-zero still gets the report and keeps its exit code", () => {
    const s = setup();
    const r = s.go(["--resume", "s1", "do x"], {
      FAKE_CLAUDE_STDOUT: out("see above", { is_error: true }),
      FAKE_CLAUDE_EXIT: "7",
      FAKE_CLAUDE_TRANSCRIPT_DIR: s.dirOf(s.root),
      FAKE_CLAUDE_TRANSCRIPT: asst(LONG) + asst("see above"),
    });
    expect(r.code).toBe(7);
    expect(JSON.parse(r.stdout).delegate_report).toBe(LONG);
  });
});

describe("transcript lookup", () => {
  it("BR-22: no transcript → stdout unchanged, one stderr line, exit code unchanged", () => {
    const s = setup();
    const r = s.go(["--resume", "s1", "do x"], { FAKE_CLAUDE_STDOUT: out("ok"), FAKE_CLAUDE_EXIT: "0" });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(out("ok"));
    expect(r.stderr.split("\n").filter((l) => l.startsWith(CANNOT))).toHaveLength(1);
    expect(r.stderr).toContain("s1");
  });

  it("BR-22: the directory name replaces every non-alphanumeric character with -", () => {
    expect(projectSlug("/Users/a/Projects/zz/delegate.worktrees/C-24")).toBe("-Users-a-Projects-zz-delegate-worktrees-C-24");
    expect(projectSlug("/p/.git/x_y")).toBe("-p--git-x-y");
  });

  it("BR-22: a transcript in another project directory is found by its session id", () => {
    const s = setup();
    const r = s.go(["--resume", "s1", "do x"], {
      FAKE_CLAUDE_STDOUT: out("see above"),
      FAKE_CLAUDE_TRANSCRIPT_DIR: join(s.projects, "-some-other-dir"),
      FAKE_CLAUDE_TRANSCRIPT: asst(LONG) + asst("see above"),
    });
    expect(JSON.parse(r.stdout).delegate_report).toBe(LONG);
  });

  it("BR-22: CLAUDE_CONFIG_DIR moves the projects directory", () => {
    const s = setup();
    const cfgDir = join(s.home, "elsewhere");
    const r = s.go(["--resume", "s1", "do x"], {
      CLAUDE_CONFIG_DIR: cfgDir,
      FAKE_CLAUDE_STDOUT: out("see above"),
      FAKE_CLAUDE_TRANSCRIPT_DIR: join(cfgDir, "projects", projectSlug(realpathSync(s.root))),
      FAKE_CLAUDE_TRANSCRIPT: asst(LONG) + asst("see above"),
    });
    expect(JSON.parse(r.stdout).delegate_report).toBe(LONG);
  });

  it("BR-22: stdout that is not JSON passes through with one stderr line", () => {
    const s = setup();
    const r = s.go(["do x"], { FAKE_CLAUDE_STDOUT: "plain text" });
    expect(r.stdout).toBe("plain text");
    expect(r.stderr).toContain(CANNOT);
    expect(r.stderr).toContain("not JSON");
  });

  it("BR-22: a transcript that is a directory cannot be read: stdout unchanged, line on stderr, exit code 7 kept", () => {
    const s = setup();
    mkdirSync(join(s.dirOf(s.root), "s1.jsonl"), { recursive: true });
    const r = s.go(["--resume", "s1", "do x"], { FAKE_CLAUDE_STDOUT: out("ok"), FAKE_CLAUDE_EXIT: "7" });
    expect(r.code).toBe(7);
    expect(r.stdout).toBe(out("ok"));
    expect(r.stderr).toContain(CANNOT);
  });
});
